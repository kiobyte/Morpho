import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { nanoid } from 'nanoid';
import JSZip from 'jszip';
import * as tar from 'tar';
import type { ArchiveEntryInfo, ConversionOptions, FileMetadata } from '../../shared/types.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export interface ArchiveConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  archiveEntries?: ArchiveEntryInfo[];
  commandSummary?: string;
}

async function listEntriesRecursive(baseDir: string, currentDir = baseDir): Promise<ArchiveEntryInfo[]> {
  const entries: ArchiveEntryInfo[] = [];
  const items = await fs.readdir(currentDir, { withFileTypes: true });
  for (const item of items) {
    const fullPath = path.join(currentDir, item.name);
    const rel = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (item.isDirectory()) {
      entries.push({ name: `${rel}/`, size: 0, isDir: true });
      const children = await listEntriesRecursive(baseDir, fullPath);
      entries.push(...children);
    } else {
      const st = await fs.stat(fullPath);
      entries.push({ name: rel, size: st.size, isDir: false });
    }
  }
  return entries;
}

export async function inspectZipEntries(zipPath: string): Promise<ArchiveEntryInfo[]> {
  const buf = await fs.readFile(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const entries: ArchiveEntryInfo[] = [];
  for (const [name, obj] of Object.entries(zip.files)) {
    const internal = obj as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } };
    entries.push({
      name,
      isDir: obj.dir,
      size: internal._data?.uncompressedSize ?? 0,
      compressedSize: internal._data?.compressedSize,
    });
  }
  return entries;
}

