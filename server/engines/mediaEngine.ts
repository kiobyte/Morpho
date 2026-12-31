import { ConversionCancelledError } from './cancellation.js';
import { readProbe, type ProbeResult } from './probe.js';
import { MissingToolError } from './missingTool.js';
import { isTooFewBits } from './plainFailure.js';
import { startProgram, versionOf } from './startProgram.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import type { ConversionOptions, FileMetadata, HardwareEncoderInfo } from '../../shared/types.js';
import { Detection } from './detection.js';
import {
  resolveBinaryWithSource,
  resolveFfmpegCommand,
  type FfmpegSourceKind,
} from './ffmpegLocator.js';
import { REMUX_TARGETS, fitAudioBitrate, fitSampleRate, videoCodecsFor } from '../../shared/mediaLimits.js';
import { editedSize, pictureFilters, volumeFilters } from './mediaEdits.js';
import { canCopyVideo, DSD_SAMPLE_RATE, flacEncoder, hevcContainerArgs, isDsd, mainVideo, onlyWhatMatters, planStreams, steadyRate, streamsOf } from './mediaStreams.js';
import { chooseVideoEncoder, efficiencyOf, type VideoEncoder, type VideoRate } from './videoEncoder.js';
import { leastMegabytes, lowerRate, planSize, smallerSide } from './videoSize.js';

export interface MediaConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  warnings?: string[];
  commandSummary?: string;
}

export { ConversionCancelledError };

interface FfmpegDetection {
  available: boolean;
  version?: string;
  source: FfmpegSourceKind;
  ffmpegPath?: string;
}

export const ffmpegDetection = new Detection<FfmpegDetection>(findFfmpeg, { available: false, source: 'missing' }, () => true);
export const hwEncoderDetection = new Detection<HardwareEncoderInfo[]>(findHardwareEncoders, [], () => true);

/** Not every FFmpeg can convert the colors of HDR videos; the one that the app installs can. */
export const toneMappingDetection = new Detection<boolean>(findToneMapping, false, () => true);

export function resetFfmpegCache(): void {
  ffmpegDetection.reset();
  toneMappingDetection.reset();
  hwEncoderDetection.reset();
}

export const detectFfmpeg = () => ffmpegDetection.get();
export const detectHardwareEncoders = () => hwEncoderDetection.get();

async function findFfmpeg(): Promise<FfmpegDetection> {
  const { command, source } = resolveBinaryWithSource('ffmpeg');
  const version = await versionOf(command);
  return version ? { available: true, version, source, ffmpegPath: command } : { available: false, source: 'missing' };
}

function findToneMapping(): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = startProgram(resolveFfmpegCommand(), ['-hide_banner', '-filters'], { timeout: 30_000, killSignal: 'SIGKILL' });
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => resolve(code === 0 && !proc.killed && / zscale /.test(out) && / tonemap /.test(out)));
  });
}

/**
 * Probes whether a specific FFmpeg hardware encoder actually initializes on this machine's GPU driver.
 */
async function probeHardwareEncoderUsable(encoderName: string): Promise<boolean> {
  const ffmpegBin = resolveFfmpegCommand();
  return new Promise((resolve) => {
    const proc = startProgram(
      ffmpegBin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=256x256:d=0.05:r=24',
        '-frames:v',
        '1',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        encoderName,
        '-f',
        'null',
        '-',
      ],
      { timeout: 3500, killSignal: 'SIGKILL' }
    );
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => resolve(code === 0 && !proc.killed));
  });
}

async function findHardwareEncoders(): Promise<HardwareEncoderInfo[]> {
  const ff = await detectFfmpeg();
  if (!ff.available) return [];

  // First inspect ffmpeg -encoders list so we only probe encoders compiled into this binary
  const encoderListText = await new Promise<string>((resolve) => {
    const proc = startProgram(resolveFfmpegCommand(), ['-hide_banner', '-encoders'], { timeout: 30_000, killSignal: 'SIGKILL' });
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => resolve(''));
    proc.on('close', (code) => resolve(code === 0 && !proc.killed ? out : ''));
  });

  const specs: Array<{
    vendor: 'nvenc' | 'qsv' | 'amf';
    label: string;
    candidates: Array<{ codec: 'h264' | 'h265' | 'av1'; enc: string }>;
  }> = [
    {
      vendor: 'nvenc',
      label: 'NVIDIA NVENC',
      candidates: [
        { codec: 'h264', enc: 'h264_nvenc' },
        { codec: 'h265', enc: 'hevc_nvenc' },
        { codec: 'av1', enc: 'av1_nvenc' },
      ],
    },
    {
      vendor: 'qsv',
      label: 'Intel QSV',
      candidates: [
        { codec: 'h264', enc: 'h264_qsv' },
        { codec: 'h265', enc: 'hevc_qsv' },
        { codec: 'av1', enc: 'av1_qsv' },
      ],
    },
    {
      vendor: 'amf',
      label: 'AMD AMF',
      candidates: [
        { codec: 'h264', enc: 'h264_amf' },
        { codec: 'h265', enc: 'hevc_amf' },
        { codec: 'av1', enc: 'av1_amf' },
      ],
    },
  ];

  const found: HardwareEncoderInfo[] = [];
  await Promise.all(
    specs.map(async (spec) => {
      const compiled = spec.candidates.filter((c) => encoderListText.includes(` ${c.enc} `));
      if (compiled.length === 0) return;
      const working: Array<'h264' | 'h265' | 'av1'> = [];
      for (const item of compiled) {
        if (await probeHardwareEncoderUsable(item.enc)) {
          working.push(item.codec);
        }
      }
      if (working.length > 0) {
        found.push({ vendor: spec.vendor, label: spec.label, codecs: working });
      }
    })
  );

  // Deterministic vendor order: nvenc -> qsv -> amf
  const order = { nvenc: 0, qsv: 1, amf: 2 };
  found.sort((a, b) => order[a.vendor] - order[b.vendor]);
  return found;
}

