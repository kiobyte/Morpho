import type { ConversionOptions } from './types.js';

/** What the containers and encoders can really do. The settings panels and the media engine both follow this. */

type VideoCodec = NonNullable<ConversionOptions['videoCodec']>;
type AudioBitrate = NonNullable<ConversionOptions['audioBitrate']>;
type SampleRate = NonNullable<ConversionOptions['sampleRate']>;

export const REMUX_TARGETS = new Set(['mp4', 'mkv', 'mov', 'm4v', 'mpegts', 'flv']);

/** Videos of a pipeline that can be kept below a size. */
export const SIZED_VIDEOS = ['mp4', 'webm', 'mkv'];

/** In percent; 100 leaves the sound as it is. */
export const MAX_VOLUME = 400;

/** Whatever changes the picture would force a re-encode. */
export function remuxOptions(remuxCopy: boolean): ConversionOptions {
  if (!remuxCopy) return { remuxCopy };
  return { remuxCopy, resolution: 'original', fps: 0, rotate: 0, flop: false, cropAspect: 'none', targetSizeKB: undefined };
}

/** What videos and sound files can be merged into. */
export const MERGE_TARGETS = { video: ['mp4'], audio: ['mp3', 'm4a', 'flac', 'wav'] };

export interface MediaMergeOptions {
  /** One of the formats above; it also says whether pictures or only sound are merged. */
  target: string;
  quality?: 'high' | 'compact';
}

const VIDEO_CODECS: Record<string, VideoCodec[]> = {
  mp4: ['auto', 'h264', 'h265', 'vp9', 'av1'],
  mkv: ['auto', 'h264', 'h265', 'vp9', 'av1'],
  mov: ['auto', 'h264', 'h265'],
  m4v: ['auto', 'h264', 'h265'],
  webm: ['auto', 'vp9', 'av1'],
};

/** Codecs that can be chosen for a container; empty when the container leaves no choice. */
export function videoCodecsFor(target: string): VideoCodec[] {
  return VIDEO_CODECS[target] ?? [];
}

const AUDIO_BITRATES: AudioBitrate[] = ['320k', '256k', '192k', '160k', '128k', '64k'];
const LOSSLESS_AUDIO = new Set(['wav', 'flac', 'aiff']);
/** Telephone codec: 8 kHz, mono, 12.2 kbit/s, nothing to choose. */
const FIXED_AUDIO = new Set(['amr']);

export function sampleRatesFor(target: string): SampleRate[] {
  if (FIXED_AUDIO.has(target)) return [];
  if (target === 'opus') return [48000];
  if (target === 'ac3') return [48000, 44100];
  return [48000, 44100, 22050];
}

export function hasChannelChoice(target: string): boolean {
  return !FIXED_AUDIO.has(target);
}

function maxAudioKbps(target: string, sampleRate: number, channels: number): number {
  switch (target) {
    case 'mp3':
    case 'mp2':
      return sampleRate < 32000 ? 160 : 320;
    case 'aac':
    case 'm4a':
      return Math.floor((sampleRate * 6 * channels) / 1000);
    case 'ogg': {
      const perChannel =
        sampleRate >= 40000 ? 240 : sampleRate >= 32000 ? 180 : sampleRate >= 16000 ? 90 : sampleRate >= 11025 ? 48 : 40;
      return perChannel * channels;
    }
    case 'opus':
      return 256 * channels;
    default:
      return 320;
  }
}

/** Bitrates the encoder accepts, highest first; empty for lossless and fixed-rate formats. */
export function audioBitratesFor(target: string, sampleRate: number, channels: number): AudioBitrate[] {
  if (LOSSLESS_AUDIO.has(target) || FIXED_AUDIO.has(target)) return [];
  const max = maxAudioKbps(target, sampleRate, channels);
  // 160k is only worth a button where it is the ceiling
  return AUDIO_BITRATES.filter((rate) => Number.parseInt(rate, 10) <= max && (rate !== '160k' || max < 192));
}

/** The highest bitrate that is allowed and not above the wanted one. */
export function fitAudioBitrate(
  target: string,
  wanted: AudioBitrate | undefined,
  sampleRate: number,
  channels: number
): AudioBitrate | undefined {
  const allowed = audioBitratesFor(target, sampleRate, channels);
  const limit = Number.parseInt(wanted ?? '192k', 10);
  return allowed.find((rate) => Number.parseInt(rate, 10) <= limit) ?? allowed[allowed.length - 1];
}

export function fitSampleRate(target: string, wanted: SampleRate | undefined): SampleRate {
  const allowed = sampleRatesFor(target);
  const rate = wanted ?? 44100;
  return allowed.includes(rate) ? rate : (allowed.filter((r) => r >= rate).pop() ?? allowed[0] ?? rate);
}
