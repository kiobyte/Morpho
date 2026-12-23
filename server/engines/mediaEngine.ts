import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';

export interface MediaConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  commandSummary?: string;
}

let cachedFfmpegVersion: string | null | undefined;

export async function detectFfmpeg(): Promise<{ available: boolean; version?: string }> {
  if (cachedFfmpegVersion !== undefined) {
    return { available: cachedFfmpegVersion !== null, version: cachedFfmpegVersion || undefined };
  }
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', ['-version'], { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => {
      cachedFfmpegVersion = null;
      resolve({ available: false });
    });
    proc.on('close', (code) => {
      if (code === 0) {
        const firstLine = out.split(/\r?\n/)[0]?.trim() || 'FFmpeg';
        cachedFfmpegVersion = firstLine;
        resolve({ available: true, version: firstLine });
      } else {
        cachedFfmpegVersion = null;
        resolve({ available: false });
      }
    });
  });
}

export async function probeMediaMetadata(filePath: string): Promise<FileMetadata | undefined> {
  return new Promise((resolve) => {
    const proc = spawn(
      'ffprobe',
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
  onProgress?: (pct: number, msg: string) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', ...args], { windowsHide: true });
    let stderrTail = '';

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

    proc.on('error', (err) => reject(new Error(`FFmpeg 启动失败: ${err.message}`)));
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg 退出码 ${code}: ${stderrTail.slice(-400)}`));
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

export async function convertMedia(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void
): Promise<MediaConvertResult> {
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
      await runFfmpeg(['-y', '-ss', String(ts), '-i', inputPath, '-frames:v', '1', tmpPng], 1, onProgress);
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
    await runFfmpeg(args, 1, onProgress);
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
      await runFfmpeg(['-y', ...inputTrimArgs, '-i', inputPath, '-vf', `${vf},palettegen`, palettePath]);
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
        onProgress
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

    await runFfmpeg(args, duration, onProgress);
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
      // AMR-NB strictly requires 8000 Hz mono
      args.push('-ar', '8000', '-ac', '1');
    } else if (targetFormat === 'opus') {
      // libopus only supports 8000, 12000, 16000, 24000, or 48000 Hz (44100/22050 fail!)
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
    await runFfmpeg(args, duration, onProgress);
    onProgress?.(100, `${targetFormat.toUpperCase()} 音频转码完成`);
    const outMeta = await probeMediaMetadata(outputPath);
    return {
      outputPath,
      engineUsed: `FFmpeg (${targetFormat.toUpperCase()})`,
      metadata: outMeta,
      commandSummary: `ffmpeg -vn -b:a ${bitrate}${options.normalizeAudio ? ' loudnorm' : ''} -> ${targetFormat}`,
    };
  }

  // Case 5: Video -> Video transcoding
  const args: string[] = ['-y', ...inputTrimArgs, '-i', inputPath];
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
  if (vFilters.length > 0) {
    args.push('-vf', vFilters.join(','));
  }

  const crf = Math.min(35, Math.max(16, options.crf ?? 23));

  if (targetFormat === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-crf', String(crf + 4), '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '4');
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'libopus', '-b:a', '128k');
  } else if (targetFormat === 'avi') {
    args.push('-c:v', 'mpeg4', '-q:v', '5');
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'libmp3lame', '-b:a', '192k');
  } else if (targetFormat === 'flv') {
    args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf), '-pix_fmt', 'yuv420p');
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'aac', '-ar', '44100', '-b:a', '128k');
  } else if (targetFormat === 'wmv') {
    args.push('-c:v', 'wmv2', '-q:v', '5');
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'wmav2', '-b:a', '128k');
  } else if (targetFormat === 'ogv') {
    args.push('-c:v', 'libtheora', '-q:v', '6');
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'libvorbis', '-q:a', '4');
  } else if (targetFormat === 'mpegts') {
    args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-f', 'mpegts');
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'aac', '-b:a', '160k');
  } else if (targetFormat === '3gp') {
    args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf + 2), '-pix_fmt', 'yuv420p');
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '96k');
  } else {
    // mp4, mkv, mov, m4v
    if (options.videoCodec === 'vp9') {
      args.push('-c:v', 'libvpx-vp9', '-crf', String(crf + 4), '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '4');
    } else {
      const codec = options.videoCodec === 'h265' ? 'libx265' : 'libx264';
      args.push('-c:v', codec, '-preset', 'fast', '-crf', String(crf), '-pix_fmt', 'yuv420p');
    }
    if (targetFormat === 'mp4' || targetFormat === 'mov' || targetFormat === 'm4v') {
      args.push('-movflags', '+faststart');
    }
    if (options.muteAudio) args.push('-an');
    else args.push('-c:a', 'aac', '-b:a', '160k');
  }

  args.push(outputPath);
  await runFfmpeg(args, duration, onProgress);
  onProgress?.(100, `${targetFormat.toUpperCase()} 视频封装完成`);
  const outMeta = await probeMediaMetadata(outputPath);

  return {
    outputPath,
    engineUsed: `FFmpeg (${targetFormat.toUpperCase()})`,
    metadata: outMeta,
    commandSummary: `ffmpeg crf=${crf}${targetH ? ` ${targetH}p` : ''}${options.muteAudio ? ' muted' : ''}`,
  };
}
