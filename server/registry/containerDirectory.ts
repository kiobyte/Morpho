import fs from 'node:fs/promises';
import { decodeNames } from '../engines/textDecoding.js';

/** Reads the table of contents of container files without reading the files themselves. */

export interface ZipDirectoryEntry {
  name: string;
  /** The name as it is stored, when the archive does not say that it is Unicode. */
  storedName?: Buffer;
  size: number;
  compressedSize: number;
  /** Needs a password. */
  locked: boolean;
}

const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;

async function readAt(handle: fs.FileHandle, position: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, position);
  return buffer.subarray(0, bytesRead);
}

export function isTarHeader(head: Buffer): boolean {
  return head.length >= 263 && head.toString('latin1', 257, 262) === 'ustar';
}

/** Some programs add the name in Unicode next to the one in their own encoding. */
function unicodeNameIn(extra: Buffer): Buffer | null {
  for (let at = 0; at + 4 <= extra.length; at += 4 + extra.readUInt16LE(at + 2)) {
    if (extra.readUInt16LE(at) === 0x7075) return extra.subarray(at + 9, at + 4 + extra.readUInt16LE(at + 2));
  }
  return null;
}

/** Throws when the file has no readable directory, as for a damaged or a ZIP64 archive. */
export async function readZipDirectory(filePath: string): Promise<ZipDirectoryEntry[]> {
  const handle = await fs.open(filePath, 'r');
  try {
    const { size: fileSize } = await handle.stat();
    const tailLength = Math.min(fileSize, 65_535 + 22); // the end record may be followed by a comment
    const tail = await readAt(handle, fileSize - tailLength, tailLength);
    let end = tail.length - 22;
    while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) throw new Error('ZIP 目录缺失，压缩包可能不完整');
    const directorySize = tail.readUInt32LE(end + 12);
    // Counted back from the end record, which also holds for archives with something in front of them
    const directoryStart = fileSize - tailLength + end - directorySize;
    if (directorySize > MAX_DIRECTORY_BYTES || directoryStart < 0) throw new Error('ZIP 目录无法读取');

    const directory = await readAt(handle, directoryStart, directorySize);
    const entries: ZipDirectoryEntry[] = [];
    let offset = 0;
    while (offset + 46 <= directory.length && directory.readUInt32LE(offset) === 0x02014b50) {
      const nameLength = directory.readUInt16LE(offset + 28);
      const rawName = directory.subarray(offset + 46, offset + 46 + nameLength);
      const extra = directory.subarray(offset + 46 + nameLength, offset + 46 + nameLength + directory.readUInt16LE(offset + 30));
      const flags = directory.readUInt16LE(offset + 8);
      const unicodeName = flags & 0x800 ? rawName : unicodeNameIn(extra);
      entries.push({
        ...(unicodeName ? { name: unicodeName.toString('utf-8') } : { name: '', storedName: rawName }),
        compressedSize: directory.readUInt32LE(offset + 20),
        size: directory.readUInt32LE(offset + 24),
        locked: (flags & 1) !== 0,
      });
      offset += 46 + nameLength + directory.readUInt16LE(offset + 30) + directory.readUInt16LE(offset + 32);
    }
    if (directorySize > 0 && entries.length === 0) throw new Error('ZIP 目录已损坏');
    const unmarked = entries.filter((entry) => entry.storedName);
    decodeNames(unmarked.map((entry) => entry.storedName!)).forEach((name, i) => (unmarked[i].name = name));
    return entries;
  } finally {
    await handle.close();
  }
}

/** Names of the streams and storages in an OLE2 compound file: the old Office formats, but also MSI and Outlook messages. */
export async function readOleEntryNames(filePath: string): Promise<Set<string>> {
  const handle = await fs.open(filePath, 'r');
  try {
    const header = await readAt(handle, 0, 512);
    const sectorSize = 1 << header.readUInt16LE(30);
    if (sectorSize !== 512 && sectorSize !== 4096) throw new Error('OLE2 文件头已损坏');
    const readSector = (sector: number) => readAt(handle, (sector + 1) * sectorSize, sectorSize);
    const perSector = sectorSize / 4;
    const LAST_REGULAR = 0xfffffffa;

    // The header lists the first 109 sectors of the allocation table, a chain of further sectors lists the rest
    const tableSectors: number[] = [];
    for (let i = 0; i < 109; i++) tableSectors.push(header.readUInt32LE(76 + i * 4));
    let more = header.readUInt32LE(68);
    for (let guard = 0; more < LAST_REGULAR && guard < 10_000; guard++) {
      const list = await readSector(more);
      if (list.length < sectorSize) break;
      for (let i = 0; i < perSector - 1; i++) tableSectors.push(list.readUInt32LE(i * 4));
      more = list.readUInt32LE(sectorSize - 4);
    }

    const names = new Set<string>();
    let sector = header.readUInt32LE(48);
    for (let guard = 0; sector < LAST_REGULAR && guard < 10_000; guard++) {
      const directory = await readSector(sector);
      for (let at = 0; at + 128 <= directory.length; at += 128) {
        const nameBytes = Math.min(64, directory.readUInt16LE(at + 64));
        if (nameBytes > 2) names.add(directory.subarray(at, at + nameBytes - 2).toString('utf16le'));
      }
      const tableSector = tableSectors[Math.floor(sector / perSector)];
      if (tableSector === undefined || tableSector >= LAST_REGULAR) break;
      const table = await readSector(tableSector);
      if (table.length < sectorSize) break;
      sector = table.readUInt32LE((sector % perSector) * 4);
    }
    return names;
  } finally {
    await handle.close();
  }
}
