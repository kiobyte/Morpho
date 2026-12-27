import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';

const DEFAULT_LEVEL = 6;
/** How much of a file is in memory at a time. */
const CHUNK = 256 * 1024;
/** Whether a file is worth compressing shows in a few pieces spread over it; one no larger than all of them is read whole. */
const PIECE = 16 * 1024;
const PIECES = 4;
/** Results such as WebP, MP4 or DOCX hardly get any smaller, for many times the work of copying them. */
const WORTH_IT = 0.95;

const CHANGED = '文件在打包时发生了变化，请重试';

const STORE = 0;
const DEFLATE = 8;
const UTF8_NAME = 0x0800;
/** The checksum and the sizes follow the content, because they are not known before. */
const SIZES_FOLLOW = 0x0008;
const NO_ROOM_16 = 0xffff;
const NO_ROOM_32 = 0xffffffff;
/** Larger files need the ZIP64 fields. That starts a little below 4 GB, as compressing can also add a few bytes. */
const ZIP64_FROM = 0xf0000000;

interface Entry {
  name: Buffer;
  method: number;
  flags: number;
  zip64: boolean;
  offset: number;
  crc: number;
  packedSize: number;
  size: number;
}

/** The little-endian fields that every part of a ZIP is made of. */
function record(...fields: Array<[bytes: 2 | 4 | 8, value: number]>): Buffer {
  const out = Buffer.alloc(fields.reduce((sum, [bytes]) => sum + bytes, 0));
  let at = 0;
  for (const [bytes, value] of fields) {
    if (bytes === 8) out.writeBigUInt64LE(BigInt(value), at);
    else out.writeUIntLE(value, at, bytes);
    at += bytes;
  }
  return out;
}

/** ZIP stores local wall time without a zone. */
function dosTime(date: Date): number {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return day * 0x10000 + time;
}

/** What the header in front of a file and its line in the directory have in common. */
function describe(entry: Entry, zip64: boolean, time: number, extraLength: number): Buffer {
  return record(
    [2, zip64 ? 45 : 20], // version needed to unpack
    [2, entry.flags],
    [2, entry.method],
    [4, time],
    [4, entry.crc],
    [4, zip64 ? NO_ROOM_32 : entry.packedSize],
    [4, zip64 ? NO_ROOM_32 : entry.size],
    [2, entry.name.length],
    [2, extraLength]
  );
}

function localHeader(entry: Entry, time: number): Buffer {
  const extra = entry.zip64 ? record([2, 0x0001], [2, 16], [8, entry.size], [8, entry.packedSize]) : Buffer.alloc(0);
  return Buffer.concat([record([4, 0x04034b50]), describe(entry, entry.zip64, time, extra.length), entry.name, extra]);
}

function directoryLine(entry: Entry, time: number): Buffer {
  const zip64 = entry.zip64 || entry.offset >= NO_ROOM_32;
  const extra = zip64
    ? record([2, 0x0001], [2, 24], [8, entry.size], [8, entry.packedSize], [8, entry.offset])
    : Buffer.alloc(0);
  return Buffer.concat([
    record([4, 0x02014b50], [2, 20]),
    describe(entry, zip64, time, extra.length),
    // comment, disk, attributes, where the file starts
    record([2, 0], [2, 0], [2, 0], [4, 0], [4, zip64 ? NO_ROOM_32 : entry.offset]),
    entry.name,
    extra,
  ]);
}

function endOfDirectory(count: number, size: number, offset: number): Buffer {
  const zip64 = count >= NO_ROOM_16 || offset + size >= NO_ROOM_32;
  const parts: Buffer[] = [];
  if (zip64) {
    parts.push(
      record([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, size], [8, offset]),
      record([4, 0x07064b50], [4, 0], [8, offset + size], [4, 1])
    );
  }
  const shownCount = zip64 ? NO_ROOM_16 : count;
  parts.push(
    record(
      [4, 0x06054b50], [2, 0], [2, 0], [2, shownCount], [2, shownCount],
      [4, zip64 ? NO_ROOM_32 : size], [4, zip64 ? NO_ROOM_32 : offset], [2, 0]
    )
  );
  return Buffer.concat(parts);
}

/** The content from start to end; `seen` ends up with its size and checksum. */
async function* contentOf(
  handle: FileHandle,
  seen: { size: number; crc: number },
  signal?: AbortSignal
): AsyncGenerator<Buffer> {
  for (;;) {
    signal?.throwIfAborted();
    const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafeSlow(CHUNK), 0, CHUNK, seen.size);
    if (bytesRead === 0) return;
    const chunk = buffer.subarray(0, bytesRead);
    seen.size += bytesRead;
    seen.crc = zlib.crc32(chunk, seen.crc);
    yield chunk;
  }
}

