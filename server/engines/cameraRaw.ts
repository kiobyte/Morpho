import fs from 'node:fs/promises';

/**
 * Camera originals (RAW) are measurements of the sensor. Next to them, every camera stores the photo that it made of them as a
 * JPEG, in most cases in full size: the one seen on its screen. That is the photo that people want, so it is taken out.
 */
export interface CameraPhoto {
  jpeg: Buffer;
  width: number;
  height: number;
  /** Pixels of the original, when it says so. */
  originalPixels?: number;
}

type ByteOrder = 'II' | 'MM';

interface Entry {
  type: number;
  count: number;
  data: Buffer;
}

type Directory = Map<number, Entry>;

/** Bytes of one value, by the type numbers of TIFF. */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];

const TAG = {
  width: 0x0100, height: 0x0101, stripOffsets: 0x0111, orientation: 0x0112, subDirectories: 0x014a,
  tileOffsets: 0x0144, exif: 0x8769, gps: 0x8825, panasonicWidth: 0x0002, panasonicHeight: 0x0003,
} as const;

/** Maker, model, date, artist and rights. */
const KEPT_MAIN = [0x010e, 0x010f, 0x0110, TAG.orientation, 0x0132, 0x013b, 0x8298];
/** Exposure, date, lens and the like. The notes of the maker are left out: they point to places in the original file. */
const KEPT_EXIF = [
  0x829a, 0x829d, 0x8822, 0x8827, 0x9000, 0x9003, 0x9004, 0x9010, 0x9011, 0x9012, 0x9201, 0x9202, 0x9203, 0x9204, 0x9205, 0x9206, 0x9207,
  0x9208, 0x9209, 0x920a, 0x9290, 0x9291, 0x9292, 0xa001, 0xa402, 0xa403, 0xa405, 0xa406, 0xa431, 0xa432, 0xa433, 0xa434,
];

/** One TIFF structure, which may be the whole file or a part of it. */
class Tiff {
  private readonly little: boolean;

  constructor(private readonly data: Buffer) {
    this.little = data.toString('latin1', 0, 2) === 'II';
  }

  get order(): ByteOrder {
    return this.little ? 'II' : 'MM';
  }

  private u16 = (at: number): number => (this.little ? this.data.readUInt16LE(at) : this.data.readUInt16BE(at));
  private u32 = (at: number): number => (this.little ? this.data.readUInt32LE(at) : this.data.readUInt32BE(at));

  numbers({ type, count, data }: Entry): number[] {
    if (type !== 3 && type !== 4 && type !== 13) return [];
    const size = type === 3 ? 2 : 4;
    return Array.from({ length: Math.min(count, Math.floor(data.length / size)) }, (_, i) =>
      size === 2 ? (this.little ? data.readUInt16LE(i * 2) : data.readUInt16BE(i * 2)) : this.little ? data.readUInt32LE(i * 4) : data.readUInt32BE(i * 4)
    );
  }

  /** Reads what it can: damaged entries are left out. */
  directoryAt(at: number): { entries: Directory; next: number } {
    const entries: Directory = new Map();
    if (at < 8 || at + 2 > this.data.length) return { entries, next: 0 };
    const count = this.u16(at);
    const end = at + 2 + count * 12;
    if (end + 4 > this.data.length) return { entries, next: 0 };
    for (let entry = at + 2; entry < end; entry += 12) {
      const type = this.u16(entry + 2);
      const values = this.u32(entry + 4);
      const length = (TYPE_SIZE[type] ?? 0) * values;
      const from = length <= 4 ? entry + 8 : this.u32(entry + 8);
      if (length > 0 && from + length <= this.data.length) entries.set(this.u16(entry), { type, count: values, data: this.data.subarray(from, from + length) });
    }
    return { entries, next: this.u32(end) };
  }

  /** The directories one after the other, each followed by the ones inside of it. */
  directories(): Directory[] {
    const found: Directory[] = [];
    const seen = new Set<number>();
    const visit = (at: number): void => {
      while (at !== 0 && !seen.has(at) && seen.size < 64) {
        seen.add(at);
        const { entries, next } = this.directoryAt(at);
        if (entries.size === 0) return;
        found.push(entries);
        const inside = entries.get(TAG.subDirectories);
        if (inside) this.numbers(inside).forEach(visit);
        at = next;
      }
    };
    visit(this.u32(4));
    return found;
  }

  directoryIn(parent: Directory | undefined, tag: number): Directory {
    const pointer = parent?.get(tag);
    const at = pointer && this.numbers(pointer)[0];
    return at ? this.directoryAt(at).entries : new Map();
  }
}

