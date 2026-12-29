/** How to encode a video so that the file does not get larger than it may. */

export interface SizePlan {
  videoKbps: number;
  audioKbps: number;
  /** The short side of the picture, when it has to become smaller; null when it stays as it is. */
  shortSide: number | null;
}

export interface SizeWish {
  limitBytes: number;
  seconds: number;
  /** As they are after all edits. */
  width: number;
  height: number;
  fps: number;
  hasSound: boolean;
  /** Newer encoders need fewer bits for the same picture, the ones of old formats more. */
  efficiency: 'new' | 'usual' | 'old';
}

/** The container takes its share too: an index entry for every picture and every bit of sound. */
const FOR_THE_CONTENT = 0.97;
const AUDIO_KBPS = [160, 128, 96, 64, 48, 32];
const SHORT_SIDES = [2160, 1440, 1080, 720, 480, 360, 240];

/** The next size below; at the end one that is only for the poorest cases. */
export const smallerSide = (side: number): number | undefined => [...SHORT_SIDES, 180].find((s) => s < side);

/** Below this nothing can be made out any more, at whatever size. */
const LEAST_VIDEO_KBPS = 40;
/** Bits for every pixel of every picture, from which on a video looks decent. */
const DECENT = { new: 0.026, usual: 0.04, old: 0.08 };

/** The plan, or undefined when the limit is too small for a video of this length. */
export function planSize(wish: SizeWish): SizePlan | undefined {
  const total = (wish.limitBytes * 8 * FOR_THE_CONTENT) / 1000 / wish.seconds;
  const audioKbps = wish.hasSound ? (AUDIO_KBPS.find((rate) => rate <= total * 0.2) ?? 32) : 0;
  const videoKbps = Math.floor(total - audioKbps);
  if (videoKbps < LEAST_VIDEO_KBPS) return undefined;

  // The eye does not notice much of what every second picture above 30 loses
  const fps = Math.min(wish.fps, 30) + Math.max(0, wish.fps - 30) / 2;
  const short = Math.min(wish.width, wish.height);
  const isDecent = (side: number) => {
    const scale = side / short;
    return (videoKbps * 1000) / (wish.width * wish.height * scale * scale * fps) >= DECENT[wish.efficiency];
  };
  if (isDecent(short)) return { videoKbps, audioKbps, shortSide: null };
  const smaller = SHORT_SIDES.filter((side) => side < short);
  const shortSide = smaller.find(isDecent) ?? smaller[smaller.length - 1] ?? null;
  return { videoKbps, audioKbps, shortSide };
}

/** The smallest limit, in whole megabytes, that a video of this length can keep to. */
export function leastMegabytes(seconds: number, hasSound: boolean): number {
  const kbps = LEAST_VIDEO_KBPS + 1 + (hasSound ? 32 : 0);
  return Math.max(1, Math.ceil((kbps * 1000 * seconds) / 8 / FOR_THE_CONTENT / (1024 * 1024)));
}

/** The next try after one that became too large. The sound takes what it takes, so only the picture can give way. */
export function lowerRate(videoKbps: number, audioKbps: number, seconds: number, actualBytes: number, limitBytes: number): number {
  const sound = (audioKbps * 1000 * seconds) / 8;
  const share = Math.max(0.1, (limitBytes * 0.98 - sound) / Math.max(1, actualBytes - sound));
  return Math.max(20, Math.floor(videoKbps * Math.min(0.97, share)));
}