/** Tried on pieces from the middle of each part: the start and the end often hold an index that says nothing about the rest. */
async function isWorthCompressing(handle: FileHandle, size: number, level: number): Promise<boolean> {
  let before = 0;
  let after = 0;
  for (let i = 0; i < PIECES; i++) {
    const position = Math.floor((size * (i + 0.5)) / PIECES - PIECE / 2);
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(PIECE), 0, PIECE, position);
    before += bytesRead;
    after += zlib.deflateRawSync(buffer.subarray(0, bytesRead), { level }).length;
  }
  return after < before * WORTH_IT;
}

/** One file with its header. Fills in what the directory at the end has to say about it. */
async function* packFile(handle: FileHandle, entry: Entry, time: number, level: number, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const stat = await handle.stat();
  // Windows opens folders as well, and says that they are empty
  if (!stat.isFile()) throw new Error(CHANGED);
  const { size } = stat;
  const checkRead = async (bytes: number) => {
    const after = await handle.stat();
    if (bytes !== size || after.size !== size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw new Error(CHANGED);
  };
  if (size <= PIECE * PIECES) {
    const content = Buffer.alloc(size);
    await checkRead((await handle.read(content, 0, size, 0)).bytesRead);
    const packed = zlib.deflateRawSync(content, { level });
    const smaller = packed.length < content.length;
    const body = smaller ? packed : content;
    Object.assign(entry, {
      method: smaller ? DEFLATE : STORE,
      size: content.length,
      crc: zlib.crc32(content),
      packedSize: body.length,
    });
    yield Buffer.concat([localHeader(entry, time), body]);
    return;
  }

  entry.zip64 = size >= ZIP64_FROM;
  const sent = { size: 0, crc: 0 };
  if (await isWorthCompressing(handle, size, level)) {
    entry.method = DEFLATE;
    entry.flags |= SIZES_FOLLOW;
    yield localHeader(entry, time);
    // A file that cannot be read further ends the loop with that error
    for await (const chunk of pipeline(contentOf(handle, sent, signal), zlib.createDeflateRaw({ level }), () => {})) {
      entry.packedSize += chunk.length;
      yield chunk;
    }
    await checkRead(sent.size);
    Object.assign(entry, sent);
    const bytes = entry.zip64 ? 8 : 4;
    yield record([4, 0x08074b50], [4, entry.crc], [bytes, entry.packedSize], [bytes, entry.size]);
    return;
  }

  // Read twice: not every program can unpack a stored file whose size and checksum only come after it
  const known = { size: 0, crc: 0 };
  for await (const _ of contentOf(handle, known, signal));
  await checkRead(known.size);
  Object.assign(entry, known, { packedSize: known.size });
  yield localHeader(entry, time);
  yield* contentOf(handle, sent, signal);
  await checkRead(sent.size);
  if (sent.crc !== known.crc) throw new Error(CHANGED);
}

/**
 * A ZIP of finished results, piece by piece: nothing is held in memory, and a file is open only while it is its turn.
 * Equal names get a number. Fails when a file cannot be read, so whoever gets the pieces has to be told that the rest is missing.
 * JSZip cannot do this: it keeps whole files in memory or leaves their sizes out, and stops being right at 4 GB.
 */
export async function* batchZip(
  files: Array<{ filePath: string; name: string }>,
  signal?: AbortSignal,
  compressionLevel = DEFAULT_LEVEL
): AsyncGenerator<Buffer> {
  const level = Number.isFinite(compressionLevel) ? Math.max(1, Math.min(9, Math.round(compressionLevel))) : DEFAULT_LEVEL;
  const time = dosTime(new Date());
  const directory: Buffer[] = [];
  const usedNames = new Set<string>();
  let offset = 0;
  for (const f of files) {
    let name = f.name;
    let counter = 1;
    while (usedNames.has(name.toLowerCase())) { // Windows does not tell Report from report
      const ext = path.extname(f.name);
      const stem = path.basename(f.name, ext);
      name = `${stem}-${counter++}${ext}`;
    }
    usedNames.add(name.toLowerCase());

    const entry: Entry = { name: Buffer.from(name), method: STORE, flags: UTF8_NAME, zip64: false, offset, crc: 0, packedSize: 0, size: 0 };
    const handle = await fs.open(f.filePath);
    try {
      for await (const part of packFile(handle, entry, time, level, signal)) {
        offset += part.length;
        yield part;
      }
    } finally {
      await handle.close();
    }
    directory.push(directoryLine(entry, time));
  }
  const lines = Buffer.concat(directory);
  yield lines;
  yield endOfDirectory(files.length, lines.length, offset);
}
