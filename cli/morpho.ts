#!/usr/bin/env node
import fs from 'node:fs/promises';
import { constants as fsConstants, existsSync } from 'node:fs';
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
  morpho pdf merge <in1.pdf> <in2.pdf> [...] -o <out.pdf>
  morpho pdf split <in.pdf> -r <range> [-m extract|burst|ranges] [-o <out>]
  morpho pdf compress <in.pdf> [-p screen|ebook|balanced|print] [-o <out.pdf>]
  morpho pdf images <img1> [img2...] -o <out.pdf> [--page-size original|A4|Letter]

Existing files are never overwritten: without -o the output is numbered ("photo (1).jpg"), and an
explicit -o path that already exists is an error unless --force is given. Input files are always safe.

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
  --csv-block-formulas      Quote CSV/TSV cells that a spreadsheet program would run as a formula
  --force                   Overwrite an existing file at the -o path (never an input file)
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

async function isSameFile(a: string, b: string): Promise<boolean> {
  try {
    const [sa, sb] = await Promise.all([fs.stat(a, { bigint: true }), fs.stat(b, { bigint: true })]);
    return sa.ino === sb.ino && sa.dev === sb.dev;
  } catch {
    return false;
  }
}

/**
 * Copies an artifact to its destination without ever destroying user data. `outArg` may be a file or a directory;
 * without it the artifact lands next to `inputs[0]`.
 */
async function saveOutput(
  artifactPath: string,
  outputName: string,
  outArg: string | undefined,
  inputs: string[],
  force: boolean
): Promise<string> {
  const explicit = outArg ? path.resolve(outArg) : undefined;
  const explicitIsDir = Boolean(
    explicit && (/[\\/]$/.test(outArg!) || (existsSync(explicit) && (await fs.stat(explicit)).isDirectory()))
  );

  if (explicit && !explicitIsDir) {
    // A multi-page PDF exported to images yields a ZIP even though the user asked for "out.png"
    const dest =
      path.extname(outputName).toLowerCase() === '.zip' && path.extname(explicit).toLowerCase() !== '.zip'
        ? `${explicit.slice(0, explicit.length - path.extname(explicit).length)}.zip`
        : explicit;
    for (const input of inputs) {
      if (await isSameFile(input, dest)) throw new Error(`Refusing to overwrite the input file: ${dest}`);
    }
    if (existsSync(dest) && !force) {
      throw new Error(`Output already exists: ${dest} (use --force to overwrite it)`);
    }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(artifactPath, dest, force ? 0 : fsConstants.COPYFILE_EXCL);
    return dest;
  }

  const dir = explicit ?? path.dirname(path.resolve(inputs[0]));
  await fs.mkdir(dir, { recursive: true });
  const ext = outputName.toLowerCase().endsWith('.tar.gz') ? '.tar.gz' : path.extname(outputName);
  const stem = outputName.slice(0, outputName.length - ext.length);
  for (let n = 0; ; n++) {
    const dest = path.join(dir, n === 0 ? outputName : `${stem} (${n})${ext}`);
    try {
      await fs.copyFile(artifactPath, dest, fsConstants.COPYFILE_EXCL);
      return dest;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    return;
  }

  const jsonOut = hasFlag(argv, ['--json']);
  const force = hasFlag(argv, ['--force']);
  const outArg = getFlag(argv, ['-o', '--out']);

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
      if (hasFlag(argv, ['--csv-block-formulas'])) opts.csvBlockFormulas = true;

      const result = await manager.runConversion(upload.id, targetFormat, opts);
      const outRec = manager.outputs.get(result.jobId);
      if (!outRec) throw new Error('Output artifact missing');

      const destPath = await saveOutput(outRec.outputPath, result.outputName, outArg, [absIn], force);

      const payload = { ok: true, outputPath: destPath, outputName: path.basename(destPath), outputSize: result.outputSize, durationMs: result.durationMs, engineUsed: result.engineUsed, warnings: result.warnings };
      if (jsonOut) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(`OK  ${path.basename(absIn)} -> ${destPath} (${result.outputSize} bytes · ${result.durationMs} ms · ${result.engineUsed})`);
        for (const warning of result.warnings ?? []) console.warn(`    注意：${warning}`);
      }
      return;
    }

    if (cmd === 'pdf') {
      const sub = argv[1];
      const rest = argv.slice(2);
      if (sub === 'merge') {
        const inputs = getPositionals(rest, new Set(['-o', '--out'])).map((p) => path.resolve(p));
        if (inputs.length < 2 || !outArg) {
          throw new Error('Usage: morpho pdf merge <in1.pdf> <in2.pdf> [...] -o <out.pdf>');
        }
        const uploadIds: string[] = [];
        for (const abs of inputs) {
          const rec = await manager.registerUpload(abs, path.basename(abs), 'pdf', 'application/pdf');
          uploadIds.push(rec.id);
        }
        const res = await manager.runPdfMerge(uploadIds);
        const outRec = manager.outputs.get(res.jobId)!;
        const outDest = await saveOutput(outRec.outputPath, res.outputName, outArg, inputs, force);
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
        const dest = await saveOutput(outRec.outputPath, res.outputName, outArg, [abs], force);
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
        const dest = await saveOutput(outRec.outputPath, res.outputName, outArg, [abs], force);
        console.log(jsonOut ? JSON.stringify({ ok: true, outputPath: dest, outputSize: res.outputSize, deltaPercent: res.sizeDeltaPercent }) : `OK  Compressed PDF -> ${dest} (${res.outputSize} bytes, ${res.sizeDeltaPercent}%)`);
        return;
      }

      if (sub === 'images') {
        const valueFlags = new Set(['-o', '--out', '--page-size', '--encoding', '-q', '--quality']);
        const inputs = getPositionals(rest, valueFlags).map((p) => path.resolve(p));
        if (inputs.length < 1 || !outArg) {
          throw new Error('Usage: morpho pdf images <img1> [img2...] -o <out.pdf>');
        }
        const uploadIds: string[] = [];
        for (const abs of inputs) {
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
        });
        const outRec = manager.outputs.get(res.jobId)!;
        const outDest = await saveOutput(outRec.outputPath, res.outputName, outArg, inputs, force);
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
