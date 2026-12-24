#!/usr/bin/env node
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConversionOptions, CropAspectPreset, OcrLanguage, PdfCompressPreset, PdfImageEncoding, PdfImagePageSize, PdfSplitMode } from '../shared/types.js';
import { FORMAT_REGISTRY } from '../server/registry/formats.js';
import { sniffFileFormat } from '../server/registry/fileSniffer.js';
import { ConversionManager } from '../server/engines/router.js';

function printHelp(): void {
  console.log(`
Morpho CLI — 100% Local Universal Format Converter

Usage:
  morpho info <file> [--json]
  morpho formats [--category <cat>] [--json]
  morpho convert <input> -t <format> [options]
  morpho pdf merge <out.pdf> <in1.pdf> <in2.pdf> [...]
  morpho pdf split <in.pdf> -r <range> [-m extract|burst|ranges] [-o <out>]
  morpho pdf compress <in.pdf> [-p screen|ebook|balanced|print] [-o <out.pdf>]
  morpho pdf images <out.pdf> <img1> <img2> [...] [--page-size original|A4|Letter]

Convert Options:
  -t, --to <fmt>            Target format (e.g. webp, jpg, pdf, mp4, mp3, yaml, 7z, txt)
  -o, --out <path>          Output file path or directory (default: same folder as input)
  -q, --quality <1-100>     Quality setting (default: 85)
  --target-kb <kb>          Target file size in KB via binary-search compression
  --crop <ratio>            Aspect crop preset (1:1, 4:3, 16:9, 9:16, 4:5) or custom W:H
  --watermark <text>        Add vector text watermark overlay
  --template <tpl>          Output naming template (e.g. "{name}_{width}x{height}")
  --ocr-lang <lang>         Offline OCR language (auto, zh-Hans, zh-Hant, en, ja, zh+en)
  --remux                   Lossless video stream-copy remux (-c:v copy)
  --strip-exif              Strip image EXIF metadata
  --json                    Print structured JSON result
`);
}

function getFlag(args: string[], names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (names.includes(args[i]) && i + 1 < args.length) {
      return args[i + 1];
    }
  }
  return undefined;
}

function hasFlag(args: string[], names: string[]): boolean {
  return args.some((a) => names.includes(a));
}

function getPositionals(args: string[], valueFlags: Set<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const cur = args[i];
    if (valueFlags.has(cur)) {
      i++;
      continue;
    }
    if (cur.startsWith('-')) continue;
    out.push(cur);
  }
  return out;
}

