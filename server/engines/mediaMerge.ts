import fs from 'node:fs/promises';
import path from 'node:path';
import { MERGE_TARGETS, type MediaMergeOptions } from '../../shared/mediaLimits.js';
import {
  ConversionCancelledError,
  cutShort,
  probeMediaMetadata,
  runFfmpeg,
  toneMapping,
  toneMappingDetection,
  type MediaConvertResult,
} from './mediaEngine.js';
import { canCopyVideo, DSD_SAMPLE_RATE, hevcContainerArgs, isDsd, probeStreams, type MediaStream } from './mediaStreams.js';
import { plainFailure } from './plainFailure.js';
import { startProgram } from './startProgram.js';
import { resolveFfprobeCommand } from './ffmpegLocator.js';

export interface MediaMergeInput {
  filePath: string;
  originalName: string;
}

interface Clip extends MediaMergeInput {
  streams: MediaStream[];
  picture?: MediaStream;
  sound?: MediaStream;
  /** Of the whole file, and of the two tracks where the file says it. */
  seconds: number;
  pictureSeconds: number;
  soundSeconds: number;
  /** As it is shown, upright and with square pixels. */
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
  channels: number;
  /** Everything a player has to know before it can show the content. Two clips with the same one can follow each other as they are. */
  signature: string;
}

/** Fields of FFprobe that must be the same for that. The hash stands for the settings of the encoder. */
const DECISIVE = [
  ...['codec_name', 'profile', 'width', 'height', 'pix_fmt', 'sample_aspect_ratio', 'r_frame_rate', 'time_base', 'color_transfer'],
  ...['sample_fmt', 'sample_rate', 'channels', 'channel_layout', 'extradata_hash'],
];

function probeRaw(filePath: string): Promise<Array<Record<string, any>>> {
  return new Promise((resolve) => {
    const args = ['-v', 'quiet', '-print_format', 'json', '-show_data_hash', 'md5', '-show_streams', filePath];
    const proc = startProgram(resolveFfprobeCommand(), args, { timeout: 20_000 });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (d: Buffer) => chunks.push(d));
    proc.on('error', () => resolve([]));
    proc.on('close', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')).streams ?? []);
      } catch {
        resolve([]);
      }
    });
  });
}

const fraction = (text: unknown): number => {
  const [n, d] = String(text ?? '').split(/[/:]/).map(Number);
  return n > 0 && d > 0 ? n / d : 0;
};

async function look(input: MediaMergeInput, isVideo: boolean): Promise<Clip> {
  const [streams, raw, meta] = await Promise.all([probeStreams(input.filePath), probeRaw(input.filePath), probeMediaMetadata(input.filePath)]);
  const picture = isVideo ? (streams.find((s) => s.type === 'video' && !s.isCover && s.isDefault) ?? streams.find((s) => s.type === 'video' && !s.isCover)) : undefined;
  const sound = streams.find((s) => s.type === 'audio' && s.isDefault) ?? streams.find((s) => s.type === 'audio');
  if (streams.length === 0) throw new Error(`“${input.originalName}”已损坏或不完整，读不出内容`);
  if (isVideo && !picture) throw new Error(`“${input.originalName}”里没有画面，不能和视频合并`);
  if (!isVideo && !sound) throw new Error(`“${input.originalName}”里没有声音，不能合并`);

  const details = (stream?: MediaStream) => raw.find((s) => Number(s.index) === stream?.index) ?? {};
  const [seen, heard] = [details(picture), details(sound)];
  const rotation = (seen.side_data_list ?? []).map((d: Record<string, unknown>) => Number(d.rotation ?? 0)).find((r: number) => r !== 0) ?? 0;
  const wide = Math.round(Number(seen.width ?? 0) * (fraction(seen.sample_aspect_ratio) || 1));
  const isTurned = Math.abs(rotation) % 180 === 90;
  const fps = fraction(seen.avg_frame_rate) || fraction(seen.r_frame_rate);
  return {
    ...input,
    streams,
    picture,
    sound,
    seconds: meta?.duration ?? 0,
    pictureSeconds: picture?.duration ?? meta?.duration ?? 0,
    soundSeconds: sound?.duration ?? meta?.duration ?? 0,
    width: isTurned ? Number(seen.height ?? 0) : wide,
    height: isTurned ? wide : Number(seen.height ?? 0),
    fps: fps > 0 && fps <= 120 ? fps : 30,
    sampleRate: isDsd(String(heard.codec_name)) ? DSD_SAMPLE_RATE : Number(heard.sample_rate) || 44100,
    channels: Number(heard.channels) || 2,
    signature: JSON.stringify([rotation, ...[seen, heard].map((s) => DECISIVE.map((key) => s[key] ?? null))]),
  };
}