export async function probeMediaMetadata(filePath: string, signal?: AbortSignal): Promise<FileMetadata | undefined> {
  const parsed = await readProbe(filePath, 'metadata', signal);
  return parsed && metadataOf(parsed);
}

export function metadataOf(parsed: ProbeResult): FileMetadata {
  const { streams } = parsed;
  const main = mainVideo(streamsOf(parsed));
  const vStream = streams.find((s) => (main ? s.index === main.index : s.codec_type === 'video'));
  const aStream = streams.find((s) => s.codec_type === 'audio');
  const fmt = parsed.format || {};

  let fps: number | undefined;
  if (typeof vStream?.avg_frame_rate === 'string' && vStream.avg_frame_rate.includes('/')) {
    const [n, d] = vStream.avg_frame_rate.split('/').map(Number);
    if (d > 0) fps = Math.round((n / d) * 100) / 100;
  }

  return {
    width: vStream?.width ? Number(vStream.width) : undefined,
    height: vStream?.height ? Number(vStream.height) : undefined,
    duration: fmt.duration ? Math.round(Number(fmt.duration) * 100) / 100 : undefined,
    fps,
    videoCodec: typeof vStream?.codec_name === 'string' ? vStream.codec_name.toUpperCase() : undefined,
    audioCodec: typeof aStream?.codec_name === 'string' ? aStream.codec_name.toUpperCase() : undefined,
    bitrate: fmt.bit_rate ? Math.round(Number(fmt.bit_rate) / 1000) : undefined,
    sampleRate: aStream?.sample_rate ? Number(aStream.sample_rate) : undefined,
    channels: aStream?.channels ? Number(aStream.channels) : undefined,
    format: typeof fmt.format_name === 'string' ? fmt.format_name.split(',')[0].toUpperCase() : undefined,
  };
}

function parseTimeSeconds(str: string): number {
  const m = str.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const TELLING = /no space left on device|bitrate too low for this video/i;

export async function runFfmpeg(
  args: string[],
  durationSec?: number,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal,
  cwd?: string
): Promise<void> {
  if (signal?.aborted) {
    throw new ConversionCancelledError();
  }

  return new Promise((resolve, reject) => {
    const proc = startProgram(resolveFfmpegCommand(), ['-hide_banner', ...args], { windowsHide: true, cwd });
    let stderrTail = '';
    /** The one line that tells. Behind it come statistics, which would push it out of what is kept. */
    let reason = '';
    // This process owns only a temporary output. A graceful quit can wait forever on a blocked input.
    const onAbort = () => {
      try {
        proc.kill('SIGKILL');
      } catch (err) {
        reject(err);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();

    proc.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      stderrTail = (stderrTail + str).slice(-2500);
      reason ||= TELLING.exec(stderrTail)?.[0] ?? '';
      if (onProgress && durationSec && durationSec > 0) {
        const cur = parseTimeSeconds(str);
        if (cur > 0) {
          const pct = Math.min(96, Math.max(8, Math.round((cur / durationSec) * 100)));
          const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
          onProgress(pct, `已处理 ${clock(cur)}，共 ${clock(durationSec)}`);
        }
      }
    });

    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      if (proc.pid !== undefined) reject(err);
      else if ((err as NodeJS.ErrnoException).code === 'ENOENT') reject(new MissingToolError('ffmpeg'));
      else reject(new MissingToolError('ffmpeg', true)); // there, but Windows cannot start it
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        reject(new ConversionCancelledError());
      } else if (code === 0) {
        resolve();
      } else {
        // It is the file in most cases. A damaged program fails at anything, even at telling its version
        void versionOf(resolveFfmpegCommand()).then((works) =>
          reject(works ? new Error(`FFmpeg 退出码 ${code}: ${reason || stderrTail.slice(-400)}`) : new MissingToolError('ffmpeg', true))
        );
      }
    });
  });
}

// Only for suspect durations. Count decoded mono samples without keeping any audio in memory.
async function decodedSeconds(file: string, signal?: AbortSignal): Promise<number> {
  if (signal?.aborted) throw new ConversionCancelledError();
  return new Promise((resolve, reject) => {
    const proc = startProgram(
      resolveFfmpegCommand(),
      ['-nostdin', '-v', 'error', '-i', file, '-map', '0:a:0', '-af', 'asetpts=N/SR/TB', '-ar', '8000', '-ac', '1', '-f', 's16le', 'pipe:1'],
      { timeout: 120_000, killSignal: 'SIGKILL' }
    );
    const cancel = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', cancel, { once: true });
    let bytes = 0;
    proc.stderr.resume();
    proc.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
    });
    proc.on('error', (err) => {
      signal?.removeEventListener('abort', cancel);
      reject(err);
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) reject(new ConversionCancelledError());
      else if (code !== 0) reject(new Error('无法完成音频时长校验，请检查音轨'));
      else resolve(bytes / 16_000);
    });
  });
}

