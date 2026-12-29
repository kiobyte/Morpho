import fs from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { DAMAGED_FILE } from './plainFailure.js';

/**
 * Photoshop files (.psd, .psb) hold, behind all of their layers, one picture of what they look like together. That one is
 * written into a plain TIFF, which sharp reads with its colour profile, its resolution and all of its depth.
 */

/** The most that sharp opens. */
const MOST_PIXELS = 268_402_689;
const STRIP_BYTES = 1024 * 1024;

const MODES = { bitmap: 0, gray: 1, indexed: 2, rgb: 3, cmyk: 4, duotone: 8, lab: 9 } as const;
/** Colour channels and the TIFF name for the kind of colour. */
const KINDS: Record<number, { colours: number; photometric: number }> = {
  [MODES.bitmap]: { colours: 1, photometric: 0 },
  [MODES.gray]: { colours: 1, photometric: 1 },
  [MODES.indexed]: { colours: 1, photometric: 3 },
  [MODES.rgb]: { colours: 3, photometric: 2 },
  [MODES.cmyk]: { colours: 4, photometric: 5 },
  [MODES.duotone]: { colours: 1, photometric: 1 }, // the grey picture without its inks
  [MODES.lab]: { colours: 3, photometric: 8 },
};

const RESOLUTION = 1005;
const ICC_PROFILE = 1039;
const VERSION_INFO = 1057;

interface PhotoshopFile {
  isLarge: boolean;
  width: number;
  height: number;
  channels: number;
  depth: number;
  mode: number;
  palette: Buffer;
  resources: Map<number, Buffer>;
  /** The first channel after the colours says how transparent the whole picture is. */
  isTransparent: boolean;
  compression: number;
  pixelsAt: number;
}

async function readAt(file: fs.FileHandle, position: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
  if (bytesRead < length) throw new Error(DAMAGED_FILE);
  return buffer;
}

function readResources(section: Buffer): Map<number, Buffer> {
  const resources = new Map<number, Buffer>();
  for (let at = 0; at + 12 <= section.length && section.toString('latin1', at, at + 4) === '8BIM'; ) {
    const id = section.readUInt16BE(at + 4);
    const nameLength = 1 + section[at + 6];
    const sizeAt = at + 6 + nameLength + (nameLength % 2);
    if (sizeAt + 4 > section.length) break;
    const size = section.readUInt32BE(sizeAt);
    resources.set(id, section.subarray(sizeAt + 4, sizeAt + 4 + size));
    at = sizeAt + 4 + size + (size % 2);
  }
  return resources;
}

/** Blocks behind the layers whose length takes eight bytes in large files. */
const LONG_BLOCKS = new Set(['LMsk', 'Lr16', 'Lr32', 'Layr', 'Mt16', 'Mt32', 'Mtrn', 'Alph', 'FMsk', 'lnk2', 'FEid', 'FXid', 'PxSD']);

/** A negative number of layers means that the picture has transparent parts; deep pictures have a note of their own for it. */
async function hasTransparency(file: fs.FileHandle, start: number, length: number, isLarge: boolean): Promise<boolean> {
  const wide = isLarge ? 8 : 4;
  const lengthIn = (bytes: Buffer, at: number, size: number) => (size === 8 ? Number(bytes.readBigUInt64BE(at)) : bytes.readUInt32BE(at));
  const end = start + length;
  if (length < wide + 2) return false;
  const layers = await readAt(file, start, wide + 2);
  const layersLength = lengthIn(layers, 0, wide);
  if (layersLength > 0) return layers.readInt16BE(wide) < 0;
  let at = start + wide;
  if (at + 4 > end) return false;
  at += 4 + (await readAt(file, at, 4)).readUInt32BE(0); // the mask over all layers
  while (at + 16 <= end) {
    const head = await readAt(file, at, 16);
    if (!['8BIM', '8B64'].includes(head.toString('latin1', 0, 4))) return false;
    const key = head.toString('latin1', 4, 8);
    if (['Mtrn', 'Mt16', 'Mt32'].includes(key)) return true;
    const size = isLarge && LONG_BLOCKS.has(key) ? 8 : 4;
    at += 8 + size + Math.ceil(lengthIn(head, 8, size) / 4) * 4;
  }
  return false;
}

