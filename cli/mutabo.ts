#!/usr/bin/env node
import fs from 'node:fs/promises';
import { constants as fsConstants, existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import type { ConversionOptions, ConversionResult, CropAspectPreset, FormatDefinition, OcrLanguage } from '../shared/types.js';
import { CONVERSION_MAP, FORMAT_BY_ID, FORMAT_REGISTRY } from '../server/registry/formats.js';
import { sniffFileFormat } from '../server/registry/fileSniffer.js';
import { conversionNote } from '../shared/conversionNotes.js';
import { requiredTools } from '../shared/conversionTools.js';
import { ffmpegDetection } from '../server/engines/mediaEngine.js';
import { sevenZipDetection } from '../server/engines/sevenZipLocator.js';
import { ocrDetection } from '../server/engines/ocrEngine.js';
import { libreOfficeDetection } from '../server/engines/officeLocator.js';
import { parseCropAspectRatio } from '../server/engines/cropRatio.js';
import { ConversionManager } from '../server/engines/router.js';

function printHelp(): void {
  console.log(`
Mutabo CLI — 100% Local Universal Format Converter

Usage:
  mutabo info <file> [--json]
  mutabo formats [--category <cat>] [--json]
  mutabo convert <input> -t <format> [options]     (or just -o <name.ext>)
  mutabo pdf merge <in1.pdf> <in2.pdf> [...] -o <out.pdf>
  mutabo pdf split <in.pdf> -r <range> [-m extract|burst|ranges] [-o <out>]
  mutabo pdf compress <in.pdf> [-p screen|ebook|balanced|print] [-o <out.pdf>]
  mutabo pdf images <img1> [img2...] -o <out.pdf> [--page-size original|A4|Letter] [-q <1-100>]
                    [--encoding auto|jpeg|png]
  mutabo --version

Existing files are never overwritten: without -o the output is numbered ("photo (1).jpg"), and an
explicit -o path that already exists is an error unless --force is given. Input files are always safe.

Convert Options:
  -t, --to <fmt>            Target format (e.g. webp, jpg, pdf, mp4, mp3, yaml, 7z, txt)
  -o, --out <path>          Output file path or directory (default: same folder as input)
  -q, --quality <1-100>     Quality setting (default: 85)
  --target-kb <kb>          Target file size in KB via binary-search compression
  --crop <ratio>            Aspect crop preset (1:1, 4:3, 16:9, 9:16, 4:5) or custom W:H (0.1 to 10)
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

const TEXT = { type: 'string' } as const;
const SWITCH = { type: 'boolean' } as const;
const COMMON = { json: SWITCH, force: SWITCH, help: { ...SWITCH, short: 'h' }, out: { ...TEXT, short: 'o' } } as const;

/** Unknown options and missing values are errors: a mistyped option must not be ignored. */
function readArgs<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  return parseArgs({ args, options: { ...COMMON, ...options }, allowPositionals: true, strict: true });
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], option: string, fallback: T): T {
  if (value === undefined) return fallback;
  const match = allowed.find((a) => a.toLowerCase() === value.toLowerCase());
  if (!match) throw new Error(`${option} must be one of ${allowed.join(', ')} (got "${value}")`);
  return match;
}

function wholeNumber(value: string | undefined, option: string, max = Number.MAX_SAFE_INTEGER): number | undefined {
  if (value === undefined) return undefined;
  const number = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(number >= 1 && number <= max)) {
    throw new Error(`${option} must be a whole number ${max === 100 ? 'from 1 to 100' : 'above 0'} (got "${value}")`);
  }
  return number;
}

const extensionsOf = (f: FormatDefinition) => [f.id, f.ext, ...(f.aliases ?? [])];

function findOutputFormat(name: string, inferFrom?: string): FormatDefinition | undefined {
  const wanted = name.toLowerCase().replace(/^\./, '');
  const matches = FORMAT_REGISTRY.filter((f) => f.canOutput && extensionsOf(f).includes(wanted));
  // .ts names both a video container and TypeScript. An explicit -t still selects the format ID.
  const compatible = inferFrom && matches.length > 1 ? matches.filter((f) => CONVERSION_MAP[inferFrom]?.includes(f.id)) : [];
  const outputs = compatible.length ? compatible : matches;
  return outputs.find((f) => f.id === wanted) ?? outputs[0];
}

/** The extension of an -o path that names a file, "tar.gz" included. */
function extensionOf(file: string): string {
  return file.toLowerCase().match(/\.(tar\.gz|[^./\\]+)$/)?.[1] ?? '';
}

const isDirectoryPath = (file: string) => /[\\/]$/.test(file) || (existsSync(file) && statSync(file).isDirectory());

const isPlainText = (f: FormatDefinition) =>
  f.mimeTypes[0]?.startsWith('text/') || ['json', 'ndjson', 'yaml', 'toml', 'xml', 'sql', 'base64', 'hex'].includes(f.id);

/** The format that `extension` stands for, if that is not `format`. Any text may be saved as .txt. */
function otherFormat(extension: string, format: FormatDefinition): FormatDefinition | undefined {
  if (extensionsOf(format).includes(extension) || (extension === 'txt' && isPlainText(format))) return undefined;
  return findOutputFormat(extension);
}

/** "-o photo.png -t webp" would leave a WebP file that calls itself PNG. */
function assertNameFits(outArg: string | undefined, format: FormatDefinition): void {
  if (!outArg || isDirectoryPath(outArg)) return;
  const extension = extensionOf(outArg);
  if (otherFormat(extension, format)) {
    throw new Error(`The output name ends in .${extension} but the result is ${format.label}; use .${format.ext} instead`);
  }
}

function requireFile(file: string | undefined): string {
  if (!file || !existsSync(file)) throw new Error(`File not found: ${file ?? '(missing)'}`);
  return path.resolve(file);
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
  { outputName, outputFormat }: ConversionResult,
  outArg: string | undefined,
  inputs: string[],
  force = false
): Promise<string> {
  const explicit = outArg ? path.resolve(outArg) : undefined;

  if (explicit && !isDirectoryPath(outArg!)) {
    // Several pages exported to images come as a ZIP even though the name asked for is "out.png"
    const format = FORMAT_BY_ID[outputFormat];
    const extension = extensionOf(explicit);
    const dest = otherFormat(extension, format) ? `${explicit.slice(0, -extension.length)}${format.ext}` : explicit;
    for (const input of inputs) {
      if (await isSameFile(input, dest)) throw new Error(`Refusing to overwrite the input file: ${dest}`);
    }
    // --force is permission for the path the user named, never an inferred sibling.
    const overwrite = force && dest === explicit;
    if (existsSync(dest) && !overwrite) {
      throw new Error(`Output already exists: ${dest}${dest === explicit ? ' (use --force to overwrite it)' : ''}`);
    }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(artifactPath, dest, overwrite ? 0 : fsConstants.COPYFILE_EXCL);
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
  const [cmd, ...args] = process.argv.slice(2);

  if (!cmd || ['-h', '--help', 'help'].includes(cmd)) {
    printHelp();
    return;
  }
  if (['-v', '--version', 'version'].includes(cmd)) {
    const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    console.log(version);
    return;
  }

  if (cmd === 'formats') {
    const { values } = readArgs(args, { category: { ...TEXT, short: 'c' } });
    if (values.help) return printHelp();
    const categories = [...new Set(FORMAT_REGISTRY.map((f) => f.category))];
    const wanted = values.category && oneOf(values.category, categories, '--category', categories[0]);
    const list = FORMAT_REGISTRY.filter((f) => !wanted || f.category === wanted);
    if (values.json) {
      console.log(JSON.stringify({ total: list.length, formats: list }, null, 2));
    } else {
      console.log(`Mutabo Supported Formats (${list.length}):`);
      for (const f of list) {
        console.log(`  ${f.id.padEnd(10)} ${f.category.padEnd(10)} ${f.canInput ? 'IN' : '  '}/${f.canOutput ? 'OUT' : '   '}  ${f.descriptionZh}`);
      }
    }
    return;
  }

  const run = { info: runInfo, convert: runConvert, pdf: runPdf }[cmd];
  if (!run) throw new Error(`Unknown command: ${cmd} (see mutabo --help)`);
  const workTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-cli-'));
  const manager = new ConversionManager(workTmp);
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.once(signal, () => {
      void manager.dispose(); // stops FFmpeg and the like at once
      rmSync(workTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      process.exit(code);
    });
  }
  try {
    await manager.init();
    await run(args, manager);
  } finally {
    await fs.rm(workTmp, { recursive: true, force: true }).catch(() => {});
  }
}

async function register(manager: ConversionManager, file: string) {
  const sniffed = await sniffFileFormat(file, path.basename(file));
  return manager.registerUpload(file, path.basename(file), sniffed.formatId, '', sniffed.detection);
}

async function runInfo(args: string[], manager: ConversionManager): Promise<void> {
  const { values, positionals } = readArgs(args, {});
  if (values.help) return printHelp();
  const file = requireFile(positionals[0]);
  const rec = await register(manager, file);
  const targets = CONVERSION_MAP[rec.sourceFormat] ?? [];
  const [ffmpeg, sevenZip, ocr, office] = await Promise.all([
    ffmpegDetection.get(), sevenZipDetection.get(), ocrDetection.get(), libreOfficeDetection.get(),
  ]);
  const tools = { ffmpeg: ffmpeg.available, '7zip': sevenZip.available, ocr: ocr.available, libreoffice: office.available };
  const requirements = Object.fromEntries(targets.map((target) => [target, requiredTools(FORMAT_BY_ID[rec.sourceFormat], target)]));
  const limitations = Object.fromEntries(targets.map((target) => [target, conversionNote(rec.sourceFormat, target)]));
  const info = {
    path: file,
    name: rec.originalName,
    format: rec.sourceFormat,
    size: rec.size,
    detection: rec.detection,
    metadata: rec.metadata,
    targets,
    tools,
    requirements,
    limitations,
  };
  if (values.json) {
    console.log(JSON.stringify(info, null, 2));
    return;
  }
  console.log(`File:      ${info.name}`);
  console.log(`Format:    ${info.format.toUpperCase()} (${info.detection?.detailEn || 'detected'})`);
  console.log(`Size:      ${info.size} bytes`);
  if (info.metadata) console.log(`Metadata:  ${JSON.stringify(info.metadata)}`);
  console.log(`Targets:   ${targets.join(', ')}`);
  console.log(`Tools:     ${Object.entries(tools).map(([id, available]) => `${id}=${available ? 'available' : 'missing'}`).join(', ')}`);
  for (const target of targets) {
    const missing = requirements[target].filter((tool) => !tools[tool]);
    if (missing.length) console.log(`  ${target} requires ${missing.join(', ')}`);
    if (limitations[target]) console.log(`  ${target}  ${limitations[target]}`);
  }
}

const CROP_PRESETS: readonly CropAspectPreset[] = ['1:1', '4:3', '3:2', '16:9', '9:16', '3:4', '4:5'];

async function runConvert(args: string[], manager: ConversionManager): Promise<void> {
  const { values, positionals } = readArgs(args, {
    to: { ...TEXT, short: 't' },
    quality: { ...TEXT, short: 'q' },
    'target-kb': TEXT,
    crop: TEXT,
    watermark: TEXT,
    template: TEXT,
    'ocr-lang': TEXT,
    remux: SWITCH,
    'strip-exif': SWITCH,
    'csv-block-formulas': SWITCH,
  });
  if (values.help) return printHelp();
  const input = requireFile(positionals[0]);
  if (positionals.length > 1) throw new Error(`Only one input file at a time (also got "${positionals[1]}")`);

  const wanted = values.to ?? (values.out && !isDirectoryPath(values.out) ? extensionOf(values.out) : '');
  if (!wanted) throw new Error('Missing target format (-t / --to)');
  const upload = await register(manager, input);
  const target = findOutputFormat(wanted, values.to ? undefined : upload.sourceFormat);
  if (!target) throw new Error(`Unknown target format: ${wanted} (see mutabo formats)`);
  assertNameFits(values.out, target);

  const { crop } = values;
  if (crop !== undefined && parseCropAspectRatio('custom', crop) === null) {
    throw new Error('--crop requires positive dimensions such as 16:9 with a ratio between 0.1 and 10');
  }
  const cropPreset = CROP_PRESETS.find((p) => p === crop);
  const options: ConversionOptions = {
    quality: wholeNumber(values.quality, '--quality', 100),
    targetSizeKB: wholeNumber(values['target-kb'], '--target-kb'),
    ...(crop && (cropPreset ? { cropAspect: cropPreset } : { cropAspect: 'custom', cropCustomRatio: crop })),
    watermarkText: values.watermark || undefined,
    namingTemplate: values.template || undefined,
    ocrLanguage: oneOf<OcrLanguage>(values['ocr-lang'], ['auto', 'zh-Hans', 'zh-Hant', 'en', 'ja', 'zh+en'], '--ocr-lang', 'auto'),
    remuxCopy: values.remux,
    stripMetadata: values['strip-exif'],
    csvBlockFormulas: values['csv-block-formulas'],
  };
  for (const key of Object.keys(options) as Array<keyof ConversionOptions>) {
    if (options[key] === undefined) delete options[key];
  }

  const result = await manager.runConversion(upload.id, target.id, options);
  const outputPath = await saveOutput(manager.outputs.get(result.jobId)!.outputPath, result, values.out, [input], values.force);
  const { outputSize, durationMs, engineUsed, warnings } = result;
  if (values.json) {
    const payload = { ok: true, outputPath, outputName: path.basename(outputPath), outputSize, durationMs, engineUsed, warnings };
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`OK  ${path.basename(input)} -> ${outputPath} (${outputSize} bytes · ${durationMs} ms · ${engineUsed})`);
    for (const warning of warnings ?? []) console.warn(`    注意：${warning}`);
  }
}

async function runPdf([sub, ...args]: string[], manager: ConversionManager): Promise<void> {
  const PDF = FORMAT_BY_ID.pdf;
  /** Saves the result and prints it as JSON or as a sentence. */
  const finish = async (
    result: ConversionResult,
    inputs: string[],
    values: { out?: string; force?: boolean; json?: boolean },
    details: Record<string, unknown>,
    sentence: (dest: string) => string
  ) => {
    const dest = await saveOutput(manager.outputs.get(result.jobId)!.outputPath, result, values.out, inputs, values.force);
    console.log(values.json ? JSON.stringify({ ok: true, outputPath: dest, warnings: result.warnings, ...details }) : `OK  ${sentence(dest)}`);
    if (!values.json) for (const warning of result.warnings ?? []) console.warn(`    注意：${warning}`);
  };
  const registerPdf = (file: string) => manager.registerUpload(file, path.basename(file), 'pdf', 'application/pdf');

  if (sub === 'merge') {
    const { values, positionals } = readArgs(args, {});
    if (values.help) return printHelp();
    if (positionals.length < 2 || !values.out) throw new Error('Usage: mutabo pdf merge <in1.pdf> <in2.pdf> [...] -o <out.pdf>');
    assertNameFits(values.out, PDF);
    const inputs = positionals.map(requireFile);
    const ids: string[] = [];
    for (const file of inputs) ids.push((await registerPdf(file)).id);
    const result = await manager.runPdfMerge(ids);
    const pages = result.metadata?.pages;
    await finish(result, inputs, values, { pages }, (dest) => `Merged ${ids.length} PDFs -> ${dest} (${pages} pages)`);
  } else if (sub === 'split') {
    const { values, positionals } = readArgs(args, { range: { ...TEXT, short: 'r' }, mode: { ...TEXT, short: 'm' } });
    if (values.help) return printHelp();
    if (positionals.length !== 1) throw new Error('Usage: mutabo pdf split <in.pdf> -r <range> [-m extract|burst|ranges] [-o <out>]');
    const splitMode = oneOf(values.mode, ['extract', 'burst', 'ranges'], '--mode', 'extract');
    assertNameFits(values.out, splitMode === 'extract' ? PDF : FORMAT_BY_ID.zip);
    const input = requireFile(positionals[0]);
    const result = await manager.runPdfSplit((await registerPdf(input)).id, { pageRange: values.range, splitMode });
    const { outputSize } = result;
    await finish(result, [input], values, { outputSize }, (dest) => `Split PDF -> ${dest} (${outputSize} bytes)`);
  } else if (sub === 'compress') {
    const { values, positionals } = readArgs(args, { preset: { ...TEXT, short: 'p' } });
    if (values.help) return printHelp();
    if (positionals.length !== 1) throw new Error('Usage: mutabo pdf compress <in.pdf> [-p screen|ebook|balanced|print] [-o <out.pdf>]');
    const preset = oneOf(values.preset, ['screen', 'ebook', 'balanced', 'print'], '--preset', 'balanced');
    assertNameFits(values.out, PDF);
    const input = requireFile(positionals[0]);
    const result = await manager.runPdfCompress((await registerPdf(input)).id, { preset });
    const { outputSize, sizeDeltaPercent: deltaPercent } = result;
    await finish(result, [input], values, { outputSize, deltaPercent }, (dest) => `Compressed PDF -> ${dest} (${outputSize} bytes, ${deltaPercent}%)`);
  } else if (sub === 'images') {
    const { values, positionals } = readArgs(args, { 'page-size': TEXT, encoding: TEXT, quality: { ...TEXT, short: 'q' } });
    if (values.help) return printHelp();
    if (positionals.length < 1 || !values.out) throw new Error('Usage: mutabo pdf images <img1> [img2...] -o <out.pdf>');
    const pageSize = oneOf(values['page-size'], ['original', 'A4', 'Letter'], '--page-size', 'A4');
    const imageEncoding = oneOf(values.encoding, ['auto', 'jpeg', 'png'], '--encoding', 'auto');
    const quality = wholeNumber(values.quality, '--quality', 100) ?? 85;
    assertNameFits(values.out, PDF);
    const inputs = positionals.map(requireFile);
    const ids: string[] = [];
    for (const file of inputs) ids.push((await register(manager, file)).id);
    const result = await manager.runPdfImagesToPdf(ids, { pageSize, imageEncoding, quality });
    await finish(result, inputs, values, { pages: result.metadata?.pages }, (dest) => `Combined ${ids.length} image(s) -> ${dest}`);
  } else {
    throw new Error(`Unknown pdf subcommand: ${sub ?? '(missing)'} (merge, split, compress or images)`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