/** The list that FFmpeg reads the parts from. */
async function writeList(folder: string, files: string[]): Promise<string> {
  const list = path.join(folder, 'parts.txt');
  const quoted = files.map((file) => `file 'file:${path.resolve(file).replaceAll('\\', '/').replaceAll("'", "'\\''")}'`);
  await fs.writeFile(list, `ffconcat version 1.0\n${quoted.join('\n')}\n`, 'utf-8');
  return list;
}

const even = (side: number) => Math.max(2, Math.round(side / 2) * 2);

/** How the sound is stored in the end, and until then. */
function soundEncoders(target: string, isVideo: boolean, clips: Clip[]): { part: string[]; result: string[] } {
  const isDeep = ['flac', 'wav'].includes(target) && clips.some((c) => (c.sound?.bitDepth ?? 16) > 16);
  // All parts need the same depth, or only those that have the one of the first are read
  const samples = isDeep ? 's32' : 's16';
  const result: Record<string, string[]> = {
    mp4: ['-c:a', 'aac', '-b:a', '192k'],
    mp3: ['-c:a', 'libmp3lame', '-b:a', '256k'],
    m4a: ['-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'],
    flac: ['-c:a', 'flac', '-sample_fmt', samples],
    wav: ['-c:a', isDeep ? 'pcm_s24le' : 'pcm_s16le'],
  };
  return { part: isVideo ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'flac', '-sample_fmt', samples], result: result[target] };
}

/**
 * Puts videos or sound files one after another, in the given order. Clips of the same kind, as from one camera, are only
 * strung together. All others get the size and speed of the first one, with black bars where the shape differs.
 */