/** FFmpeg converts as much of half a file as there is, and calls that a success. */
export function cutShort(expected: number | undefined, actual: number | undefined): string[] {
  if (!expected || !actual || expected - actual < Math.max(1, expected * 0.05)) return [];
  const seconds = (n: number) => (n < 2 ? Number(n.toFixed(3)) : Math.round(n));
  return [`结果只有 ${seconds(actual)} 秒，原文件标明有 ${seconds(expected)} 秒：它可能没有下载完整，或者中间有损坏`];
}

function resolutionHeight(res?: ConversionOptions['resolution']): number | null {
  switch (res) {
    case '1080p':
      return 1080;
    case '720p':
      return 720;
    case '480p':
      return 480;
    case '360p':
      return 360;
    default:
      return null;
  }
}

/** Animated pictures grow quickly, so without a choice they are kept small. */
function animationHeight(res?: ConversionOptions['resolution']): number {
  return resolutionHeight(res) ?? (res === 'original' ? 16_384 : 480);
}

/** 1080p names the short side: an upright video of 1080 x 1920 is one. Never enlarges, and keeps both sides even. */
function scaleTo(size: number): string {
  const short = (side: string) => `trunc(min(${size},${side})/2)*2`;
  return `scale='if(gt(iw,ih),-2,${short('iw')})':'if(gt(iw,ih),${short('ih')},-2)'`;
}


/**
 * Brings the bright colors of an HDR video down to what an ordinary screen shows. Without it the numbers are taken for
 * ordinary ones, and the picture turns grey and pale.
 */
export const toneMapping = (transfer: string): string =>
  `zscale=tin=${transfer}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,` +
  'tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';

const sizeText = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;

/** Formats that can hold a cover picture, in the form FFmpeg writes it. */
const COVER_FORMATS = new Set(['mp3', 'm4a', 'flac', 'aiff']);

const LOSSY_48K_FORMATS = new Set(['mp3', 'mp2', 'ac3', 'wma', 'ogg']);
const STEREO_FORMATS = new Set(['mp3', 'mp2', 'wma']);

/** libopus refuses the "5.1(side)" layout that AC-3 and DTS tracks use. */
const OPUS_LAYOUTS = 'aformat=channel_layouts=7.1|5.1|stereo|mono';

/** Below this a single channel sounds better than two poor ones. */
const LEAST_STEREO_KBPS = 64;

interface SoundWish {
  /** Of which track; without it, of whatever FFmpeg picks. */
  track?: number;
  /** Instead of the usual bit rate. */
  kbps?: number;
  filters?: string[];
  /** Some of the sound has a rate other than the two of discs and films. */
  hasOddRate?: boolean;
}

/** Audio encoder settings of each video container. */
function videoAudioArgs(target: string, { track, kbps, filters = [], hasOddRate }: SoundWish = {}): string[] {
  const at = track === undefined ? '' : `:${track}`;
  const encode = (codec: string, usual: number, more: string[] = []) => {
    const chain = [...filters, ...(target === 'webm' ? [OPUS_LAYOUTS] : [])];
    return [
      ...[`-c:a${at}`, codec, `-b:a${at}`, `${kbps ?? usual}k`, ...more],
      ...(kbps && kbps < LEAST_STEREO_KBPS ? ['-ac', '1'] : []),
      ...(chain.length > 0 ? [`-filter:a${at}`, chain.join(',')] : []),
    ];
  };
  // WMA and Vorbis cannot do every rate with every bit rate, and then FFmpeg gives up
  const usualRate = hasOddRate ? ['-ar', '48000'] : [];
  switch (target) {
    case 'webm':
      return encode('libopus', 128);
    case 'avi':
      return encode('libmp3lame', 192);
    case 'flv':
      return encode('aac', 128, ['-ar', '44100']);
    case 'wmv':
      return encode('wmav2', 128, ['-ac', '2', ...usualRate]);
    case 'ogv':
      return kbps ? encode('libvorbis', kbps, usualRate) : [`-c:a${at}`, 'libvorbis', `-q:a${at}`, '4', ...(filters.length > 0 ? [`-filter:a${at}`, filters.join(',')] : [])];
    case '3gp':
      return encode('aac', 96, ['-ar', '44100', '-ac', '2']);
    default:
      return encode('aac', 160);
  }
}