interface About {
  order: ByteOrder;
  main: Directory;
  exif: Directory;
  gps: Directory;
  originalPixels: number;
  /** Where the pieces of the original itself start; they may be JPEG, too. */
  pieces: Set<number>;
}

/** Canon keeps the facts in boxes of their own since 2018. */
const CANON_BOXES = ['CMT1', 'CMT2', 'CMT4'];

function readAbout(data: Buffer): About | undefined {
  const start = data.toString('latin1', 0, 8);
  if (start.slice(4) === 'ftyp') {
    const [main, exif, gps] = CANON_BOXES.map((name) => {
      const box = data.subarray(0, 1024 * 1024).indexOf(name, 0, 'latin1');
      return box < 0 ? undefined : new Tiff(data.subarray(box + 4, box - 4 + data.readUInt32BE(box - 4)));
    });
    if (!main) return undefined;
    const first = (tiff?: Tiff): Directory => tiff?.directories()[0] ?? new Map();
    return { order: main.order, main: first(main), exif: first(exif), gps: first(gps), originalPixels: 0, pieces: new Set() };
  }
  let from = 0;
  if (!/^(II|MM)/.test(start)) {
    // Minolta has a block of its own in front
    from = /^\0MRM/.test(start) ? data.toString('latin1', 0, 4096).search(/II\*\0|MM\0\*/) : -1;
    if (from < 0) return undefined;
  }
  const tiff = new Tiff(data.subarray(from));
  const directories = tiff.directories();
  const pieces = new Set<number>();
  let originalPixels = 0;
  for (const directory of directories) {
    const numberIn = (tag: number): number => tiff.numbers(directory.get(tag) ?? { type: 0, count: 0, data: Buffer.alloc(0) })[0] ?? 0;
    originalPixels = Math.max(originalPixels, numberIn(TAG.width) * numberIn(TAG.height), start.startsWith('IIU') ? numberIn(TAG.panasonicWidth) * numberIn(TAG.panasonicHeight) : 0);
    for (const tag of [TAG.tileOffsets, TAG.stripOffsets]) {
      const offsets = directory.get(tag);
      if (offsets && offsets.count > 1) for (const offset of tiff.numbers(offsets)) pieces.add(from + offset);
    }
  }
  const [main = new Map()] = directories;
  return { order: tiff.order, main, exif: tiff.directoryIn(main, TAG.exif), gps: tiff.directoryIn(main, TAG.gps), originalPixels, pieces };
}

interface JpegHead {
  width: number;
  height: number;
  channels: number;
  /** Only the ordinary kinds; what the sensor measured is often stored as lossless JPEG, which nothing shows. */
  isShown: boolean;
  hasExif: boolean;
  /** Behind the header of the first scan. */
  scanAt: number;
}

/** Real photos have a few dozen parts in front of the picture. Without a limit, a made-up file could keep this busy for hours. */
const MOST_PARTS = 2000;
const MOST_PARTS_TOGETHER = 2_000_000;

function jpegHead(data: Buffer, start: number, seen: { parts: number }): JpegHead | undefined {
  let size: Pick<JpegHead, 'width' | 'height' | 'channels' | 'isShown'> | undefined;
  let hasExif = false;
  const last = Math.min(seen.parts + MOST_PARTS, MOST_PARTS_TOGETHER);
  for (let at = start + 2; at + 4 <= data.length && data[at] === 0xff && seen.parts < last; seen.parts++) {
    const marker = data[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = data.readUInt16BE(at + 2);
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd9) || length < 2) return undefined;
    if (marker === 0xda) return size && { ...size, hasExif, scanAt: at + 2 + length };
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (at + 10 > data.length) return undefined;
      size = { height: data.readUInt16BE(at + 5), width: data.readUInt16BE(at + 7), channels: data[at + 9], isShown: marker <= 0xc2 && data[at + 4] === 8 };
      if (size.width === 0 || size.height === 0 || size.channels === 0 || size.channels > 4) return undefined;
    }
    if (marker === 0xe1 && data.toString('latin1', at + 4, at + 8) === 'Exif') hasExif = true;
    at += 2 + length;
  }
  return undefined;
}

/** Where a JPEG ends: at its end marker, which nothing else in it looks like. */
function jpegEnd(data: Buffer, scanAt: number): number {
  let at = scanAt;
  for (;;) {
    at = data.indexOf(0xff, at);
    if (at < 0 || at + 1 >= data.length) return data.length;
    const marker = data[at + 1];
    if (marker === 0xd9) return at + 2;
    if (marker === 0xff) at++;
    else if (marker === 0 || (marker >= 0xd0 && marker <= 0xd7)) at += 2;
    else if (at + 4 > data.length) return data.length;
    else at += 2 + data.readUInt16BE(at + 2);
  }
}