async function readStructure(file: fs.FileHandle): Promise<PhotoshopFile> {
  const head = await readAt(file, 0, 30);
  if (head.toString('latin1', 0, 4) !== '8BPS') throw new Error(DAMAGED_FILE);
  const isLarge = head.readUInt16BE(4) === 2;
  const paletteLength = head.readUInt32BE(26);
  let at = 30;
  const palette = await readAt(file, at, Math.min(paletteLength, 768));
  at += paletteLength;
  const resourcesLength = (await readAt(file, at, 4)).readUInt32BE(0);
  if (resourcesLength > (await file.stat()).size) throw new Error(DAMAGED_FILE);
  const resources = readResources(await readAt(file, at + 4, resourcesLength));
  at += 4 + resourcesLength;
  const layersLength = isLarge ? Number((await readAt(file, at, 8)).readBigUInt64BE(0)) : (await readAt(file, at, 4)).readUInt32BE(0);
  at += isLarge ? 8 : 4;
  const channels = head.readUInt16BE(12);
  const mode = head.readUInt16BE(24);
  const isTransparent = channels > (KINDS[mode]?.colours ?? channels) && (await hasTransparency(file, at, layersLength, isLarge));
  at += layersLength;
  return {
    isLarge,
    channels,
    mode,
    palette,
    resources,
    isTransparent,
    height: head.readUInt32BE(14),
    width: head.readUInt32BE(18),
    depth: head.readUInt16BE(22),
    compression: (await readAt(file, at, 2)).readUInt16BE(0),
    pixelsAt: at + 2,
  };
}

function unpackBits(packed: Buffer, row: Buffer): void {
  let to = 0;
  for (let at = 0; at < packed.length && to < row.length; ) {
    const n = packed.readInt8(at++);
    if (n >= 0) {
      to += packed.copy(row, to, at, at + Math.min(n + 1, row.length - to));
      at += n + 1;
    } else if (n !== -128) {
      row.fill(packed[at++] ?? 0, to, Math.min(row.length, to + 1 - n));
      to += 1 - n;
    }
  }
}

/** Undoes "every number is only the difference to the one before". */
function addUp(row: Buffer, depth: number, width: number): void {
  if (depth === 16) {
    for (let at = 2; at < row.length; at += 2) row.writeUInt16BE((row.readUInt16BE(at) + row.readUInt16BE(at - 2)) & 0xffff, at);
    return;
  }
  for (let at = 1; at < row.length; at++) row[at] = (row[at] + row[at - 1]) & 0xff;
  if (depth !== 32) return;
  const apart = Buffer.from(row); // the first bytes of all numbers, then all of the second ones, …
  for (let x = 0; x < width; x++) for (let byte = 0; byte < 4; byte++) row[x * 4 + byte] = apart[byte * width + x];
}

/** Gives out any row of any channel. The channels lie one after the other. */
async function openRows(file: fs.FileHandle, psd: PhotoshopFile, rowBytes: number): Promise<(channel: number, y: number, row: Buffer) => Promise<void>> {
  const { height, channels, compression, pixelsAt, isLarge } = psd;
  if (compression === 0) {
    const data = createWindow(file);
    return async (channel, y, row) => void (await data(channel, pixelsAt + (channel * height + y) * rowBytes, rowBytes)).copy(row);
  }
  if (compression === 1) {
    const wide = isLarge ? 4 : 2;
    const lengths = await readAt(file, pixelsAt, height * channels * wide);
    const starts = new Float64Array(height * channels + 1);
    starts[0] = pixelsAt + lengths.length;
    for (let i = 0; i < height * channels; i++) starts[i + 1] = starts[i] + (wide === 4 ? lengths.readUInt32BE(i * 4) : lengths.readUInt16BE(i * 2));
    const data = createWindow(file);
    return async (channel, y, row) => {
      const i = channel * height + y;
      unpackBits(await data(channel, starts[i], starts[i + 1] - starts[i]), row);
    };
  }
  if (compression !== 2 && compression !== 3) throw new Error(DAMAGED_FILE);
  const { size } = await file.stat();
  const all = inflateSync(await readAt(file, pixelsAt, size - pixelsAt), { maxOutputLength: rowBytes * height * channels });
  if (all.length < rowBytes * height * channels) throw new Error(DAMAGED_FILE);
  return async (channel, y, row) => {
    all.copy(row, 0, (channel * height + y) * rowBytes);
    if (compression === 3) addUp(row, psd.depth, psd.width);
  };
}