export async function convertMedia(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<MediaConvertResult> {
  if (signal?.aborted) throw new ConversionCancelledError();

  const probe = await readProbe(inputPath, 'streams', signal);
  const meta = metadataOf(probe);
  const streams = streamsOf(probe);
  const duration = meta?.duration;
  const audioTracks = streams.filter((st) => st.type === 'audio').length;
  const hasOddRate = probe.streams.some((st) => st.codec_type === 'audio' && ![44_100, 48_000].includes(Number(st.sample_rate)));
  const video = mainVideo(streams);
  const shown = `0:${video?.index ?? 'v:0'}`;
  const hdr = video?.hdr;
  const canToneMap = hdr !== undefined && (await toneMappingDetection.get());
  const sdr = canToneMap ? [toneMapping(hdr)] : [];
  const hdrNotice = !hdr
    ? []
    : canToneMap
      ? ['这是 HDR 视频，颜色已转换成普通屏幕能正常显示的样子']
      : ['这是 HDR 视频，电脑上的 FFmpeg 不能转换它的颜色，画面可能偏灰。到“设置”里装上转换用的组件再转一次就好了'];

  onProgress?.(10, '正在准备');

  const inputTrimArgs: string[] = [];
  if (
    typeof options.trimStart === 'number' &&
    typeof options.trimEnd === 'number' &&
    options.trimEnd > 0 &&
    options.trimStart >= options.trimEnd
  ) {
    throw new Error('裁剪起始时间必须小于结束时间');
  }
  if (duration && options.trimStart && options.trimStart >= duration) {
    throw new Error(`裁剪从第 ${options.trimStart} 秒开始，但片长只有 ${duration} 秒`);
  }
  if (typeof options.trimStart === 'number' && options.trimStart > 0) {
    inputTrimArgs.push('-ss', String(options.trimStart));
  }
  if (typeof options.trimEnd === 'number' && options.trimEnd > 0) {
    inputTrimArgs.push('-to', String(options.trimEnd));
  }
  /** What the progress is measured against. */
  const outputDuration = duration && Math.min(options.trimEnd || duration, duration) - (options.trimStart || 0);
  const edits = pictureFilters(options);
  const volume = volumeFilters(options);

  // Case 1: Video / APNG -> Keyframe Image (PNG / JPG / BMP / TIFF / AVIF / ICO)
  if (['png', 'jpg', 'bmp', 'tiff', 'avif', 'ico'].includes(targetFormat)) {
    const warnings = [...hdrNotice];
    const ts = sourceFormat === 'apng' ? 0 : options.frameTime ?? Math.min(1, (duration ?? 2) * 0.25);
    const frame = path.join(tempDir, `frame-${Date.now()}-${nanoid(6)}.png`);
    // 8 bits per channel are what every viewer shows; only APNG has transparency to keep
    const picture = ['-map', shown, ...(sdr.length > 0 ? ['-vf', sdr.join(',')] : []), '-pix_fmt', sourceFormat === 'apng' ? 'rgba' : 'rgb24'];
    try {
      await runFfmpeg(['-y', '-ss', String(ts), '-i', inputPath, ...picture, '-frames:v', '1', frame], 1, onProgress, signal);
      const isThere = () => fs.stat(frame).catch(() => null);
      if (!(await isThere()) && sourceFormat === 'mpegts') {
        // A transport stream has no index to jump by, so it is read up to that time
        await runFfmpeg(['-y', '-i', inputPath, '-ss', String(ts), ...picture, '-frames:v', '1', frame], 1, onProgress, signal);
      }
      if (!(await isThere())) {
        // Nothing is shown at that time any more: the end of the video, or only sound goes on
        await runFfmpeg(['-y', '-sseof', '-3', '-i', inputPath, ...picture, '-update', '1', frame], undefined, undefined, signal);
        if (!(await isThere())) throw new Error('视频里没有可以截取的画面');
        warnings.push(`第 ${ts} 秒没有画面${duration ? `（片长 ${duration} 秒）` : ''}，已改为截取最后一帧`);
      }
      const { convertImage } = await import('./imageEngine.js');
      const short = resolutionHeight(options.resolution);
      const taken = await sharp(frame).metadata();
      const { width, height } = editedSize(taken.width, taken.height, options);
      const isLarger = short !== null && Math.min(width, height) > short;
      const sized = !isLarger || options.width || options.height ? options : { ...options, [width < height ? 'width' : 'height']: short };
      const res = await convertImage(frame, 'png', targetFormat, outputPath, sized, tempDir, onProgress, signal);
      onProgress?.(100, '关键帧提取完成');
      return {
        outputPath: res.outputPath,
        engineUsed: `FFmpeg + ${res.engineUsed}`,
        metadata: res.metadata,
        warnings: [...warnings, ...(res.warnings ?? [])],
        commandSummary: `ffmpeg frame@${ts}s -> ${targetFormat}`,
      };
    } finally {
      await fs.unlink(frame).catch(() => {});
    }
  }

  // Case 2: Video -> High-quality 2-pass Palette GIF
  if (targetFormat === 'gif') {
    const fps = options.fps && options.fps > 0 ? options.fps : 15;
    const targetH = animationHeight(options.resolution);
    const palettePath = path.join(tempDir, `palette-${Date.now()}-${nanoid(6)}.png`);
    const vf = [`fps=${fps}`, ...edits, `${scaleTo(targetH)}:flags=lanczos`, ...sdr].join(',');

    try {
      onProgress?.(25, '正在挑选颜色');
      await runFfmpeg(['-y', ...inputTrimArgs, '-i', inputPath, '-map', shown, '-vf', `${vf},palettegen`, palettePath], undefined, undefined, signal);
      onProgress?.(55, '正在画成动图');
      await runFfmpeg(
        [
          '-y',
          ...inputTrimArgs,
          '-i',
          inputPath,
          '-i',
          palettePath,
          '-lavfi',
          `[${shown}] ${vf} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=3`,
          outputPath,
        ],
        outputDuration,
        onProgress,
        signal
      );
    } finally {
      await fs.unlink(palettePath).catch(() => {});
    }

    onProgress?.(100, '高清调色板 GIF 生成完成');
    const outMeta = await probeMediaMetadata(outputPath, signal);
    return {
      outputPath,
      engineUsed: 'FFmpeg (2-Pass PaletteGen)',
      metadata: outMeta,
      warnings: hdrNotice,
      commandSummary: `ffmpeg palettegen/paletteuse fps=${fps} maxH=${targetH}`,
    };
  }

  // Case 3: Video -> Animated WebP or APNG
  if (targetFormat === 'webp' || targetFormat === 'apng') {
    const fps = options.fps && options.fps > 0 ? options.fps : 15;
    const targetH = animationHeight(options.resolution);
    const vf = [`fps=${fps}`, ...edits, `${scaleTo(targetH)}:flags=lanczos`, ...sdr].join(',');
    const args =
      targetFormat === 'webp'
        ? [
            '-y',
            ...inputTrimArgs,
            '-i',
            inputPath,
            '-map',
            shown,
            '-vf',
            vf,
            '-vcodec',
            'libwebp_anim',
            '-loop',
            '0',
            '-q:v',
            String(options.quality ?? 75),
            '-an',
            outputPath,
          ]
        : ['-y', ...inputTrimArgs, '-i', inputPath, '-map', shown, '-vf', vf, '-plays', '0', '-f', 'apng', '-an', outputPath];

    await runFfmpeg(args, outputDuration, onProgress, signal);
    onProgress?.(100, `${targetFormat.toUpperCase()} 动图编码完成`);
    const outMeta = await probeMediaMetadata(outputPath, signal);
    return {
      outputPath,
      engineUsed: `FFmpeg (${targetFormat === 'webp' ? 'libwebp_anim' : 'apng'})`,
      metadata: outMeta,
      warnings: hdrNotice,
      commandSummary: `ffmpeg -vf ${vf} -> ${targetFormat}`,
    };
  }

  // Case 4: Audio output (from Audio OR Video!)
  const AUDIO_TARGETS = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr'];
  if (AUDIO_TARGETS.includes(targetFormat)) {
    const args: string[] = [];
    const source = streams.find((st) => st.type === 'audio');
    if (!source) throw new Error(streams.length > 0 ? '这个文件里没有声音，无法提取音频' : '文件已损坏或不完整，读不出内容。可能是没有下载完');

    // Evening out sets the loudness by itself
    const filters: string[] = options.normalizeAudio ? [] : [...volume];
    if (options.normalizeAudio) filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    if (options.tempo && options.tempo !== 1 && options.tempo >= 0.5 && options.tempo <= 2.0) {
      filters.push(`atempo=${options.tempo}`);
    }
    // Old RealMedia audio packets can all carry the same time. Ogg granules then discard almost all the samples.
    const rebuildClock = sourceFormat === 'rmvb' && !source.duration;
    if (rebuildClock) filters.unshift('asetpts=N/SR/TB');
    if (targetFormat === 'opus') filters.push(OPUS_LAYOUTS);
    if (filters.length > 0) {
      args.push('-af', filters.join(','));
    }

    const warnings: string[] = [];
    let bitrate: string = options.audioBitrate ?? '192k';
    let vorbisQuality = false;
    if (targetFormat === 'amr') {
      args.push('-ar', '8000', '-ac', '1');
    } else {
      let rate: number | undefined = options.sampleRate ? fitSampleRate(targetFormat, options.sampleRate) : undefined;
      if (options.sampleRate && rate !== options.sampleRate) {
        warnings.push(`${targetFormat.toUpperCase()} 不支持 ${options.sampleRate / 1000} kHz，已改用 ${rate! / 1000} kHz`);
      }
      const sourceRate = meta?.sampleRate ?? 44100;
      if (targetFormat === 'opus') rate = 48000;
      else if (!rate && sourceRate > 48000 && LOSSY_48K_FORMATS.has(targetFormat)) rate = 48000;
      else if (!rate && isDsd(source.codec)) rate = DSD_SAMPLE_RATE;
      else if (!rate && options.normalizeAudio) rate = sourceRate; // loudnorm works at 192 kHz and would leave it at that
      if (rate) args.push('-ar', String(rate));

      let channels = options.channels === 'mono' ? 1 : options.channels === 'stereo' ? 2 : undefined;
      if (!channels && (meta?.channels ?? 2) > 2 && STEREO_FORMATS.has(targetFormat)) channels = 2;
      if (channels) args.push('-ac', String(channels));

      const fitted = fitAudioBitrate(targetFormat, options.audioBitrate, rate ?? sourceRate, channels ?? meta?.channels ?? 2);
      vorbisQuality = !fitted || (channels ?? meta?.channels ?? 2) > 2;
      if (fitted) {
        if (options.audioBitrate && fitted !== options.audioBitrate) {
          warnings.push(`这组采样率和声道下 ${targetFormat.toUpperCase()} 最高只支持 ${fitted}，已按 ${fitted} 输出`);
        }
        bitrate = fitted;
      }
    }
    if (audioTracks > 1) warnings.push(`源文件有 ${audioTracks} 条音轨，只提取了 1 条`);

    const cover = streams.find((st) => st.isCover);
    const keepsCover = cover !== undefined && COVER_FORMATS.has(targetFormat);
    if (cover && !keepsCover) warnings.push(`${targetFormat.toUpperCase()} 不能内嵌封面，封面图片未保留`);

    const depth = source.bitDepth ?? 16;
    switch (targetFormat) {
      case 'mp3':
        args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
        break;
      case 'wav':
        args.push('-c:a', source.isFloat ? 'pcm_f32le' : `pcm_s${depth}le`);
        break;
      case 'flac':
        // FLAC has no floating point; its 24 bits are more than any recording holds
        args.push(...flacEncoder(depth), '-compression_level', '6');
        break;
      case 'aac':
        args.push('-c:a', 'aac', '-b:a', bitrate);
        break;
      case 'm4a':
        args.push('-c:a', 'aac', '-b:a', bitrate, '-movflags', '+faststart');
        break;
      case 'ogg':
        // Vorbis refuses bit rates that do not suit the recording, such as those of a phone; a quality always does
        args.push('-c:a', 'libvorbis', ...(vorbisQuality ? ['-q:a', '5'] : ['-b:a', bitrate]));
        break;
      case 'opus':
        args.push('-c:a', 'libopus', '-b:a', bitrate);
        break;
      case 'aiff':
        args.push('-c:a', `pcm_s${depth}be`, '-write_id3v2', '1');
        break;
      case 'ac3':
        args.push('-c:a', 'ac3', '-b:a', bitrate);
        break;
      case 'wma':
        args.push('-c:a', 'wmav2', '-b:a', bitrate);
        break;
      case 'mp2':
        args.push('-c:a', 'mp2', '-b:a', bitrate);
        break;
      case 'amr':
        args.push('-c:a', 'libopencore_amrnb', '-b:a', '12.2k');
        break;
    }

    // Ogg files keep title and artist with the audio track, all others with the file
    if (['ogg', 'opus'].includes(sourceFormat)) args.push('-map_metadata', '0:s:a:0');
    const run = (coverArgs: string[]) =>
      runFfmpeg(
        ['-y', ...inputTrimArgs, '-i', inputPath, '-map', `0:${source.index}`, ...coverArgs, ...args, outputPath],
        outputDuration && outputDuration / (options.tempo || 1),
        onProgress,
        signal
      );
    if (keepsCover) {
      const codec = ['mjpeg', 'png'].includes(cover.codec) ? 'copy' : 'mjpeg';
      try {
        await run(['-map', `0:${cover.index}`, '-c:v', codec, '-disposition:v', 'attached_pic']);
      } catch (err) {
        if (err instanceof ConversionCancelledError) throw err;
        warnings.push('封面图片无法写入，已只保留声音');
        await run([]);
      }
    } else {
      await run([]);
    }
    const outMeta = await probeMediaMetadata(outputPath, signal);
    const trackDuration = outputDuration && Math.min(outputDuration, (source.duration ?? Infinity) - (options.trimStart || 0));
    const headerExpected = trackDuration && trackDuration / (options.tempo || 1);
    let expected = headerExpected;
    let actual = outMeta?.duration;
    if (rebuildClock) warnings.push('源音轨没有有效时长，已按解码样本重建时间戳，请核对音频');
    if (rebuildClock || actual == null || (expected && expected >= 0.5 && actual < expected * 0.1)) {
      actual = await decodedSeconds(outputPath, signal);
      const decodedExpected =
        !options.trimStart && !options.trimEnd
          ? (await decodedSeconds(inputPath, signal)) / (options.tempo || 1)
          : expected;
      if (!actual || (decodedExpected && decodedExpected >= 0.5 && actual < decodedExpected * 0.1)) {
        await fs.rm(outputPath, { force: true }).catch(() => {});
        throw new Error(`音频疑似严重截短，实际只解码出 ${Number(actual.toFixed(3))} 秒，未保存`);
      }
      if (outMeta?.duration != null && Math.abs(outMeta.duration - actual) > 0.25) {
        warnings.push(`容器标明的时长不准确，实际解码约 ${Number(actual.toFixed(3))} 秒`);
      }
      // Preserve larger headerExpected so severely truncated/corrupted input files still emit the cutShort warning
      if (!expected || (decodedExpected && decodedExpected > expected)) {
        expected = decodedExpected;
      }
    }
    warnings.push(...cutShort(expected, actual));
    onProgress?.(100, `${targetFormat.toUpperCase()} 音频转码完成`);
    return {
      outputPath,
      engineUsed: `FFmpeg (${targetFormat.toUpperCase()})`,
      metadata: outMeta,
      warnings,
      commandSummary: `ffmpeg -vn -b:a ${bitrate}${options.normalizeAudio ? ' loudnorm' : ''}${options.tempo && options.tempo !== 1 ? ` tempo=${options.tempo}x` : ''} -> ${targetFormat}`,
    };
  }

  // Case 5a: lossless rewrapping. Pictures are never touched; only audio tracks the container cannot hold are converted
  const warnings: string[] = [];
  const isAppleContainer = ['mp4', 'mov', 'm4v'].includes(targetFormat);
  const muxerArgs = [
    ...(isAppleContainer ? ['-movflags', '+faststart'] : []),
    ...(targetFormat === 'mpegts' ? ['-f', 'mpegts'] : []),
  ];
  const limitBytes = options.targetSizeKB && options.targetSizeKB > 0 ? options.targetSizeKB * 1024 : Infinity;
  const isTooLarge = async (file: string, share = 1) => limitBytes < Infinity && (await fs.stat(file)).size * share > limitBytes;
  /** What is left of a file that keeps to the limit already need not be squeezed. */
  const mustShrink = await isTooLarge(inputPath, duration && outputDuration ? outputDuration / duration : 1);
  const hasVideoFilters =
    Boolean(resolutionHeight(options.resolution)) || Boolean(options.fps && options.fps > 0) || edits.length > 0 || mustShrink;
  if (options.remuxCopy && REMUX_TARGETS.has(targetFormat) && !hasVideoFilters) {
    const { codec: videoCodec, isTurned } = video ?? {};
    let copied = false;
    if (canCopyVideo(streams, targetFormat)) {
      onProgress?.(35, `正在装进 ${targetFormat.toUpperCase()}，画面不重新压缩`);
      const plan = planStreams(streams, targetFormat, {
        mute: options.muteAudio,
        copy: true,
        editsSound: volume.length > 0,
        audioArgs: (track) => videoAudioArgs(targetFormat, { track, filters: volume, hasOddRate }),
      });
      try {
        await runFfmpeg(
          [
            '-y',
            ...inputTrimArgs,
            '-i',
            inputPath,
            ...plan.args,
            '-c:v',
            'copy',
            ...(videoCodec === 'hevc' ? hevcContainerArgs(targetFormat) : []),
            ...muxerArgs,
            outputPath,
          ],
          outputDuration,
          onProgress,
          signal
        );
        copied = true;
      } catch (remuxErr) {
        if (remuxErr instanceof ConversionCancelledError) throw remuxErr;
      }
      if (copied && !(await isTooLarge(outputPath))) {
        onProgress?.(100, `无损换封装完成 (${targetFormat.toUpperCase()})`);
        const outMeta = await probeMediaMetadata(outputPath, signal);
        return {
          outputPath,
          engineUsed: 'FFmpeg Remux (Stream Copy)',
          metadata: outMeta,
          warnings: [
            ...plan.warnings,
            ...(options.trimStart ? ['画面原样搬过去时只能从关键画面切开，开头可能比选的位置早几秒；要切得准，请关掉“只换外壳”'] : []),
            ...cutShort(outputDuration, outMeta?.duration),
          ],
          commandSummary: `ffmpeg -c:v copy ${plan.args.join(' ')} -> ${targetFormat}`,
        };
      }
    }
    onProgress?.(20, '原来的画面放不进这种格式，正在重新压缩');
    if (!copied) {
      warnings.push(
        isTurned && (targetFormat === 'mpegts' || targetFormat === 'flv')
          ? `这是竖着拍的视频，直接放进 ${targetFormat.toUpperCase()} 会躺倒，已重新编码，不是无损换封装`
          : `${videoCodec ? `${videoCodec.toUpperCase()} 视频` : '源视频'}不能直接放进 ${targetFormat.toUpperCase()}，已重新编码，不是无损换封装`
      );
    }
  }

  // Case 5b: Video -> Video transcoding (with optional GPU Hardware Acceleration + automatic CPU fallback)
  warnings.push(...hdrNotice);
  const chosenShort = resolutionHeight(options.resolution);
  const crf = Math.min(35, Math.max(16, options.crf ?? 23));
  let videoCodec = options.videoCodec ?? 'auto';
  if (videoCodec !== 'auto' && videoCodecsFor(targetFormat).length > 0 && !videoCodecsFor(targetFormat).includes(videoCodec)) {
    warnings.push(`${targetFormat.toUpperCase()} 不支持 ${videoCodec.toUpperCase()} 编码，已改用默认编码`);
    videoCodec = 'auto';
  }
  const wantsGpu = Boolean(options.hardwareAccel && options.hardwareAccel !== 'cpu');
  const gpus = wantsGpu ? await detectHardwareEncoders() : [];

  const encode = async (encoder: VideoEncoder, trackArgs: string[], short: number | null): Promise<void> => {
    // Phones and screen recorders film unevenly. Both rounds have to see the same pictures, and only MKV and WebM
    // keep the time of each: in the others FFmpeg repeats pictures up to 1000 times a second, or writes too short a film
    const isSteady = encoder.firstPass || !['mkv', 'webm'].includes(targetFormat);
    const fps = options.fps && options.fps > 0 ? options.fps : isSteady && steadyRate(probe.streams.find((st) => st.index === video?.index), probe.format);
    const filters = [...edits, short ? scaleTo(short) : 'scale=trunc(iw/2)*2:trunc(ih/2)*2', ...sdr, ...(fps ? [`fps=${fps}`] : [])];
    const source = ['-y', ...inputTrimArgs, '-i', path.resolve(inputPath)];
    const result = [...trackArgs, '-vf', filters.join(','), ...encoder.args, ...muxerArgs, path.resolve(outputPath)];
    if (!encoder.firstPass) return runFfmpeg([...source, ...result], outputDuration, onProgress, signal);

    // The notes of the first round have fixed names, and one of the encoders takes no path with a colon in it
    const notes = await fs.mkdtemp(path.join(path.resolve(tempDir), 'passes-'));
    const half = (from: number) => onProgress && ((pct: number, msg: string) => onProgress(Math.round(from + pct / 2), msg));
    try {
      const look = ['-map', shown, '-vf', filters.join(','), ...encoder.firstPass, '-an', '-f', 'null', '-'];
      await runFfmpeg([...source, ...look], outputDuration, half(0), signal, notes);
      await runFfmpeg([...source, ...result], outputDuration, half(48), signal, notes);
    } finally {
      await fs.rm(notes, { recursive: true, force: true }).catch(() => {});
    }
  };

  /** With the graphics card if it can, and with every track if they all go along. Says what did not. */
  const encodeAnyhow = async (rate: VideoRate, short: number | null, kept: typeof streams, kbps?: number) => {
    const sound = { kbps, filters: volume, hasOddRate };
    const tracks = planStreams(kept, targetFormat, {
      mute: options.muteAudio,
      copy: false,
      audioArgs: (track) => videoAudioArgs(targetFormat, { ...sound, track }),
    });
    const mainTracks = options.muteAudio ? ['-an'] : videoAudioArgs(targetFormat, sound);
    const trackArgs = tracks.args.length > 0 ? tracks.args : mainTracks;
    const encoder = (withGpu: boolean) =>
      chooseVideoEncoder({
        target: targetFormat,
        codec: videoCodec,
        rate,
        gpus: withGpu ? gpus : [],
        accel: options.hardwareAccel,
        isTransparent: streams.some((st) => st.isTransparent),
      });
    if (gpus.length > 0) {
      try {
        const { engineTag } = encoder(true);
        await encode(encoder(true), trackArgs, short);
        return { engineTag, warnings: tracks.warnings };
      } catch (err) {
        if (err instanceof ConversionCancelledError) throw err;
        onProgress?.(20, '显卡这次用不上，改用处理器');
      }
    }
    const { engineTag } = encoder(false);
    try {
      await encode(encoder(false), trackArgs, short);
      return { engineTag, warnings: tracks.warnings };
    } catch (err) {
      // An odd extra track must not cost the user the whole video
      if (err instanceof ConversionCancelledError || kept.filter((st) => st.type === 'audio' || st.type === 'subtitle').length < 2) throw err;
      await encode(encoder(false), mainTracks, short);
      return { engineTag, warnings: ['部分音轨或字幕无法转换，只保留了主要的视频和音频'] };
    }
  };

  /** Encodes so that the file stays within the limit; `seconds` is how long the result is. */
  const encodeToSize = async (seconds: number) => {
    const limit = sizeText(limitBytes);
    const light = onlyWhatMatters(streams);
    const hasSound = !options.muteAudio && audioTracks > 0;
    const upright = video?.isTurned ? { width: meta?.height, height: meta?.width } : { width: meta?.width, height: meta?.height };
    let { width, height } = editedSize(upright.width || 1280, upright.height || 720, options);
    const shrink = chosenShort ? Math.min(1, chosenShort / Math.min(width, height)) : 1;
    [width, height] = [width * shrink, height * shrink];
    const plan = planSize({ limitBytes, seconds, width, height, fps: options.fps || meta?.fps || 30, hasSound, efficiency: efficiencyOf(targetFormat, videoCodec) });
    if (!plan) {
      const length = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
      throw new Error(`这段视频长 ${length}，压到 ${limit} 就糊得看不清了。至少要 ${leastMegabytes(seconds, hasSound)} MB，也可以只转其中一段`);
    }
    const [fullSide, bits] = [Math.min(width, height), plan.audioKbps || undefined];
    let shortSide = plan.shortSide;
    let kbps = plan.videoKbps;
    let result: Awaited<ReturnType<typeof encodeAnyhow>> | undefined;
    for (let tries = 1; ; ) {
      const smaller = smallerSide(shortSide ?? fullSide);
      try {
        result = await encodeAnyhow({ kbps }, shortSide ?? chosenShort, light.streams, bits);
      } catch (err) {
        // The encoders of old formats give up when the bits do not suffice for a picture of this size
        if (!smaller || !isTooFewBits(err)) throw err;
        shortSide = smaller;
        continue;
      }
      const { size } = await fs.stat(outputPath);
      if (tries >= 5 || size <= limitBytes) break;
      kbps = lowerRate(kbps, plan.audioKbps, seconds, size, limitBytes);
      if (tries > 2) kbps = Math.floor(kbps * 0.92); // short clips miss what they were given by more
      if (smaller && tries > 1 && (tries === 4 || size > limitBytes * 1.05)) {
        // Fewer bits alone did not help. A smaller picture can do with all that there are
        shortSide = smaller;
        if (tries === 2) kbps = plan.videoKbps;
      }
      tries++;
    }
    const notes = [...light.warnings];
    if (shortSide) notes.push(`为了放进 ${limit}，画面缩小到了 ${shortSide}p`);
    if (await isTooLarge(outputPath)) {
      const { size } = await fs.stat(outputPath);
      notes.push(`已尽力压缩到 ${sizeText(size) === limit ? `${Math.ceil(size / 1024)} KB` : sizeText(size)}，仍大于目标 ${limit}；请放宽目标，或只转其中一段`);
    }
    return { engineTag: result.engineTag, warnings: [...notes, ...result.warnings], kbps };
  };

  let done: { engineTag: string; warnings: string[]; kbps?: number } | undefined;
  if (!mustShrink || !outputDuration) done = await encodeAnyhow({ crf }, chosenShort, streams);
  if (!done || (await isTooLarge(outputPath))) {
    const seconds = outputDuration || (await probeMediaMetadata(outputPath, signal))?.duration;
    if (seconds) done = await encodeToSize(seconds);
    else done!.warnings.push('读不出这段视频有多长，没法压到指定的大小');
  }
  const { engineTag, kbps } = done!;
  warnings.push(...done!.warnings);

  onProgress?.(100, `${targetFormat.toUpperCase()} 视频封装完成`);
  const outMeta = await probeMediaMetadata(outputPath, signal);
  warnings.push(...cutShort(outputDuration, outMeta?.duration));

  return {
    outputPath,
    engineUsed: engineTag,
    metadata: outMeta,
    warnings,
    commandSummary: `ffmpeg ${kbps ? `b:v=${kbps}k` : `crf=${crf}`}${chosenShort ? ` ${chosenShort}p` : ''}${videoCodec !== 'auto' ? ` codec=${videoCodec}` : ''}${gpus.length > 0 ? ` hw=${options.hardwareAccel}` : ''}${options.muteAudio ? ' muted' : ''}`,
  };
}
