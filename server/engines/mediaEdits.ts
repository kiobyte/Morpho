import type { ConversionOptions } from '../../shared/types.js';
import { MAX_VOLUME } from '../../shared/mediaLimits.js';
import { parseCropAspectRatio } from './cropRatio.js';

/**
 * Turns, mirrors and crops a video, in the order in which pictures are edited: a crop counts in the picture as it is shown
 * in the end. FFmpeg has already turned upright what was filmed upright.
 */
export function pictureFilters(options: ConversionOptions): string[] {
  const filters: string[] = [];
  if (options.rotate === 90) filters.push('transpose=clock');
  if (options.rotate === 180) filters.push('hflip', 'vflip');
  if (options.rotate === 270) filters.push('transpose=cclock');
  if (options.flip) filters.push('vflip');
  if (options.flop) filters.push('hflip');

  const ratio = parseCropAspectRatio(options.cropAspect, options.cropCustomRatio);
  if (ratio) {
    // Videos from discs and tapes have pixels that are not square: "sar" is how much wider than high they are shown
    const even = (side: string) => `max(2,trunc(${side}/2)*2)`;
    const width = even(`min(iw,ih*${ratio.toFixed(6)}/sar)`);
    const height = even(`min(ih,iw*sar/${ratio.toFixed(6)})`);
    const x = { left: '0', right: 'iw-ow' }[options.cropGravity as string] ?? '(iw-ow)/2';
    const y = { top: '0', bottom: 'ih-oh' }[options.cropGravity as string] ?? '(ih-oh)/2';
    filters.push(`crop=w='${width}':h='${height}':x='${x}':y='${y}'`);
  }
  return filters;
}

/** How large the picture of a video is after these edits. */
export function editedSize(width: number, height: number, options: ConversionOptions): { width: number; height: number } {
  const [w, h] = options.rotate === 90 || options.rotate === 270 ? [height, width] : [width, height];
  const ratio = parseCropAspectRatio(options.cropAspect, options.cropCustomRatio);
  return ratio ? { width: Math.min(w, h * ratio), height: Math.min(h, w / ratio) } : { width: w, height: h };
}

/** Makes the sound louder or quieter. What would become too loud is held down instead of cut off, which would crackle. */
export function volumeFilters(options: ConversionOptions): string[] {
  const percent = options.volume;
  if (percent === undefined || percent === 100 || !(percent >= 0)) return [];
  const factor = Math.min(MAX_VOLUME, percent) / 100;
  return [`volume=${factor}`, ...(factor > 1 ? ['alimiter=limit=0.97:level=disabled'] : [])];
}
