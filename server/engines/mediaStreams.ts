import { readProbe, type ProbeResult } from './probe.js';

export interface MediaStream {
  index: number;
  type: string;
  codec: string;
  isCover: boolean;
  isDefault: boolean;
  label: string;
  /** In seconds, where the container says it for each track */
  duration?: number;
  /** Filmed upright: only a note in the file tells players to turn the picture. */
  isTurned?: boolean;
  /** How an HDR video stores its brightness; undefined for every other one. */
  hdr?: 'smpte2084' | 'arib-std-b67';
  isTransparent?: boolean;
  /** Of uncompressed and lossless audio; undefined for lossy codecs, which have no such thing. */
  bitDepth?: 16 | 24 | 32;
  isFloat?: boolean;
}

const rateOf = (text: unknown): number => {
  const [n, d] = String(text ?? '').split('/').map(Number);
  return n > 0 && d > 0 ? n / d : 0;
};

const USUAL_RATES = ['24000/1001', '24', '25', '30000/1001', '30', '50', '60000/1001', '60', '120', '240'];

/**
 * Pictures a second, the way FFprobe writes it, for a copy in which they all take equally long and none is lost. Phones and
 * screen recorders only store a picture when something has changed, so their average says little.
 */
export function steadyRate(stream: Record<string, unknown> | undefined, container?: Record<string, unknown>): string {
  const [finest, average] = [stream?.r_frame_rate, stream?.avg_frame_rate];
  const [fine, usual] = [rateOf(finest), rateOf(average)];
  if (!(fine > 0)) return usual > 0 && usual <= 240 ? String(average) : '30';
  // Of interlaced films, the finest rate counts half pictures
  if (stream?.field_order !== 'progressive' && Math.abs(fine - usual * 2) < fine * 0.01) return String(average);
  const isGif = stream?.codec_name === 'gif';
  // An MKV may give its average for both. Real rates are 25, 12.5 or 30000/1001, and no 32.49
  const isReal = !/matroska/.test(String(container?.format_name)) || fine < 5 || [2, 2.002].some((by) => Math.abs(fine * by - Math.round(fine * by)) < 0.01);
  if (isReal && fine >= usual * 0.99 && (fine <= 60 || (fine <= 240 && fine <= usual * 2.02))) return String(finest);
  // The pictures of a GIF take a multiple of 1/100 second, and at least two of them
  const enough = isGif ? 50 : fine < usual ? 30 : 60;
  // It was slow only at the start, or the rate is just the unit in which the file counts time
  const same = fine > usual && USUAL_RATES.find((rate) => Math.abs(rateOf(rate) - usual) < usual * 0.0005);
  return same || String([enough, 60, 120, 240].find((rate) => rate >= usual * 0.99) ?? enough);
}

/** The one that players show. */
export const mainVideo = (streams: MediaStream[]): MediaStream | undefined => {
  const videos = streams.filter((s) => s.type === 'video' && !s.isCover);
  return videos.find((s) => s.isDefault) ?? videos[0];
};

/** The music of SACDs: single bits, millions of them a second. */
/** FFmpeg 9 cuts FLAC into blocks as long as the first bit of sound it gets, which can be tiny, and the file grows to twice its size. */
export const flacEncoder = (bitDepth: number): string[] => ['-c:a', 'flac', '-sample_fmt', bitDepth > 16 ? 's32' : 's16', '-frame_size', '4608'];

export const isDsd = (codec: string): boolean => codec.startsWith('dsd_');
/** What it becomes: more than anybody hears, and a rate that players know. */
export const DSD_SAMPLE_RATE = 88_200;

function audioDepth(stream: Record<string, unknown>): Pick<MediaStream, 'bitDepth' | 'isFloat'> {
  const codec = String(stream.codec_name ?? '');
  if (/^pcm_f/.test(codec)) return { bitDepth: 32, isFloat: true };
  if (isDsd(codec)) return { bitDepth: 24 };
  const lossless = /^(pcm_|flac$|alac$|ape$|wavpack$|tta$|truehd$|mlp$)/.test(codec);
  if (!lossless) return {};
  const bits = Number(stream.bits_per_raw_sample) || Number(codec.match(/^pcm_[su](\d+)/)?.[1]) || 16;
  return { bitDepth: bits > 24 ? 32 : bits > 16 ? 24 : 16 };
}

