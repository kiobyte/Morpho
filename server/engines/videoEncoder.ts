import type { ConversionOptions, HardwareEncoderInfo } from '../../shared/types.js';
import { hevcContainerArgs } from './mediaStreams.js';

type GpuCodec = 'h264' | 'h265' | 'av1';
type Gpu = { vendor: HardwareEncoderInfo['vendor']; encoder: string; label: string };

/** Either always the same quality, or so many bits a second that the file gets the size it should have. */
export type VideoRate = { crf: number } | { kbps: number };

export interface VideoEncoder {
  args: string[];
  /** Looks the video through first, so that the bits go where they are needed. It leaves its notes in the working folder. */
  firstPass?: string[];
  engineTag: string;
}

export interface VideoEncoderWish {
  target: string;
  codec: NonNullable<ConversionOptions['videoCodec']>;
  rate: VideoRate;
  /** The graphics cards to choose from; none when the processor is to do it. */
  gpus: HardwareEncoderInfo[];
  accel: ConversionOptions['hardwareAccel'];
  isTransparent: boolean;
}

/** How well a container's codec does with few bits. */
export function efficiencyOf(target: string, codec: VideoEncoderWish['codec']): 'new' | 'usual' | 'old' {
  if (['avi', 'wmv', 'ogv'].includes(target)) return 'old';
  return target === 'webm' || ['h265', 'vp9', 'av1'].includes(codec) ? 'new' : 'usual';
}

function gpuFor(codec: GpuCodec, { gpus, accel }: VideoEncoderWish): Gpu | null {
  if (!accel || accel === 'cpu') return null;
  const gpu = gpus.find((g) => (accel === 'auto' || g.vendor === accel) && g.codecs.includes(codec));
  return gpu ? { vendor: gpu.vendor, encoder: `${codec === 'h265' ? 'hevc' : codec}_${gpu.vendor}`, label: gpu.label } : null;
}

function gpuArgs({ vendor, encoder }: Gpu, rate: VideoRate): string[] {
  const pixels = ['-pix_fmt', vendor === 'qsv' ? 'nv12' : 'yuv420p'];
  if ('kbps' in rate) {
    const bits = ['-b:v', `${rate.kbps}k`, '-maxrate', `${Math.round(rate.kbps * 1.5)}k`, '-bufsize', `${rate.kbps * 2}k`];
    const mode = { nvenc: ['-preset', 'p4', '-rc', 'vbr'], qsv: [], amf: ['-rc', 'vbr_peak'] }[vendor];
    return ['-c:v', encoder, ...mode, ...bits, ...pixels];
  }
  const crf = String(rate.crf);
  const quality = {
    nvenc: ['-preset', 'p4', '-rc', 'vbr', '-cq', crf, '-b:v', '0'],
    qsv: ['-global_quality', crf],
    amf: ['-rc', 'cqp', '-qp_i', crf, '-qp_p', String(rate.crf + 2)],
  }[vendor];
  return ['-c:v', encoder, ...quality, ...pixels];
}

/** The two rounds of an encoder that FFmpeg itself takes through them. */
const twice = (args: string[], kbps: number): Pick<VideoEncoder, 'args' | 'firstPass'> => {
  const rated = [...args, '-b:v', `${kbps}k`];
  return { args: [...rated, '-pass', '2'], firstPass: [...rated, '-pass', '1'] };
};

export function chooseVideoEncoder(wish: VideoEncoderWish): VideoEncoder {
  const { target, codec, rate } = wish;
  const engineTag = `FFmpeg (${target.toUpperCase()})`;
  const kbps = 'kbps' in rate ? rate.kbps : undefined;
  const crf = 'crf' in rate ? rate.crf : 23;

  const av1 = (): VideoEncoder => {
    const gpu = gpuFor('av1', wish);
    if (gpu) return { args: gpuArgs(gpu, rate), engineTag: `FFmpeg (${gpu.label} AV1)` };
    const common = ['-c:v', 'libaom-av1', '-cpu-used', '6', '-pix_fmt', 'yuv420p'];
    return {
      ...(kbps ? twice([...common, '-row-mt', '1'], kbps) : { args: [...common, '-crf', String(crf + 6), '-b:v', '0'] }),
      engineTag: 'FFmpeg (AV1)',
    };
  };
  const vp9 = (): VideoEncoder => {
    // Other pixel formats make a profile that browsers and phones do not play
    const common = ['-c:v', 'libvpx-vp9', '-cpu-used', '4', '-pix_fmt', target === 'webm' && wish.isTransparent ? 'yuva420p' : 'yuv420p'];
    return {
      ...(kbps
        ? twice([...common, '-deadline', 'good', '-row-mt', '1'], kbps)
        : { args: [...common, '-crf', String(crf + 4), '-b:v', '0', '-deadline', 'realtime'] }),
      engineTag,
    };
  };
  /** Encoders from before there was such a thing as a constant quality. */
  const old = (encoder: string, quality: string): VideoEncoder => ({
    ...(kbps ? twice(['-c:v', encoder], kbps) : { args: ['-c:v', encoder, '-q:v', quality] }),
    engineTag,
  });
  const x264 = (quality: number, label: string[] = []): VideoEncoder => {
    const common = ['-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', ...label];
    return { ...(kbps ? twice(common, kbps) : { args: [...common, '-crf', String(quality)] }), engineTag };
  };
  const x265 = (label: string[]): VideoEncoder => {
    const common = ['-c:v', 'libx265', '-preset', 'fast', '-pix_fmt', 'yuv420p', ...label];
    if (!kbps) return { args: [...common, '-crf', String(crf)], engineTag };
    const round = (pass: number) => [...common, '-b:v', `${kbps}k`, '-x265-params', `pass=${pass}:stats=x265.log`];
    return { args: round(2), firstPass: round(1), engineTag };
  };

  switch (target) {
    case 'webm':
      return codec === 'av1' ? av1() : vp9();
    case 'avi':
      return old('mpeg4', '5');
    case 'wmv':
      return old('wmv2', '5');
    case 'ogv':
      return old('libtheora', '6');
    case '3gp':
      return x264(crf + 2);
  }
  if (codec === 'vp9') return vp9();
  if (codec === 'av1') return av1();
  const usual = codec === 'h265' ? 'h265' : 'h264';
  const label = usual === 'h265' ? hevcContainerArgs(target) : [];
  const gpu = gpuFor(usual, wish);
  if (gpu) return { args: [...gpuArgs(gpu, rate), ...label], engineTag: `FFmpeg (${gpu.label} ${usual.toUpperCase()})` };
  return usual === 'h265' ? x265(label) : x264(crf, label);
}
