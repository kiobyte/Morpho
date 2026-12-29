import path from 'node:path';
import { nanoid } from 'nanoid';
import sharp from 'sharp';

/** Part of a tile, counted from its end, in which a gap between two lines of text is looked for. */
const SEARCH_SHARE = 0.25;
/** A picture somewhat too wide is still legible at half its size, and its lines stay in one piece. */
const MIN_SCALE = 0.5;

/**
 * Splits a length into parts of at most `max`, each ending where `busyness` is lowest, so that no line of text is cut
 * in two. `busyness(from, to)` returns one number per pixel row (or column) of that range.
 */
async function splitAtGaps(
  length: number,
  max: number,
  busyness: (from: number, to: number) => Promise<number[]>
): Promise<Array<[start: number, end: number]>> {
  const parts: Array<[number, number]> = [];
  let start = 0;
  while (length - start > max) {
    const from = start + Math.floor(max * (1 - SEARCH_SHARE));
    const rows = await busyness(from, start + max);
    let best = rows.length - 1;
    let lowest = Infinity;
    for (let i = rows.length - 1; i >= 0; i--) {
      // The neighbours count too: the middle of a gap is safer than its edge
      const value = Math.max(...rows.slice(Math.max(0, i - 3), i + 4));
      if (value < lowest) {
        lowest = value;
        best = i;
      }
    }
    const end = from + best + 1;
    parts.push([start, end]);
    start = end;
  }
  parts.push([start, length]);
  return parts;
}

/**
 * Turns one page into PNG files an OCR engine reads well: upright, transparency on white, small pictures enlarged, and
 * nothing longer than `maxDimension`. The files are in reading order and belong to the caller.
 */
export async function prepareOcrTiles(
  inputPath: string,
  page: number,
  maxDimension: number,
  tempDir: string,
  created: string[]
): Promise<{ whole: string; tiles: string[] }> {
  const newFile = () => {
    const file = path.join(tempDir, `ocr-prep-${Date.now()}-${nanoid(6)}.png`);
    created.push(file);
    return file;
  };

  const { autoOrient } = await sharp(inputPath, { page }).metadata();
  let targetWidth = autoOrient.width;
  if (targetWidth < 700) targetWidth *= 2;
  else if (targetWidth > maxDimension) targetWidth = Math.max(maxDimension, Math.ceil(targetWidth * MIN_SCALE));

  const whole = newFile();
  let pipe = sharp(inputPath, { page }).autoOrient().flatten({ background: '#ffffff' });
  if (targetWidth !== autoOrient.width) pipe = pipe.resize({ width: targetWidth, kernel: 'lanczos3' });
  const { width, height } = await pipe.png({ compressionLevel: 2 }).toFile(whole);
  if (width <= maxDimension && height <= maxDimension) return { whole, tiles: [whole] };

  /** How much brightness changes along each row, or along each column. */
  const busyness = (vertical: boolean, across: [number, number]) => async (from: number, to: number) => {
    const region = vertical
      ? { left: from, top: across[0], width: to - from, height: across[1] - across[0] }
      : { left: across[0], top: from, width: across[1] - across[0], height: to - from };
    const pixels = await sharp(whole).extract(region).greyscale().raw().toBuffer();
    const totals = new Array<number>(to - from).fill(0);
    for (let y = 0; y < region.height; y++) {
      for (let x = 0; x < region.width; x++) {
        const at = y * region.width + x;
        if (vertical) {
          if (y > 0) totals[x] += Math.abs(pixels[at] - pixels[at - region.width]);
        } else if (x > 0) totals[y] += Math.abs(pixels[at] - pixels[at - 1]);
      }
    }
    return totals;
  };

  const tiles: string[] = [];
  for (const [left, right] of await splitAtGaps(width, maxDimension, busyness(true, [0, height]))) {
    for (const [top, bottom] of await splitAtGaps(height, maxDimension, busyness(false, [left, right]))) {
      const tile = newFile();
      await sharp(whole)
        .extract({ left, top, width: right - left, height: bottom - top })
        .png({ compressionLevel: 2 })
        .toFile(tile);
      tiles.push(tile);
    }
  }
  return { whole, tiles };
}