export async function probeStreams(filePath: string): Promise<MediaStream[]> {
  return streamsOf(await readProbe(filePath, 'streams'));
}

export function streamsOf({ streams }: ProbeResult): MediaStream[] {
  return streams.map((s) => {
    const codec = String(s.codec_name ?? 'unknown');
    const language = s.tags?.language && s.tags.language !== 'und' ? s.tags.language : '';
    const codecLabel = codec === 'subrip' ? 'SRT' : codec.toUpperCase();
    const name = [s.tags?.title, language].filter(Boolean).join(' ');
    return {
      index: Number(s.index),
      type: String(s.codec_type ?? ''),
      codec,
      isCover: Boolean(s.disposition?.attached_pic),
      isDefault: Boolean(s.disposition?.default),
      label: name ? `${name} (${codecLabel})` : codecLabel,
      ...(Number(s.duration) > 0 ? { duration: Number(s.duration) } : {}),
      ...((s.side_data_list ?? []).some((d: Record<string, unknown>) => Number(d.rotation ?? 0) % 360 !== 0) ? { isTurned: true } : {}),
      ...(['smpte2084', 'arib-std-b67'].includes(s.color_transfer) ? { hdr: s.color_transfer } : {}),
      ...(/^(yuva|gbrap|rgba|bgra|argb|abgr|pal8|ya)/.test(s.pix_fmt ?? '') ? { isTransparent: true } : {}),
      ...(s.codec_type === 'audio' ? audioDepth(s) : {}),
    };
  });
}

const TEXT_SUBTITLES = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);
const MP4_FAMILY = new Set(['mp4', 'mov', 'm4v']);

/** Codecs a container takes as they are, and that its usual players understand. MKV takes everything. */
const COPYABLE: Record<string, { video: string[]; audio: string[] }> = {
  mp4: {
    video: ['h264', 'hevc', 'av1', 'vp9', 'mpeg4', 'mpeg2video', 'mpeg1video'],
    audio: ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'flac', 'alac', 'mp2', 'dts'],
  },
  mov: {
    video: ['h264', 'hevc', 'mpeg4', 'mpeg2video', 'mjpeg', 'prores', 'dnxhd', 'dvvideo', 'qtrle', 'cinepak'],
    audio: ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'pcm_s16le', 'pcm_s16be', 'pcm_s24le', 'pcm_s24be', 'pcm_s32le', 'pcm_f32le'],
  },
  m4v: { video: ['h264', 'hevc', 'mpeg4'], audio: ['aac', 'ac3', 'alac'] },
  mpegts: { video: ['h264', 'hevc', 'mpeg2video', 'mpeg1video', 'mpeg4'], audio: ['aac', 'mp3', 'mp2', 'ac3', 'eac3', 'dts'] },
  flv: { video: ['h264', 'flv1'], audio: ['aac', 'mp3'] },
};

const MULTI_AUDIO = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'mpegts']);

export function canCopyVideo(streams: MediaStream[], target: string): boolean {
  const video = mainVideo(streams);
  if (video?.isTurned && (target === 'mpegts' || target === 'flv')) return false; // these have no place for that note
  return Boolean(video && (target === 'mkv' || COPYABLE[target]?.video.includes(video.codec)));
}

/** Apple players only open HEVC that is labelled hvc1; the M4V muxer of FFmpeg knows no HEVC at all. */
export function hevcContainerArgs(target: string): string[] {
  if (!MP4_FAMILY.has(target)) return [];
  return ['-tag:v:0', 'hvc1', ...(target === 'm4v' ? ['-f', 'mp4'] : [])];
}

function subtitleCodec(codec: string, target: string): string | null {
  const isText = TEXT_SUBTITLES.has(codec);
  if (target === 'mkv') return codec === 'mov_text' || codec === 'text' ? 'srt' : codec === 'eia_608' ? null : 'copy';
  if (MP4_FAMILY.has(target)) return isText ? (codec === 'mov_text' ? 'copy' : 'mov_text') : null;
  if (target === 'webm') return isText ? (codec === 'webvtt' ? 'copy' : 'webvtt') : null;
  if (target === 'mpegts') return codec === 'dvb_subtitle' || codec === 'hdmv_pgs_subtitle' ? 'copy' : null;
  return null;
}