export async function mergeMedia(
  inputs: MediaMergeInput[],
  options: MediaMergeOptions,
  outputPath: string,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<MediaConvertResult> {
  const { target } = options;
  const isVideo = MERGE_TARGETS.video.includes(target);
  onProgress?.(6, '正在查看要合并的文件');
  const clips: Clip[] = [];
  for (const input of inputs) {
    if (signal?.aborted) throw new ConversionCancelledError();
    clips.push(await look(input, isVideo));
  }
  const [first] = clips;
  const total = clips.reduce((sum, c) => sum + c.seconds, 0);
  const warnings: string[] = [];
  const more = clips.filter((c) => c.streams.filter((s) => s.type === 'audio').length > 1 || (isVideo && c.streams.some((s) => s.type === 'subtitle')));
  if (more.length > 0) warnings.push('合并后只有一条画面和一条声音，字幕和其他音轨没有保留');

  const work = await fs.mkdtemp(path.join(path.resolve(tempDir), 'merge-'));
  const done = async (engineUsed: string, summary: string): Promise<MediaConvertResult> => {
    onProgress?.(100, '合并完成');
    const metadata = await probeMediaMetadata(outputPath);
    return { outputPath, engineUsed, metadata, warnings: [...warnings, ...cutShort(total, metadata?.duration)], commandSummary: summary };
  };
  try {
    if (await stringTogether(clips, target, isVideo, outputPath, work, total, onProgress, signal)) {
      return await done('FFmpeg (Stream Copy)', `ffmpeg concat -c copy inputs=${clips.length}`);
    }

    // Every clip by itself, so that it does not matter how many there are, and so that a broken one can be named
    const [width, height] = [even(first.width), even(first.height)];
    const crf = options.quality === 'compact' ? 26 : 19;
    const hasSound = clips.some((c) => c.sound);
    const isUsual = first.sampleRate === 44100 || first.sampleRate === 48000 || (['flac', 'wav'].includes(target) && first.sampleRate > 48000);
    const rate = isUsual && clips.every((c) => c.sampleRate === first.sampleRate) ? first.sampleRate : 48000;
    const channels = !isVideo && clips.every((c) => c.channels === 1) ? 1 : 2;
    const encoders = soundEncoders(target, isVideo, clips);
    const parts: string[] = [];
    let behind = 0;
    for (const [i, clip] of clips.entries()) {
      const part = path.join(work, `part-${String(i).padStart(4, '0')}.${isVideo ? 'mov' : 'flac'}`);
      const from = 8 + (behind / (total || 1)) * 80;
      const share = ((clip.seconds / (total || 1)) * 80) / 100;
      const report = (pct: number) => onProgress?.(Math.round(from + pct * share), `正在处理第 ${i + 1}/${clips.length} 个`);
      report(0);
      const picture = clip.picture ? await pictureArgs(clip, first, width, height, crf) : [];
      const silence = isVideo && hasSound && !clip.sound ? ['-f', 'lavfi', '-i', `anullsrc=r=${rate}:cl=stereo`] : [];
      const format = ['-ar', String(rate), '-ac', String(channels), ...encoders.part];
      // Picture and sound of a clip rarely end together. The shorter one is filled up, or there would be a gap at the seam
      const length = Math.round(Math.max(clip.pictureSeconds, clip.sound ? clip.soundSeconds : 0) * first.fps) / first.fps;
      const quiet = isVideo && length > 0 ? ['-af', `apad=pad_dur=${(Math.max(0, length - clip.soundSeconds) + 0.2).toFixed(3)}`] : [];
      const tracks = [
        ...(clip.picture ? ['-map', `0:${clip.picture.index}`, ...picture] : []),
        ...(clip.sound ? ['-map', `0:${clip.sound.index}`, ...quiet, ...format] : silence.length > 0 ? ['-map', '1:a', '-shortest', ...format] : []),
        ...(isVideo && length > 0 ? ['-t', length.toFixed(6)] : []),
      ];
      try {
        await runFfmpeg(['-y', '-i', path.resolve(clip.filePath), ...silence, ...tracks, '-map_metadata', '-1', '-map_chapters', '-1', part], clip.seconds, report, signal);
      } catch (thrown) {
        if (thrown instanceof ConversionCancelledError) throw thrown;
        const err = plainFailure(thrown);
        if (!(err instanceof Error) || err.constructor !== Error || (err as NodeJS.ErrnoException).code) throw err;
        throw new Error(`“${clip.originalName}”没法合并：${err.message}`, { cause: thrown });
      }
      parts.push(part);
      behind += clip.seconds;
    }

    onProgress?.(89, '正在接到一起');
    const list = await writeList(work, parts);
    const filled = ['-af', 'aresample=async=1:first_pts=0'];
    const output = isVideo ? ['-c:v', 'copy', ...(hasSound ? [...filled, ...encoders.result] : []), '-movflags', '+faststart'] : encoders.result;
    await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list, ...output, path.resolve(outputPath)], total, (pct) => onProgress?.(Math.round(89 + pct / 10), '正在接到一起'), signal);
    if (isVideo && clips.some((c) => Math.abs(c.width / c.height - first.width / first.height) > 0.01)) {
      warnings.push('这些视频的形状不一样，画面按第一个的大小来放，空出的地方是黑边');
    }
    return await done(`FFmpeg (${target.toUpperCase()})`, `ffmpeg concat inputs=${clips.length}${isVideo ? ` ${width}x${height} crf=${crf}` : ''}`);
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/** How a clip gets the size, speed and colours of the first. */
async function pictureArgs(clip: Clip, first: Clip, width: number, height: number, crf: number): Promise<string[]> {
  const hdr = clip.picture?.hdr;
  const filters = [
    `scale='max(2,trunc(iw*sar/2)*2)':'max(2,trunc(ih/2)*2)'`,
    'setsar=1',
    `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    ...(hdr && (await toneMappingDetection.get()) ? [toneMapping(hdr)] : []),
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
    `fps=${first.fps.toFixed(4)}`,
    ...(clip.sound && clip.soundSeconds > clip.pictureSeconds ? [`tpad=stop_mode=clone:stop_duration=${(clip.soundSeconds - clip.pictureSeconds).toFixed(3)}`] : []),
    'format=yuv420p',
  ];
  return ['-vf', filters.join(','), '-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf), '-video_track_timescale', '90000'];
}

/** Only possible, and lossless, when a player would not notice where one clip ends and the next begins. */
async function stringTogether(
  clips: Clip[],
  target: string,
  isVideo: boolean,
  outputPath: string,
  work: string,
  total: number,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<boolean> {
  const [first] = clips;
  const kept = [first.picture, first.sound].filter((s) => s !== undefined);
  const fits = isVideo
    ? canCopyVideo(first.streams, target) && (!first.sound || ['aac', 'mp3', 'ac3'].includes(first.sound.codec))
    : (target === 'mp3' && first.sound?.codec === 'mp3') || (target === 'm4a' && first.sound?.codec === 'aac') || (target === 'wav' && first.sound?.codec === 'pcm_s16le');
  if (!fits || clips.some((c) => c.signature !== first.signature)) return false;
  const position = (clip: Clip) => JSON.stringify([clip.picture?.index, clip.sound?.index]);
  if (clips.some((c) => position(c) !== position(first))) return false;

  onProgress?.(20, '这些文件规格一样，正在直接接到一起');
  try {
    const list = await writeList(work, clips.map((c) => c.filePath));
    const args = [
      ...['-y', '-f', 'concat', '-safe', '0', '-i', list],
      ...kept.flatMap((s) => ['-map', `0:${s.index}`]),
      ...['-c', 'copy', ...(first.picture?.codec === 'hevc' ? hevcContainerArgs(target) : [])],
      ...(target === 'mp4' || target === 'm4a' ? ['-movflags', '+faststart'] : []),
      path.resolve(outputPath),
    ];
    await runFfmpeg(args, total, onProgress, signal);
  } catch (err) {
    if (err instanceof ConversionCancelledError) throw err;
    return false;
  }
  // Not every version of FFmpeg takes along that a video was filmed upright, and odd time stamps can cut it short
  const [made] = [await look({ filePath: outputPath, originalName: '' }, isVideo).catch(() => undefined)];
  return made !== undefined && made.width === first.width && made.height === first.height && Math.abs(made.seconds - total) < Math.max(1, total * 0.02);
}