async function resolveDestPath(outArg: string | undefined, sourceFile: string, outputName: string): Promise<string> {
  if (!outArg) {
    return path.resolve(path.dirname(path.resolve(sourceFile)), outputName);
  }
  const resolved = path.resolve(outArg);
  if (existsSync(resolved) && (await fs.stat(resolved)).isDirectory()) {
    return path.join(resolved, outputName);
  }
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  return resolved;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    return;
  }

  const jsonOut = hasFlag(argv, ['--json']);

  if (cmd === 'formats') {
    const cat = getFlag(argv, ['-c', '--category'])?.toLowerCase();
    const list = cat ? FORMAT_REGISTRY.filter((f) => f.category === cat) : FORMAT_REGISTRY;
    if (jsonOut) {
      console.log(JSON.stringify({ total: list.length, formats: list }, null, 2));
    } else {
      console.log(`Morpho Supported Formats (${list.length}):`);
      for (const f of list) {
        console.log(`  ${f.id.padEnd(10)} ${f.category.padEnd(10)} ${f.canInput ? 'IN' : '  '}/${f.canOutput ? 'OUT' : '   '}  ${f.descriptionZh}`);
      }
    }
    return;
  }

  const workTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'morpho-cli-'));
  const manager = new ConversionManager(workTmp);
  await manager.init();

  try {
    if (cmd === 'info') {
      const targetFile = argv[1];
      if (!targetFile || !existsSync(targetFile)) {
        throw new Error(`File not found: ${targetFile || '(missing)'}`);
      }
      const abs = path.resolve(targetFile);
      const sniffed = await sniffFileFormat(abs, path.basename(abs));
      const rec = await manager.registerUpload(abs, path.basename(abs), sniffed.formatId, '', sniffed.detection);
      const info = {
        path: abs,
        name: rec.originalName,
        format: rec.sourceFormat,
        size: rec.size,
        detection: rec.detection,
        metadata: rec.metadata,
      };
      if (jsonOut) {
        console.log(JSON.stringify(info, null, 2));
      } else {
        console.log(`File:      ${info.name}`);
        console.log(`Format:    ${info.format.toUpperCase()} (${info.detection?.detailEn || 'detected'})`);
        console.log(`Size:      ${info.size} bytes`);
        if (info.metadata) console.log(`Metadata:  ${JSON.stringify(info.metadata)}`);
      }
      return;
    }

    if (cmd === 'convert') {
      const valueFlags = new Set(['-t', '--to', '-o', '--out', '-q', '--quality', '--target-kb', '--crop', '--watermark', '--template', '--ocr-lang']);
      const pos = getPositionals(argv.slice(1), valueFlags);
      const inputFile = pos[0];
      const targetFormat = getFlag(argv, ['-t', '--to'])?.toLowerCase();
      if (!inputFile || !existsSync(inputFile)) throw new Error(`Input file not found: ${inputFile || '(missing)'}`);
      if (!targetFormat) throw new Error('Missing required target format (-t / --to)');

      const absIn = path.resolve(inputFile);
      const sniffed = await sniffFileFormat(absIn, path.basename(absIn));
      const upload = await manager.registerUpload(absIn, path.basename(absIn), sniffed.formatId, '', sniffed.detection);

      const opts: ConversionOptions = {};
      const q = getFlag(argv, ['-q', '--quality']);
      if (q && Number.isFinite(Number(q))) opts.quality = Number(q);
      const tkb = getFlag(argv, ['--target-kb']);
      if (tkb && Number.isFinite(Number(tkb))) opts.targetSizeKB = Number(tkb);
      const crop = getFlag(argv, ['--crop']);
      if (crop) {
        const known = new Set(['1:1', '4:3', '3:2', '16:9', '9:16', '3:4', '4:5']);
        if (known.has(crop)) {
          opts.cropAspect = crop as CropAspectPreset;
        } else {
          opts.cropAspect = 'custom';
          opts.cropCustomRatio = crop;
        }
      }
      const wm = getFlag(argv, ['--watermark']);
      if (wm) opts.watermarkText = wm;
      const tpl = getFlag(argv, ['--template']);
      if (tpl) opts.namingTemplate = tpl;
      const ocrLang = getFlag(argv, ['--ocr-lang']);
      if (ocrLang) opts.ocrLanguage = ocrLang as OcrLanguage;
      if (hasFlag(argv, ['--remux'])) opts.remuxCopy = true;
      if (hasFlag(argv, ['--strip-exif'])) opts.stripMetadata = true;

      const result = await manager.runConversion(upload.id, targetFormat, opts);
      const outRec = manager.outputs.get(result.jobId);
      if (!outRec) throw new Error('Output artifact missing');

      const destPath = await resolveDestPath(getFlag(argv, ['-o', '--out']), absIn, result.outputName);
      await fs.copyFile(outRec.outputPath, destPath);

      const payload = { ok: true, outputPath: destPath, outputName: path.basename(destPath), outputSize: result.outputSize, durationMs: result.durationMs, engineUsed: result.engineUsed };
      if (jsonOut) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(`OK  ${path.basename(absIn)} -> ${destPath} (${result.outputSize} bytes · ${result.durationMs} ms · ${result.engineUsed})`);
      }
      return;
    }

    if (cmd === 'pdf') {
      const sub = argv[1];
      const rest = argv.slice(2);
      if (sub === 'merge') {
        const pos = getPositionals(rest, new Set());
        if (pos.length < 3) throw new Error('Usage: morpho pdf merge <out.pdf> <in1.pdf> <in2.pdf> [...]');
        const outDest = path.resolve(pos[0]);
        const uploadIds: string[] = [];
        for (const p of pos.slice(1)) {
          const abs = path.resolve(p);
          const rec = await manager.registerUpload(abs, path.basename(abs), 'pdf', 'application/pdf');
          uploadIds.push(rec.id);
        }
        const res = await manager.runPdfMerge(uploadIds, { outputName: path.basename(outDest) });
        const outRec = manager.outputs.get(res.jobId)!;
        await fs.mkdir(path.dirname(outDest), { recursive: true });
        await fs.copyFile(outRec.outputPath, outDest);
        console.log(jsonOut ? JSON.stringify({ ok: true, outputPath: outDest, pages: res.metadata?.pages }) : `OK  Merged ${uploadIds.length} PDFs -> ${outDest} (${res.metadata?.pages} pages)`);
        return;
      }

      if (sub === 'split') {
        const pos = getPositionals(rest, new Set(['-r', '--range', '-m', '--mode', '-o', '--out']));
        const inFile = pos[0];
        if (!inFile || !existsSync(inFile)) throw new Error('Usage: morpho pdf split <in.pdf> -r <range> [-m extract|burst|ranges] [-o <out>]');
        const abs = path.resolve(inFile);
        const rec = await manager.registerUpload(abs, path.basename(abs), 'pdf', 'application/pdf');
        const splitMode = (getFlag(rest, ['-m', '--mode']) || 'extract') as PdfSplitMode;
        const res = await manager.runPdfSplit(rec.id, { pageRange: getFlag(rest, ['-r', '--range']), splitMode });
        const outRec = manager.outputs.get(res.jobId)!;
        const dest = await resolveDestPath(getFlag(rest, ['-o', '--out']), abs, res.outputName);
        await fs.copyFile(outRec.outputPath, dest);
        console.log(jsonOut ? JSON.stringify({ ok: true, outputPath: dest, outputSize: res.outputSize }) : `OK  Split PDF -> ${dest} (${res.outputSize} bytes)`);
        return;
      }

      if (sub === 'compress') {
        const pos = getPositionals(rest, new Set(['-p', '--preset', '-o', '--out']));
        const inFile = pos[0];
        if (!inFile || !existsSync(inFile)) throw new Error('Usage: morpho pdf compress <in.pdf> [-p screen|ebook|balanced|print] [-o <out.pdf>]');
        const abs = path.resolve(inFile);
        const rec = await manager.registerUpload(abs, path.basename(abs), 'pdf', 'application/pdf');
        const preset = (getFlag(rest, ['-p', '--preset']) || 'balanced') as PdfCompressPreset;
        const res = await manager.runPdfCompress(rec.id, { preset });
        const outRec = manager.outputs.get(res.jobId)!;
        const dest = await resolveDestPath(getFlag(rest, ['-o', '--out']), abs, res.outputName);
        await fs.copyFile(outRec.outputPath, dest);
        console.log(jsonOut ? JSON.stringify({ ok: true, outputPath: dest, outputSize: res.outputSize, deltaPercent: res.sizeDeltaPercent }) : `OK  Compressed PDF -> ${dest} (${res.outputSize} bytes, ${res.sizeDeltaPercent}%)`);
        return;
      }

      if (sub === 'images') {
        const pos = getPositionals(rest, new Set(['--page-size', '--encoding', '-q', '--quality']));
        if (pos.length < 2) throw new Error('Usage: morpho pdf images <out.pdf> <img1> [img2...]');
        const outDest = path.resolve(pos[0]);
        const uploadIds: string[] = [];
        for (const p of pos.slice(1)) {
          const abs = path.resolve(p);
          const sniffed = await sniffFileFormat(abs, path.basename(abs));
          const rec = await manager.registerUpload(abs, path.basename(abs), sniffed.formatId, '', sniffed.detection);
          uploadIds.push(rec.id);
        }
        const pageSize = (getFlag(rest, ['--page-size']) || 'A4') as PdfImagePageSize;
        const imageEncoding = (getFlag(rest, ['--encoding']) || 'auto') as PdfImageEncoding;
        const q = getFlag(rest, ['-q', '--quality']);
        const res = await manager.runPdfImagesToPdf(uploadIds, {
          pageSize,
          imageEncoding,
          quality: q ? Number(q) : 85,
          outputName: path.basename(outDest),
        });
        const outRec = manager.outputs.get(res.jobId)!;
        await fs.mkdir(path.dirname(outDest), { recursive: true });
        await fs.copyFile(outRec.outputPath, outDest);
        console.log(jsonOut ? JSON.stringify({ ok: true, outputPath: outDest, pages: res.metadata?.pages }) : `OK  Combined ${uploadIds.length} image(s) -> ${outDest}`);
        return;
      }

      throw new Error(`Unknown pdf subcommand: ${sub || '(empty)'}`);
    }

    throw new Error(`Unknown command: ${cmd}`);
  } finally {
    await fs.rm(workTmp, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