/**
 * What a file that must not get large can do without: further sound tracks, subtitles that are stored as pictures, and
 * the fonts for others.
 */
export function onlyWhatMatters(streams: MediaStream[]): { streams: MediaStream[]; warnings: string[] } {
  const sound = streams.filter((s) => s.type === 'audio');
  const main = sound.find((s) => s.isDefault) ?? sound[0];
  const kept = streams.filter((s) => (s.type === 'audio' ? s === main : s.type === 'subtitle' ? TEXT_SUBTITLES.has(s.codec) : s.type !== 'attachment'));
  const left = streams.filter((s) => !kept.includes(s) && s.type !== 'attachment').map((s) => s.label);
  return { streams: kept, warnings: left.length > 0 ? [`为了压到指定的大小，这些音轨或字幕没有保留：${left.join('、')}`] : [] };
}

export interface StreamPlan {
  /** -map arguments plus the codec of every audio and subtitle track; the video codec is the caller's business. */
  args: string[];
  warnings: string[];
}

/**
 * Decides which tracks of the source go into the target. Without this FFmpeg silently keeps one audio track and,
 * depending on the container, no subtitles.
 */
export function planStreams(
  streams: MediaStream[],
  target: string,
  options: { mute?: boolean; copy: boolean; editsSound?: boolean; audioArgs: (track: number) => string[] }
): StreamPlan {
  const args: string[] = [];
  const warnings: string[] = [];
  const videos = streams.filter((s) => s.type === 'video' && !s.isCover);
  if (videos.length === 0) return { args, warnings };

  const main = mainVideo(streams)!;
  // Whatever else a transport stream gets, nobody can read. The main one comes first, and has the labels that Apple needs
  const others = options.copy && target !== 'flv' ? videos.filter((s) => s !== main && (target !== 'mpegts' || COPYABLE.mpegts.video.includes(s.codec))) : [];
  const keptVideos = [main, ...others];
  for (const v of keptVideos) args.push('-map', `0:${v.index}`);
  if (keptVideos.length < videos.length) warnings.push(`源文件有 ${videos.length} 条视频轨，只保留了 ${keptVideos.length} 条`);

  if (!options.mute) {
    const tracks = streams.filter((s) => s.type === 'audio');
    const kept = MULTI_AUDIO.has(target) ? tracks : tracks.length > 0 ? [tracks.find((s) => s.isDefault) ?? tracks[0]] : [];
    const converted: string[] = [];
    kept.forEach((track, i) => {
      args.push('-map', `0:${track.index}`);
      const copyable = options.copy && (target === 'mkv' || COPYABLE[target]?.audio.includes(track.codec));
      if (copyable && !options.editsSound) args.push(`-c:a:${i}`, 'copy');
      else {
        args.push(...options.audioArgs(i));
        if (options.copy && !copyable) converted.push(track.label);
      }
    });
    if (converted.length > 0) warnings.push(`${target.toUpperCase()} 不能直接存放这些音轨，已转为 AAC：${converted.join('、')}`);
    if (kept.length < tracks.length) {
      warnings.push(`${target.toUpperCase()} 只能放 1 条音轨，未保留：${tracks.filter((t) => !kept.includes(t)).map((t) => t.label).join('、')}`);
    }
  }

  const droppedSubtitles: string[] = [];
  let subtitleCount = 0;
  for (const s of streams.filter((stream) => stream.type === 'subtitle')) {
    const codec = subtitleCodec(s.codec, target);
    if (codec) args.push('-map', `0:${s.index}`, `-c:s:${subtitleCount++}`, codec);
    else droppedSubtitles.push(s.label);
  }
  if (droppedSubtitles.length > 0) {
    warnings.push(`${target.toUpperCase()} 无法存放这些字幕，未保留：${droppedSubtitles.join('、')}；要全部保留请选 MKV`);
  }
  // Fonts that styled subtitles need
  if (target === 'mkv' && streams.some((s) => s.type === 'attachment')) args.push('-map', '0:t', '-c:t', 'copy');
  return { args, warnings };
}
