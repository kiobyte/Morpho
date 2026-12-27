import { crc32, inflateRawSync } from 'node:zlib';
import { DAMAGED_FILE } from './plainFailure.js';

const UNKNOWN = 0xffffffff;

/**
 * Unpacks every file of a ZIP once and compares it with its checksum. The libraries that read Word and Excel files do not look:
 * they make up letters and numbers out of damaged data, or never come to an end.
 */
export function assertSoundZip(data: Buffer): void {
  if (data.subarray(0, 2).toString('latin1') !== 'PK') return;
  const damaged = (cause?: unknown): Error => new Error(DAMAGED_FILE, { cause });
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > data.length) throw damaged();
  const directorySize = data.readUInt32LE(end + 12);
  if (directorySize === UNKNOWN) return; // ZIP64
  try {
    let at = end - directorySize;
    const inFront = at - data.readUInt32LE(end + 16); // what other programs have put before the archive
    for (; at + 46 <= end && data.readUInt32LE(at) === 0x02014b50; at += 46 + data.readUInt16LE(at + 28) + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32)) {
      const method = data.readUInt16LE(at + 10);
      const [checksum, packedSize, size, offset] = [16, 20, 24, 42].map((field) => data.readUInt32LE(at + field));
      if ([packedSize, size, offset].includes(UNKNOWN) || (method !== 0 && method !== 8)) continue;
      const header = offset + inFront;
      const start = header + 30 + data.readUInt16LE(header + 26) + data.readUInt16LE(header + 28);
      const packed = data.subarray(start, start + packedSize);
      const content = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, size) });
      if (content.length !== size || crc32(content) !== checksum) throw damaged();
    }
    if (at !== end) throw damaged();
  } catch (err) {
    throw err instanceof Error && err.message === DAMAGED_FILE ? err : damaged(err);
  }
}
