import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type { ConversionOptions, FileMetadata, HardwareEncoderInfo } from '../../shared/types.js';
import {
  resolveBinaryWithSource,
  resolveFfmpegCommand,
  resolveFfprobeCommand,
  type FfmpegSourceKind,
} from './ffmpegLocator.js';

export interface MediaConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  warnings?: string[];
  commandSummary?: string;
}

export class ConversionCancelledError extends Error {
  constructor(message = '转换任务已由用户取消') {
    super(message);
    this.name = 'ConversionCancelledError';
  }
}

let cachedFfmpegDetect: {
  available: boolean;
  version?: string;
  source: FfmpegSourceKind;
  ffmpegPath?: string;
} | null = null;

let cachedHwEncoders: HardwareEncoderInfo[] | null = null;

export function resetFfmpegCache(): void {
  cachedFfmpegDetect = null;
  cachedHwEncoders = null;
}

export async function detectFfmpeg(): Promise<{
  available: boolean;
  version?: string;
  source: FfmpegSourceKind;
  ffmpegPath?: string;
}> {
  if (cachedFfmpegDetect !== null) {
    return cachedFfmpegDetect;
  }
  const resolved = resolveBinaryWithSource('ffmpeg');
  return new Promise((resolve) => {
    const proc = spawn(resolved.command, ['-version'], { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => {
      cachedFfmpegDetect = { available: false, source: 'missing' };
      resolve(cachedFfmpegDetect);
    });
    proc.on('close', (code) => {
      if (code === 0) {
        const firstLine = out.split(/\r?\n/)[0]?.trim() || 'FFmpeg';
        cachedFfmpegDetect = {
          available: true,
          version: firstLine,
          source: resolved.source,
          ffmpegPath: resolved.command,
        };
        resolve(cachedFfmpegDetect);
      } else {
        cachedFfmpegDetect = { available: false, source: 'missing' };
        resolve(cachedFfmpegDetect);
      }
    });
  });
}

/**
 * Probes whether a specific FFmpeg hardware encoder actually initializes on this machine's GPU driver.
 */
async function probeHardwareEncoderUsable(encoderName: string): Promise<boolean> {
  const ffmpegBin = resolveFfmpegCommand();
  return new Promise((resolve) => {
    const proc = spawn(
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
      { windowsHide: true }
    );
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      resolve(false);
    }, 3500);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

export async function detectHardwareEncoders(): Promise<HardwareEncoderInfo[]> {
  if (cachedHwEncoders !== null) return cachedHwEncoders;
  const ff = await detectFfmpeg();
  if (!ff.available) {
    cachedHwEncoders = [];
    return [];
  }

  // First inspect ffmpeg -encoders list so we only probe encoders compiled into this binary
  const encoderListText = await new Promise<string>((resolve) => {
    const proc = spawn(resolveFfmpegCommand(), ['-hide_banner', '-encoders'], { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => resolve(''));
    proc.on('close', () => resolve(out));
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
  cachedHwEncoders = found;
  return found;
}

export async function probeMediaMetadata(filePath: string): Promise<FileMetadata | undefined> {
  return new Promise((resolve) => {
    const proc = spawn(
      resolveFfprobeCommand(),
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { windowsHide: true }
    );
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => resolve(undefined));
    proc.on('close', (code) => {
      if (code !== 0 || !out.trim()) return resolve(undefined);
      try {
        const parsed = JSON.parse(out);
        const streams: Array<Record<string, unknown>> = parsed.streams || [];
        const vStream = streams.find((s) => s.codec_type === 'video');
        const aStream = streams.find((s) => s.codec_type === 'audio');
        const fmt = parsed.format || {};

        let fps: number | undefined;
        if (typeof vStream?.avg_frame_rate === 'string' && vStream.avg_frame_rate.includes('/')) {
          const [n, d] = vStream.avg_frame_rate.split('/').map(Number);
          if (d > 0) fps = Math.round((n / d) * 100) / 100;
        }

        resolve({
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
        });
      } catch {
        resolve(undefined);
      }
    });
  });
}

function parseTimeSeconds(str: string): number {
  const m = str.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

export async function runFfmpeg(
  args: string[],
  durationSec?: number,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    throw new ConversionCancelledError();
  }

  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfmpegCommand(), ['-hide_banner', ...args], { windowsHide: true });
    let stderrTail = '';
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      try {
        proc.kill();
      } catch {}
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      stderrTail = (stderrTail + str).slice(-2500);
      if (onProgress && durationSec && durationSec > 0) {
        const cur = parseTimeSeconds(str);
        if (cur > 0) {
          const pct = Math.min(96, Math.max(8, Math.round((cur / durationSec) * 100)));
          onProgress(pct, `FFmpeg 转码中 ${cur.toFixed(1)}s / ${durationSec.toFixed(1)}s`);
        }
      }
    });

    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      if (aborted) reject(new ConversionCancelledError());
      else reject(new Error(`FFmpeg 启动失败: ${err.message}`));
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (aborted || signal?.aborted) {
        reject(new ConversionCancelledError());
      } else if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg 退出码 ${code}: ${stderrTail.slice(-400)}`));
      }
    });
  });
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

function selectHardwareEncoder(
  requestedAccel: ConversionOptions['hardwareAccel'],
  desiredCodec: 'h264' | 'h265' | 'av1',
  available: HardwareEncoderInfo[]
): { vendor: 'nvenc' | 'qsv' | 'amf'; encoder: string; label: string } | null {
  if (!requestedAccel || requestedAccel === 'cpu') return null;

  const matchingVendors =
    requestedAccel === 'auto'
      ? available
      : available.filter((hw) => hw.vendor === requestedAccel);

  for (const hw of matchingVendors) {
    if (!hw.codecs.includes(desiredCodec)) continue;
    const prefix = desiredCodec === 'h265' ? 'hevc' : desiredCodec;
    return {
      vendor: hw.vendor,
      encoder: `${prefix}_${hw.vendor}`,
      label: hw.label,
    };
  }
  return null;
}

function buildHwEncoderArgs(
  hw: { vendor: 'nvenc' | 'qsv' | 'amf'; encoder: string },
  crf: number
): string[] {
  if (hw.vendor === 'nvenc') {
    return ['-c:v', hw.encoder, '-preset', 'p4', '-rc', 'vbr', '-cq', String(crf), '-b:v', '0', '-pix_fmt', 'yuv420p'];
  }
  if (hw.vendor === 'qsv') {
    return ['-c:v', hw.encoder, '-global_quality', String(crf), '-pix_fmt', 'nv12'];
  }
  // AMD AMF
  return ['-c:v', hw.encoder, '-rc', 'cqp', '-qp_i', String(crf), '-qp_p', String(crf + 2), '-pix_fmt', 'yuv420p'];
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

  const meta = await probeMediaMetadata(inputPath);
  const duration = meta?.duration;

  onProgress?.(10, `正在初始化 FFmpeg (${sourceFormat.toUpperCase()} -> ${targetFormat.toUpperCase()})`);

  const inputTrimArgs: string[] = [];
  if (
    typeof options.trimStart === 'number' &&
    typeof options.trimEnd === 'number' &&
    options.trimEnd > 0 &&
    options.trimStart >= options.trimEnd
  ) {
    throw new Error('裁剪起始时间必须小于结束时间');
  }
  if (typeof options.trimStart === 'number' && options.trimStart > 0) {
    inputTrimArgs.push('-ss', String(options.trimStart));
  }
  if (typeof options.trimEnd === 'number' && options.trimEnd > 0) {
    inputTrimArgs.push('-to', String(options.trimEnd));
  }

  // Case 1: Video / APNG -> Keyframe Image (PNG / JPG / BMP / TIFF / AVIF / ICO)
  if (['png', 'jpg', 'bmp', 'tiff', 'avif', 'ico'].includes(targetFormat)) {
    const ts = sourceFormat === 'apng' ? 0 : options.frameTime ?? Math.min(1, (duration ?? 2) * 0.25);
    if (['avif', 'ico'].includes(targetFormat)) {
      const tmpPng = path.join(tempDir, `frame-${Date.now()}-${nanoid(6)}.png`);
      await runFfmpeg(['-y', '-ss', String(ts), '-i', inputPath, '-frames:v', '1', tmpPng], 1, onProgress, signal);
      try {
        const { convertImage } = await import('./imageEngine.js');
        const imgRes = await convertImage(tmpPng, 'png', targetFormat, outputPath, options, tempDir, onProgress);
        return {
          outputPath: imgRes.outputPath,
          engineUsed: `FFmpeg + ${imgRes.engineUsed}`,
          metadata: imgRes.metadata,
          commandSummary: `ffmpeg frame@${ts}s -> ${targetFormat}`,
        };
      } finally {
        await fs.unlink(tmpPng).catch(() => {});
      }
    }
    const args = ['-y', '-ss', String(ts), '-i', inputPath, '-frames:v', '1', '-q:v', '2', outputPath];
    await runFfmpeg(args, 1, onProgress, signal);
    onProgress?.(100, '关键帧提取完成');
    const outMeta = await probeMediaMetadata(outputPath);
    return {
      outputPath,
      engineUsed: 'FFmpeg Frame Extractor',
      metadata: outMeta,
      commandSummary: `ffmpeg -ss ${ts}s -frames:v 1 -> ${targetFormat}`,
    };
  }

  // Case 2: Video -> High-quality 2-pass Palette GIF
  if (targetFormat === 'gif') {
    const fps = options.fps && options.fps > 0 ? options.fps : 15;
    const targetH = resolutionHeight(options.resolution) ?? 480;
    const widthScale = targetH >= 720 ? 800 : targetH >= 480 ? 640 : 480;
    const palettePath = path.join(tempDir, `palette-${Date.now()}-${nanoid(6)}.png`);
    const vf = `fps=${fps},scale='min(${widthScale},iw)':-1:flags=lanczos`;

    try {
      onProgress?.(25, '第 1 阶段: 生成最佳色彩调色板 (palettegen)');
      await runFfmpeg(['-y', ...inputTrimArgs, '-i', inputPath, '-vf', `${vf},palettegen`, palettePath], undefined, undefined, signal);
      onProgress?.(55, '第 2 阶段: 应用调色板合成高清动图 (paletteuse)');
      await runFfmpeg(
        [
          '-y',
          ...inputTrimArgs,
          '-i',
          inputPath,
          '-i',
          palettePath,
          '-lavfi',
          `${vf} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=3`,
          outputPath,
        ],
        duration,
        onProgress,
        signal
      );
    } finally {
      await fs.unlink(palettePath).catch(() => {});
    }

    onProgress?.(100, '高清调色板 GIF 生成完成');
    const outMeta = await probeMediaMetadata(outputPath);
    return {
      outputPath,
      engineUsed: 'FFmpeg (2-Pass PaletteGen)',
      metadata: outMeta,
      commandSummary: `ffmpeg palettegen/paletteuse fps=${fps} maxW=${widthScale}`,
    };
  }

  // Case 3: Video -> Animated WebP or APNG
  if (targetFormat === 'webp' || targetFormat === 'apng') {
    const fps = options.fps && options.fps > 0 ? options.fps : 15;
    const targetH = resolutionHeight(options.resolution) ?? 480;
    const vf = `fps=${fps},scale=-2:'min(${targetH},ih)':flags=lanczos`;
    const args =
      targetFormat === 'webp'
        ? [
            '-y',
            ...inputTrimArgs,
            '-i',
            inputPath,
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
        : ['-y', ...inputTrimArgs, '-i', inputPath, '-vf', vf, '-plays', '0', '-f', 'apng', '-an', outputPath];

    await runFfmpeg(args, duration, onProgress, signal);
    onProgress?.(100, `${targetFormat.toUpperCase()} 动图编码完成`);
    const outMeta = await probeMediaMetadata(outputPath);
    return {
      outputPath,
      engineUsed: `FFmpeg (${targetFormat === 'webp' ? 'libwebp_anim' : 'apng'})`,
      metadata: outMeta,
      commandSummary: `ffmpeg -vf ${vf} -> ${targetFormat}`,
    };
  }

  // Case 4: Audio output (from Audio OR Video!)
  const AUDIO_TARGETS = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr'];
  if (AUDIO_TARGETS.includes(targetFormat)) {
    const args: string[] = ['-y', ...inputTrimArgs, '-i', inputPath, '-vn'];

    const filters: string[] = [];
    if (options.normalizeAudio) filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    if (options.tempo && options.tempo !== 1 && options.tempo >= 0.5 && options.tempo <= 2.0) {
      filters.push(`atempo=${options.tempo}`);
    }
    if (filters.length > 0) {
      args.push('-af', filters.join(','));
    }

    if (targetFormat === 'amr') {
      args.push('-ar', '8000', '-ac', '1');
    } else if (targetFormat === 'opus') {
      const opusRates = [8000, 12000, 16000, 24000, 48000];
      const requested = options.sampleRate ?? 48000;
      const safeRate = opusRates.includes(requested)
        ? requested
        : requested <= 24000
          ? 24000
          : 48000;
      args.push('-ar', String(safeRate));
      if (options.channels === 'mono') args.push('-ac', '1');
      else if (options.channels === 'stereo') args.push('-ac', '2');
    } else {
      if (options.sampleRate) args.push('-ar', String(options.sampleRate));
      if (options.channels === 'mono') args.push('-ac', '1');
      else if (options.channels === 'stereo') args.push('-ac', '2');
    }

    const bitrate = options.audioBitrate || '192k';

    switch (targetFormat) {
      case 'mp3':
        args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
        break;
      case 'wav':
        args.push('-c:a', 'pcm_s16le');
        break;
      case 'flac':
        args.push('-c:a', 'flac', '-compression_level', '6');
        break;
      case 'aac':
        args.push('-c:a', 'aac', '-b:a', bitrate);
        break;
      case 'm4a':
        args.push('-c:a', 'aac', '-b:a', bitrate, '-movflags', '+faststart');
        break;
      case 'ogg':
        args.push('-c:a', 'libvorbis', '-b:a', bitrate);
        break;
      case 'opus':
        args.push('-c:a', 'libopus', '-b:a', bitrate);
        break;
      case 'aiff':
        args.push('-c:a', 'pcm_s16be');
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

    args.push(outputPath);
    await runFfmpeg(args, duration, onProgress, signal);
    onProgress?.(100, `${targetFormat.toUpperCase()} 音频转码完成`);
    const outMeta = await probeMediaMetadata(outputPath);
    return {
      outputPath,
      engineUsed: `FFmpeg (${targetFormat.toUpperCase()})`,
      metadata: outMeta,
      commandSummary: `ffmpeg -vn -b:a ${bitrate}${options.normalizeAudio ? ' loudnorm' : ''}${options.tempo && options.tempo !== 1 ? ` tempo=${options.tempo}x` : ''} -> ${targetFormat}`,
    };
  }

  // Case 5a: Lossless Container Remux (-c:v copy) for instant zero-loss container rewrapping!
  const REMUX_TARGETS = new Set(['mp4', 'mkv', 'mov', 'm4v', 'mpegts', 'flv']);
  const hasVideoFilters =
    Boolean(resolutionHeight(options.resolution)) || Boolean(options.fps && options.fps > 0);
  if (options.remuxCopy && REMUX_TARGETS.has(targetFormat) && !hasVideoFilters) {
    onProgress?.(35, `正在执行无损直转 Remux (-c:v copy -> ${targetFormat.toUpperCase()})`);
    const remuxArgs: string[] = ['-y', ...inputTrimArgs, '-i', inputPath, '-c:v', 'copy'];
    if (options.muteAudio) {
      remuxArgs.push('-an');
    } else {
      remuxArgs.push('-c:a', 'copy');
    }
    if (targetFormat === 'mp4' || targetFormat === 'mov' || targetFormat === 'm4v') {
      remuxArgs.push('-movflags', '+faststart');
    } else if (targetFormat === 'mpegts') {
      remuxArgs.push('-f', 'mpegts');
    }
    remuxArgs.push(outputPath);

    try {
      await runFfmpeg(remuxArgs, duration, onProgress, signal);
      onProgress?.(100, `无损换封装完成 (${targetFormat.toUpperCase()})`);
      const outMeta = await probeMediaMetadata(outputPath);
      return {
        outputPath,
        engineUsed: `FFmpeg Remux (Stream Copy)`,
        metadata: outMeta,
        commandSummary: `ffmpeg -c:v copy ${options.muteAudio ? '-an' : '-c:a copy'} -> ${targetFormat}`,
      };
    } catch (remuxErr) {
      if (remuxErr instanceof ConversionCancelledError) throw remuxErr;
      // Retry video stream copy while transcoding incompatible audio track to AAC before falling back to full transcode
      if (!options.muteAudio) {
        try {
          const hybridArgs: string[] = [
            '-y',
            ...inputTrimArgs,
            '-i',
            inputPath,
            '-c:v',
            'copy',
            '-c:a',
            'aac',
            '-b:a',
            '160k',
            ...(targetFormat === 'mp4' || targetFormat === 'mov' || targetFormat === 'm4v'
              ? ['-movflags', '+faststart']
              : []),
            ...(targetFormat === 'mpegts' ? ['-f', 'mpegts'] : []),
            outputPath,
          ];
          await runFfmpeg(hybridArgs, duration, onProgress, signal);
          onProgress?.(100, `视频无损直拷完成 (${targetFormat.toUpperCase()})`);
          const outMeta = await probeMediaMetadata(outputPath);
          return {
            outputPath,
            engineUsed: `FFmpeg Remux (Video Copy + AAC)`,
            metadata: outMeta,
            commandSummary: `ffmpeg -c:v copy -c:a aac -> ${targetFormat}`,
          };
        } catch (hybridErr) {
          if (hybridErr instanceof ConversionCancelledError) throw hybridErr;
        }
      }
      // Graceful fallback to full re-encode when source codec is unsupported in target container
      onProgress?.(20, '源编码与目标容器不兼容，已自动切换重编码模式');
    }
  }

  // Case 5b: Video -> Video transcoding (with optional GPU Hardware Acceleration + automatic CPU fallback)
  const vFilters: string[] = [];
  const targetH = resolutionHeight(options.resolution);
  if (targetH) {
    vFilters.push(`scale=-2:'min(${targetH},ih)'`);
  } else {
    vFilters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  if (options.fps && options.fps > 0) {
    vFilters.push(`fps=${options.fps}`);
  }

  const crf = Math.min(35, Math.max(16, options.crf ?? 23));
  const hwAvailable =
    options.hardwareAccel && options.hardwareAccel !== 'cpu'
      ? await detectHardwareEncoders()
      : [];

  const buildVideoArgs = (useHw: boolean): { args: string[]; engineTag: string } => {
    const args: string[] = ['-y', ...inputTrimArgs, '-i', inputPath];
    if (vFilters.length > 0) args.push('-vf', vFilters.join(','));

    if (targetFormat === 'webm') {
      if (options.videoCodec === 'av1') {
        const hw = useHw ? selectHardwareEncoder(options.hardwareAccel, 'av1', hwAvailable) : null;
        if (hw) {
          args.push(...buildHwEncoderArgs(hw, crf));
          args.push(...(options.muteAudio ? ['-an'] : ['-c:a', 'libopus', '-b:a', '128k']), outputPath);
          return { args, engineTag: `FFmpeg (${hw.label} AV1)` };
        }
        args.push('-c:v', 'libaom-av1', '-crf', String(crf + 6), '-b:v', '0', '-cpu-used', '6', '-pix_fmt', 'yuv420p');
      } else {
        args.push('-c:v', 'libvpx-vp9', '-crf', String(crf + 4), '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '4');
      }
      if (options.muteAudio) args.push('-an');
      else args.push('-c:a', 'libopus', '-b:a', '128k');
      args.push(outputPath);
      return { args, engineTag: `FFmpeg (${targetFormat.toUpperCase()})` };
    }

    if (targetFormat === 'avi') {
      args.push('-c:v', 'mpeg4', '-q:v', '5');
      if (options.muteAudio) args.push('-an');
      else args.push('-c:a', 'libmp3lame', '-b:a', '192k');
      args.push(outputPath);
      return { args, engineTag: 'FFmpeg (AVI)' };
    }

    if (targetFormat === 'flv') {
      const hw = useHw ? selectHardwareEncoder(options.hardwareAccel, 'h264', hwAvailable) : null;
      if (hw) args.push(...buildHwEncoderArgs(hw, crf));
      else args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf), '-pix_fmt', 'yuv420p');
      if (options.muteAudio) args.push('-an');
      else args.push('-c:a', 'aac', '-ar', '44100', '-b:a', '128k');
      args.push(outputPath);
      return { args, engineTag: hw ? `FFmpeg (${hw.label})` : 'FFmpeg (FLV)' };
    }

    if (targetFormat === 'wmv') {
      args.push('-c:v', 'wmv2', '-q:v', '5');
      if (options.muteAudio) args.push('-an');
      else args.push('-c:a', 'wmav2', '-b:a', '128k');
      args.push(outputPath);
      return { args, engineTag: 'FFmpeg (WMV)' };
    }

    if (targetFormat === 'ogv') {
      args.push('-c:v', 'libtheora', '-q:v', '6');
      if (options.muteAudio) args.push('-an');
      else args.push('-c:a', 'libvorbis', '-q:a', '4');
      args.push(outputPath);
      return { args, engineTag: 'FFmpeg (OGV)' };
    }

    if (targetFormat === 'mpegts') {
      const hw = useHw ? selectHardwareEncoder(options.hardwareAccel, 'h264', hwAvailable) : null;
      if (hw) args.push(...buildHwEncoderArgs(hw, crf));
      else args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf), '-pix_fmt', 'yuv420p');
      args.push('-f', 'mpegts');
      if (options.muteAudio) args.push('-an');
      else args.push('-c:a', 'aac', '-b:a', '160k');
      args.push(outputPath);
      return { args, engineTag: hw ? `FFmpeg (${hw.label})` : 'FFmpeg (MPEGTS)' };
    }

    if (targetFormat === '3gp') {
      args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf + 2), '-pix_fmt', 'yuv420p');
      if (options.muteAudio) args.push('-an');
      else args.push('-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '96k');
      args.push(outputPath);
      return { args, engineTag: 'FFmpeg (3GP)' };
    }

    // mp4, mkv, mov, m4v
    let engineTag = `FFmpeg (${targetFormat.toUpperCase()})`;
    if (options.videoCodec === 'vp9') {
      args.push('-c:v', 'libvpx-vp9', '-crf', String(crf + 4), '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '4');
    } else if (options.videoCodec === 'av1') {
      const hw = useHw ? selectHardwareEncoder(options.hardwareAccel, 'av1', hwAvailable) : null;
      if (hw) {
        args.push(...buildHwEncoderArgs(hw, crf));
        engineTag = `FFmpeg (${hw.label} AV1)`;
      } else {
        args.push('-c:v', 'libaom-av1', '-crf', String(crf + 6), '-b:v', '0', '-cpu-used', '6', '-pix_fmt', 'yuv420p');
        engineTag = `FFmpeg (AV1)`;
      }
    } else {
      const desired: 'h264' | 'h265' = options.videoCodec === 'h265' ? 'h265' : 'h264';
      const hw = useHw ? selectHardwareEncoder(options.hardwareAccel, desired, hwAvailable) : null;
      if (hw) {
        args.push(...buildHwEncoderArgs(hw, crf));
        engineTag = `FFmpeg (${hw.label} ${desired.toUpperCase()})`;
      } else {
        const swCodec = desired === 'h265' ? 'libx265' : 'libx264';
        args.push('-c:v', swCodec, '-preset', 'fast', '-crf', String(crf), '-pix_fmt', 'yuv420p');
      }
    }

    if (targetFormat === 'mp4' || targetFormat === 'mov' || targetFormat === 'm4v') {
      args.push('-movflags', '+faststart');
    }
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'aac', '-b:a', '160k');
    args.push(outputPath);
    return { args, engineTag };
  };

  const wantHw = Boolean(options.hardwareAccel && options.hardwareAccel !== 'cpu' && hwAvailable.length > 0);
  let plan = buildVideoArgs(wantHw);
  try {
    await runFfmpeg(plan.args, duration, onProgress, signal);
  } catch (err) {
    if (err instanceof ConversionCancelledError) throw err;
    if (wantHw) {
      onProgress?.(20, 'GPU 硬件编码不可用，正在无缝回退 CPU 软编码...');
      plan = buildVideoArgs(false);
      await runFfmpeg(plan.args, duration, onProgress, signal);
    } else {
      throw err;
    }
  }

  onProgress?.(100, `${targetFormat.toUpperCase()} 视频封装完成`);
  const outMeta = await probeMediaMetadata(outputPath);

  return {
    outputPath,
    engineUsed: plan.engineTag,
    metadata: outMeta,
    commandSummary: `ffmpeg crf=${crf}${targetH ? ` ${targetH}p` : ''}${options.videoCodec && options.videoCodec !== 'auto' ? ` codec=${options.videoCodec}` : ''}${wantHw ? ` hw=${options.hardwareAccel}` : ''}${options.muteAudio ? ' muted' : ''}`,
  };
}