/** The facts about the photo as the EXIF block of a JPEG. */
function exifBlock({ order, main, exif, gps }: About): Buffer {
  const little = order === 'II';
  const u16 = (value: number): Buffer => {
    const bytes = Buffer.alloc(2);
    if (little) bytes.writeUInt16LE(value);
    else bytes.writeUInt16BE(value);
    return bytes;
  };
  const u32 = (value: number): Buffer => {
    const bytes = Buffer.alloc(4);
    if (little) bytes.writeUInt32LE(value);
    else bytes.writeUInt32BE(value);
    return bytes;
  };
  const directory = (entries: Array<[number, Entry]>, at: number): Buffer => {
    const outside: Buffer[] = [];
    let next = at + 2 + entries.length * 12 + 4;
    const lines = entries
      .sort(([a], [b]) => a - b)
      .map(([tag, { type, count, data }]) => {
        let value: Buffer = Buffer.concat([data, Buffer.alloc(4)]).subarray(0, 4);
        if (data.length > 4) {
          value = u32(next);
          const even = data.length % 2 ? Buffer.concat([data, Buffer.alloc(1)]) : data;
          outside.push(even);
          next += even.length;
        }
        return Buffer.concat([u16(tag), u16(type), u32(count), value]);
      });
    return Buffer.concat([u16(entries.length), ...lines, u32(0), ...outside]);
  };
  const kept = (from: Directory, belongs: (tag: number) => boolean) => [...from].filter(([tag, { data }]) => belongs(tag) && data.length <= 2048);
  const pointer = (at: number): Entry => ({ type: 4, count: 1, data: u32(at) });

  const mainEntries = kept(main, (tag) => KEPT_MAIN.includes(tag));
  const exifEntries = kept(exif, (tag) => KEPT_EXIF.includes(tag));
  const gpsEntries = kept(gps, (tag) => tag <= 31);
  // The length of the first list does not depend on where the others are
  const build = (exifAt: number, gpsAt: number) =>
    directory([...mainEntries, ...(exifEntries.length ? [[TAG.exif, pointer(exifAt)] as [number, Entry]] : []), ...(gpsEntries.length ? [[TAG.gps, pointer(gpsAt)] as [number, Entry]] : [])], 8);
  const exifAt = 8 + build(0, 0).length;
  const exifPart = exifEntries.length ? directory(exifEntries, exifAt) : Buffer.alloc(0);
  const gpsAt = exifAt + exifPart.length;
  const gpsPart = gpsEntries.length ? directory(gpsEntries, gpsAt) : Buffer.alloc(0);
  const tiff = Buffer.concat([Buffer.from(order), u16(42), u32(8), build(exifAt, gpsAt), exifPart, gpsPart]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(2 + 6 + tiff.length);
  return Buffer.concat([Buffer.from([0xff, 0xe1]), length, Buffer.from('Exif\0\0', 'latin1'), tiff]);
}

const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);

/** The largest photo inside of a camera original; null if there is none. */
export async function cameraPhoto(filePath: string): Promise<CameraPhoto | null> {
  const data = await fs.readFile(filePath);
  let about: About | undefined;
  try {
    about = readAbout(data);
  } catch {
    // the photo is there without the facts, too
  }
  let best: (JpegHead & { at: number }) | undefined;
  let originalPixels = about?.originalPixels ?? 0;
  const seen = { parts: 0 };
  for (let at = data.indexOf(JPEG_START); at >= 0; at = data.indexOf(JPEG_START, at + 3)) {
    if (about?.pieces.has(at)) continue;
    const head = jpegHead(data, at, seen);
    if (!head) continue;
    const pixels = head.width * head.height;
    if (head.isShown) {
      if (!best || pixels > best.width * best.height) best = { ...head, at };
    } else if (head.channels <= 2) {
      originalPixels = Math.max(originalPixels, pixels * head.channels); // two pixels of the sensor side by side
    }
  }
  if (!best) return null;
  const photo = data.subarray(best.at, jpegEnd(data, best.scanAt));
  const jpeg = best.hasExif || !about?.main.size ? photo : Buffer.concat([photo.subarray(0, 2), exifBlock(about), photo.subarray(2)]);
  return { jpeg, width: best.width, height: best.height, originalPixels: originalPixels || undefined };
}