/** Reads ahead, separately for every channel, because a row of the picture needs a bit of each. */
function createWindow(file: fs.FileHandle): (channel: number, position: number, length: number) => Promise<Buffer> {
  const ahead = new Map<number, { from: number; data: Buffer }>();
  return async (channel, position, length) => {
    let part = ahead.get(channel);
    if (!part || position < part.from || position + length > part.from + part.data.length) {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.max(length, STRIP_BYTES)), 0, Math.max(length, STRIP_BYTES), position);
      if (bytesRead < length) throw new Error(DAMAGED_FILE);
      part = { from: position, data: buffer.subarray(0, bytesRead) };
      ahead.set(channel, part);
    }
    return part.data.subarray(position - part.from, position - part.from + length);
  };
}

/** Photoshop blends half-transparent parts with white; what they were before is needed for any other background. */
function takeWhiteAway(colour: number, alpha: number, most: number): number {
  return alpha === 0 ? 0 : Math.min(most, Math.max(0, Math.round(((colour - (most - alpha)) * most) / alpha)));
}

type Tag = [id: number, type: 3 | 4 | 5 | 7, values: number[] | Buffer];
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;
const UNDEFINED = 7;

/** The list of facts at the end of a TIFF; `at` is where in the file it goes. */
function directory(tags: Tag[], at: number): Buffer {
  const sizeOf = { [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8, [UNDEFINED]: 1 } as const;
  const entries = Buffer.alloc(2 + tags.length * 12 + 4);
  const outside: Buffer[] = [];
  let next = at + entries.length;
  entries.writeUInt16BE(tags.length, 0);
  tags.forEach(([id, type, values], i) => {
    const data = Buffer.alloc(Math.max(4, values.length * sizeOf[type] + (values.length % 2)));
    if (Buffer.isBuffer(values)) values.copy(data);
    else if (type === SHORT) values.forEach((value, k) => data.writeUInt16BE(value, k * 2));
    else if (type === LONG) values.forEach((value, k) => data.writeUInt32BE(value, k * 4));
    else values.forEach((value, k) => (data.writeUInt32BE(Math.round(value * 10_000), k * 8), data.writeUInt32BE(10_000, k * 8 + 4)));
    const entry = 2 + i * 12;
    entries.writeUInt16BE(id, entry);
    entries.writeUInt16BE(type, entry + 2);
    entries.writeUInt32BE(values.length, entry + 4);
    if (values.length * sizeOf[type] <= 4) data.copy(entries, entry + 8);
    else {
      entries.writeUInt32BE(next, entry + 8);
      outside.push(data);
      next += data.length;
    }
  });
  return Buffer.concat([entries, ...outside]);
}

export async function photoshopSize(filePath: string): Promise<{ width: number; height: number }> {
  const file = await fs.open(filePath, 'r');
  try {
    const head = await readAt(file, 14, 8);
    return { width: head.readUInt32BE(4), height: head.readUInt32BE(0) };
  } finally {
    await file.close();
  }
}

export async function photoshopToTiff(inputPath: string, outputPath: string, limitInputPixels?: number): Promise<void> {
  const file = await fs.open(inputPath, 'r');
  try {
    const psd = await readStructure(file);
    const { width, height, depth, mode, resources, palette } = psd;
    const kind = KINDS[mode];
    if (!kind || psd.channels < kind.colours) throw new Error('这个 Photoshop 文件用的是多通道颜色，请先在 Photoshop 里改成 RGB 再转换');
    if (width === 0 || height === 0 || ![1, 8, 16, 32].includes(depth)) throw new Error(DAMAGED_FILE);
    if (limitInputPixels && width * height > limitInputPixels) throw new Error('Input image exceeds pixel limit');
    if (width * height > MOST_PIXELS) throw new Error('图片太大，超过 2.6 亿像素，没法转换');
    if (resources.get(VERSION_INFO)?.[4] === 0) {
      throw new Error('这个 Photoshop 文件保存时没有带上合并后的画面。请在 Photoshop 里另存一次，并选上“最大兼容”');
    }

    // Transparency of printing colours has no place in a TIFF that others can read
    const alpha = psd.isTransparent && (mode === MODES.gray || mode === MODES.rgb) && depth > 1 ? 1 : 0;
    const planes = kind.colours + alpha;
    // Grey with 32 bits comes out black, so it is written as a colour picture
    const isWideGrey = depth === 32 && kind.colours === 1;
    const written = isWideGrey ? [0, 0, 0, ...(alpha ? [1] : [])] : Array.from({ length: planes }, (_, plane) => plane);
    const bytes = depth / 8;
    const rowBytes = Math.ceil((width * depth) / 8);
    const rowOf = await openRows(file, psd, rowBytes);
    const rows = Array.from({ length: planes }, () => Buffer.alloc(rowBytes));

    /** One row with the channels side by side, in the way that TIFF counts them. */
    const nextRow = async (y: number, row: Buffer): Promise<void> => {
      for (let plane = 0; plane < planes; plane++) await rowOf(plane, y, rows[plane]);
      if (written.length === 1) {
        rows[0].copy(row);
        return;
      }
      for (const [place, plane] of written.entries()) {
        const from = rows[plane];
        const isAlpha = plane === kind.colours;
        for (let x = 0; x < width; x++) {
          const to = (x * written.length + place) * bytes;
          if (depth === 32) {
            const share = alpha && !isAlpha ? rows[kind.colours].readFloatBE(x * 4) : 1;
            row.writeFloatBE(share > 0 ? Math.max(0, (from.readFloatBE(x * 4) - (1 - share)) / share) : 0, to);
          } else if (depth === 16) {
            let value = from.readUInt16BE(x * 2);
            if (alpha && !isAlpha) value = takeWhiteAway(value, rows[kind.colours].readUInt16BE(x * 2), 0xffff);
            if (mode === MODES.cmyk) value = 0xffff - value; // here 0 is full ink
            if (mode === MODES.lab && plane > 0) value ^= 0x8000; // from "128 is grey" to "0 is grey"
            row.writeUInt16BE(value, to);
          } else {
            let value = from[x];
            if (alpha && !isAlpha) value = takeWhiteAway(value, rows[kind.colours][x], 0xff);
            if (mode === MODES.cmyk) value = 0xff - value;
            if (mode === MODES.lab && plane > 0) value ^= 0x80;
            row[to] = value;
          }
        }
      }
    };

    const output = await fs.open(outputPath, 'w');
    try {
      const wideRow = rowBytes * written.length;
      const rowsPerStrip = Math.min(height, Math.max(1, Math.floor(STRIP_BYTES / wideRow)));
      const offsets: number[] = [];
      const counts: number[] = [];
      let at = 8;
      for (let y = 0; y < height; y += rowsPerStrip) {
        const count = Math.min(rowsPerStrip, height - y);
        const strip = Buffer.alloc(count * wideRow);
        for (let i = 0; i < count; i++) await nextRow(y + i, strip.subarray(i * wideRow, (i + 1) * wideRow));
        await output.write(strip, 0, strip.length, at);
        offsets.push(at);
        counts.push(strip.length);
        at += strip.length;
      }
      at += at % 2;

      const resolution = resources.get(RESOLUTION);
      const density = [0, 8].map((where) => (resolution && resolution.length >= 16 && resolution.readUInt32BE(where) / 65_536) || 72);
      const profile = resources.get(ICC_PROFILE);
      const facts: Tag[] = [
        [256, LONG, [width]],
        [257, LONG, [height]],
        [258, SHORT, written.map(() => depth)],
        [259, SHORT, [1]],
        [262, SHORT, [isWideGrey ? KINDS[MODES.rgb].photometric : kind.photometric]],
        [273, LONG, offsets],
        [277, SHORT, [written.length]],
        [278, LONG, [rowsPerStrip]],
        [279, LONG, counts],
        [282, RATIONAL, [density[0]]],
        [283, RATIONAL, [density[1]]],
        [296, SHORT, [2]],
      ];
      if (mode === MODES.indexed) facts.push([320, SHORT, Array.from({ length: 768 }, (_, i) => (palette[i] ?? 0) * 257)]);
      if (alpha) facts.push([338, SHORT, [2]]);
      if (depth === 32) facts.push([339, SHORT, written.map(() => 3)]);
      else if (profile?.length) facts.push([34_675, UNDEFINED, profile]); // 32 bits always are linear light
      const last = directory(facts, at);
      await output.write(last, 0, last.length, at);
      const head = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 0]);
      head.writeUInt32BE(at, 4);
      await output.write(head, 0, 8, 0);
    } finally {
      await output.close();
    }
  } finally {
    await file.close();
  }
}