export async function packSingleFileToArchive(
  inputPath: string,
  originalName: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void
): Promise<ArchiveConvertResult> {
  const level = Math.min(9, Math.max(1, options.compressionLevel ?? 6));
  onProgress?.(25, `正在打包 ${originalName} -> ${targetFormat.toUpperCase()}`);

  const rawBuf = await fs.readFile(inputPath);

  if (targetFormat === 'gz') {
    const gzBuf = await gzip(rawBuf, { level });
    await fs.writeFile(outputPath, gzBuf);
    onProgress?.(100, 'Gzip 压缩完成');
    return {
      outputPath,
      engineUsed: 'Node zlib (gzip)',
      metadata: { entries: 1, format: 'GZ' },
      archiveEntries: [{ name: originalName, size: rawBuf.length, compressedSize: gzBuf.length, isDir: false }],
      commandSummary: `gzip -${level} ${originalName}`,
    };
  }

  if (targetFormat === 'zip') {
    const zip = new JSZip();
    zip.file(originalName, rawBuf, { compression: 'DEFLATE', compressionOptions: { level } });
    const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
    await fs.writeFile(outputPath, zipBuf);
    onProgress?.(100, 'ZIP 归档完成');
    return {
      outputPath,
      engineUsed: 'JSZip (DEFLATE)',
      metadata: { entries: 1, format: 'ZIP' },
      archiveEntries: [{ name: originalName, size: rawBuf.length, compressedSize: zipBuf.length, isDir: false }],
      commandSummary: `zip -${level} ${originalName}`,
    };
  }

  // tar or targz
  const stageDir = path.join(tempDir, `stage-${Date.now()}-${nanoid(6)}`);
  await fs.mkdir(stageDir, { recursive: true });
  try {
    const safeName = path.basename(originalName);
    await fs.writeFile(path.join(stageDir, safeName), rawBuf);
    await tar.create(
      {
        file: outputPath,
        cwd: stageDir,
        gzip: targetFormat === 'targz' ? { level } : false,
      },
      [safeName]
    );
    onProgress?.(100, `${targetFormat.toUpperCase()} 归档完成`);
    return {
      outputPath,
      engineUsed: targetFormat === 'targz' ? 'node-tar + gzip' : 'node-tar',
      metadata: { entries: 1, format: targetFormat.toUpperCase() },
      archiveEntries: [{ name: safeName, size: rawBuf.length, isDir: false }],
      commandSummary: `tar -c${targetFormat === 'targz' ? 'z' : ''}f -> ${targetFormat}`,
    };
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function convertArchive(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void
): Promise<ArchiveConvertResult> {
  const level = Math.min(9, Math.max(1, options.compressionLevel ?? 6));
  const extractDir = path.join(tempDir, `extract-${Date.now()}-${nanoid(6)}`);
  const resolvedExtractRoot = path.resolve(extractDir);
  await fs.mkdir(extractDir, { recursive: true });

  try {
    onProgress?.(20, `正在解包 ${sourceFormat.toUpperCase()} 归档容器`);

    if (sourceFormat === 'zip') {
      const buf = await fs.readFile(inputPath);
      const zip = await JSZip.loadAsync(buf);
      for (const [entryName, obj] of Object.entries(zip.files)) {
        // Defend against both relative (../) and Windows/POSIX absolute (C:\..., /etc/...) Zip Slip paths
        const cleanedEntry = entryName.replace(/^[a-zA-Z]:/, '').replace(/^[/\\]+/, '');
        const safeRel = path.normalize(cleanedEntry).replace(/^(\.\.(\/|\\|$))+/, '');
        if (!safeRel || safeRel === '.') continue;
        const dest = path.resolve(resolvedExtractRoot, safeRel);
        if (!dest.startsWith(resolvedExtractRoot + path.sep)) {
          continue;
        }
        if (obj.dir) {
          await fs.mkdir(dest, { recursive: true });
        } else {
          await fs.mkdir(path.dirname(dest), { recursive: true });
          const content = await obj.async('nodebuffer');
          await fs.writeFile(dest, content);
        }
      }
    } else if (sourceFormat === 'tar' || sourceFormat === 'targz') {
      await tar.extract({ file: inputPath, cwd: extractDir });
    } else if (sourceFormat === 'gz') {
      const gzBuf = await fs.readFile(inputPath);
      const rawBuf = await gunzip(gzBuf);
      if (targetFormat === 'txt') {
        const text = rawBuf.toString('utf-8');
        await fs.writeFile(outputPath, text, 'utf-8');
        onProgress?.(100, 'Gzip 解压为文本完成');
        return {
          outputPath,
          engineUsed: 'Node zlib (gunzip)',
          metadata: { chars: text.length, format: 'TXT' },
          textPreview: text.slice(0, 10000),
          commandSummary: 'gunzip -> txt',
        };
      }
      await fs.writeFile(path.join(extractDir, 'decompressed.bin'), rawBuf);
    }

    const entries = await listEntriesRecursive(extractDir);
    onProgress?.(60, `已索引 ${entries.length} 个条目，正在重打包为 ${targetFormat.toUpperCase()}`);

    if (targetFormat === 'json') {
      const manifest = JSON.stringify({ sourceFormat, totalEntries: entries.length, entries }, null, 2);
      await fs.writeFile(outputPath, manifest, 'utf-8');
      onProgress?.(100, '归档清单导出完成');
      return {
        outputPath,
        engineUsed: 'Morpho Archive Inspector',
        metadata: { entries: entries.length, format: 'JSON' },
        textPreview: manifest.slice(0, 10000),
        archiveEntries: entries,
        commandSummary: `archive-inspect (${entries.length} entries)`,
      };
    }

    if (targetFormat === 'zip') {
      const zip = new JSZip();
      for (const e of entries) {
        if (e.isDir) continue;
        const data = await fs.readFile(path.join(extractDir, e.name));
        zip.file(e.name, data, { compression: 'DEFLATE', compressionOptions: { level } });
      }
      const outBuf = await zip.generateAsync({ type: 'nodebuffer' });
      await fs.writeFile(outputPath, outBuf);
      onProgress?.(100, 'ZIP 重打包完成');
      return {
        outputPath,
        engineUsed: 'JSZip (DEFLATE)',
        metadata: { entries: entries.length, format: 'ZIP' },
        archiveEntries: entries,
        commandSummary: `${sourceFormat} -> zip (${entries.length} items)`,
      };
    }

    if (targetFormat === 'gz') {
      const rawBuf = await fs.readFile(inputPath);
      const gzBuf = await gzip(rawBuf, { level });
      await fs.writeFile(outputPath, gzBuf);
      onProgress?.(100, 'Gzip 压缩完成');
      return {
        outputPath,
        engineUsed: 'Node zlib (gzip)',
        metadata: { entries: entries.length, format: 'GZ' },
        archiveEntries: entries,
        commandSummary: `${sourceFormat} -> gz`,
      };
    }

    // tar or targz
    const topItems = await fs.readdir(extractDir);
    if (topItems.length === 0) {
      // Emit a valid empty POSIX TAR archive (two 512-byte zero blocks), optionally gzipped
      const emptyTar = Buffer.alloc(1024, 0);
      const finalBuf = targetFormat === 'targz' ? await gzip(emptyTar, { level }) : emptyTar;
      await fs.writeFile(outputPath, finalBuf);
      onProgress?.(100, `空 ${targetFormat.toUpperCase()} 归档生成完成`);
      return {
        outputPath,
        engineUsed: targetFormat === 'targz' ? 'node-tar + gzip' : 'node-tar',
        metadata: { entries: 0, format: targetFormat.toUpperCase() },
        archiveEntries: [],
        commandSummary: `${sourceFormat} -> ${targetFormat} (0 items)`,
      };
    }
    await tar.create(
      {
        file: outputPath,
        cwd: extractDir,
        gzip: targetFormat === 'targz' ? { level } : false,
      },
      topItems
    );
    onProgress?.(100, `${targetFormat.toUpperCase()} 归档完成`);
    return {
      outputPath,
      engineUsed: targetFormat === 'targz' ? 'node-tar + gzip' : 'node-tar',
      metadata: { entries: entries.length, format: targetFormat.toUpperCase() },
      archiveEntries: entries,
      commandSummary: `${sourceFormat} -> ${targetFormat} (${entries.length} items)`,
    };
  } finally {
    await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function buildBatchZip(
  files: Array<{ filePath: string; name: string }>
): Promise<Buffer> {
  const zip = new JSZip();
  const usedNames = new Set<string>();
  for (const f of files) {
    let name = f.name;
    let counter = 1;
    while (usedNames.has(name)) {
      const ext = path.extname(f.name);
      const stem = path.basename(f.name, ext);
      name = `${stem}-${counter++}${ext}`;
    }
    usedNames.add(name);
    const data = await fs.readFile(f.filePath);
    zip.file(name, data, { compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}
