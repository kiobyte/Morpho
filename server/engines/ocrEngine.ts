import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import type { ConversionOptions, FileMetadata, OcrLanguage } from '../../shared/types.js';
import { normalizeInputForSharp } from './imageEngine.js';
import { Detection } from './detection.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { chooseOcrLanguage, joinEastAsianText } from './ocrLanguage.js';
import { prepareOcrTiles } from './ocrTiles.js';

export type OcrEngineKind = 'windows-ocr' | 'tesseract' | 'none';

export interface OcrCapabilities {
  available: boolean;
  engine: OcrEngineKind;
  languages: string[];
  /** The recognizer Windows itself would pick for this user. */
  defaultLanguage?: string;
  /** Longest side of a picture the engine accepts, in pixels. */
  maxDimension: number;
}

/** Each page takes seconds, so documents with more pages are recognized only up to here, with a notice. */
export const MAX_OCR_PAGES = 30;
/** Tesseract accepts more, but its time and memory grow with the size. */
const TESSERACT_MAX_DIMENSION = 8000;
/** What the first version of Windows OCR accepted. */
const WINDOWS_MIN_MAX_DIMENSION = 2600;

export interface OcrRecognizeResult {
  text: string;
  lines: string[];
  engineUsed: string;
  languageUsed: string;
  warnings: string[];
}

export interface OcrConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ocrDetection = new Detection<OcrCapabilities>(findOcr, { available: false, engine: 'none', languages: [], maxDimension: TESSERACT_MAX_DIMENSION }, () => true);
export const detectOcrCapabilities = (forceRefresh = false) => ocrDetection.get(forceRefresh);
let probedAt = 0;
/** How soon a missing language is worth looking for again. Looking starts a process, and documents have many pages. */
const REPROBE_AFTER_MS = 30_000;

function resolveWinOcrScriptPath(): string {
  const unpackedDir = __dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const candidates = [
    path.join(unpackedDir, 'win-ocr.ps1'),
    path.join(__dirname, 'win-ocr.ps1'),
    path.resolve(process.cwd(), 'server', 'engines', 'win-ocr.ps1'),
    path.resolve(process.cwd(), 'dist-server', 'server', 'engines', 'win-ocr.ps1'),
  ];
  return candidates.find((p) => existsSync(p)) || candidates[0];
}

function runSubprocess(
  command: string,
  args: string[],
  signal?: AbortSignal,
  timeoutMs = 45000
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ConversionCancelledError());
      return;
    }

    const proc = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        proc.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }, 300);
      reject(new ConversionCancelledError());
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        proc.kill();
      } catch {}
      resolve({ code: -1, stdout, stderr: `${stderr}\nOCR timeout (${timeoutMs}ms)` });
    }, timeoutMs);

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (d) => (stdout += d.toString('utf-8')));
    proc.stderr.on('data', (d) => (stderr += d.toString('utf-8')));
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code, stdout, stderr });
    });
  });
}

interface WinOcrReply {
  ok?: boolean;
  error?: string;
  languages?: string[];
  defaultLanguage?: string;
  maxDimension?: number;
  text?: string;
  lines?: string[];
}

/** The script answers with one line of JSON. */
async function runWinOcr(args: string[], signal?: AbortSignal, timeoutMs?: number): Promise<WinOcrReply> {
  const res = await runSubprocess(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolveWinOcrScriptPath(), ...args],
    signal,
    timeoutMs
  );
  const line = res.stdout
    .trim()
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.trim().startsWith('{'));
  if (!line) throw new Error(res.stderr.trim() || 'Windows 原生 OCR 未返回有效结果');
  return JSON.parse(line) as WinOcrReply;
}

async function probeWindowsNativeOcr(): Promise<OcrCapabilities | null> {
  if (!existsSync(resolveWinOcrScriptPath())) return null;
  try {
    const reply = await runWinOcr(['-Mode', 'probe'], undefined, 12000);
    const languages = (reply.languages ?? []).filter((s) => typeof s === 'string');
    if (languages.length === 0) return null;
    return {
      available: true,
      engine: 'windows-ocr',
      languages,
      defaultLanguage: reply.defaultLanguage || undefined,
      maxDimension: reply.maxDimension || WINDOWS_MIN_MAX_DIMENSION,
    };
  } catch {
    return null;
  }
}

async function probeTesseractOcr(): Promise<{ available: boolean; languages: string[] }> {
  try {
    const res = await runSubprocess('tesseract', ['--list-langs'], undefined, 6000);
    if (res.code !== 0) return { available: false, languages: [] };
    const combined = `${res.stdout}\n${res.stderr}`;
    const langs = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.toLowerCase().startsWith('list of available') && /^[a-zA-Z0-9_-]{2,20}$/.test(l))
      .filter((l) => l !== 'osd');
    return { available: langs.length > 0, languages: langs };
  } catch {
    return { available: false, languages: [] };
  }
}

async function findOcr(): Promise<OcrCapabilities> {
  probedAt = Date.now();

  // Prefer zero-footprint native Windows 10/11 WinRT OCR on Windows
  const win = process.platform === 'win32' ? await probeWindowsNativeOcr() : null;
  if (win) return win;

  // Fallback to locally installed Tesseract CLI (Linux/macOS/Windows Server)
  const tess = await probeTesseractOcr();
  return {
    available: tess.available,
    engine: tess.available ? 'tesseract' : 'none',
    languages: tess.languages,
    maxDimension: TESSERACT_MAX_DIMENSION,
  };
}

/** Looks again before reporting a missing language, so that a pack installed a moment ago counts without a restart. */
async function resolveRecognizer(language: OcrLanguage) {
  const attempt = (caps: OcrCapabilities) => {
    if (!caps.available) {
      throw new Error(
        process.platform === 'win32'
          ? '当前 Windows 系统未安装离线 OCR 语言包（可在 Windows 设置 → 时间和语言 → 语言和区域 中添加中文/英文语言包），也未检测到 Tesseract'
          : '当前系统未检测到离线 OCR 引擎（Linux/macOS 请安装 tesseract-ocr；Windows 10/11 可直接使用原生 Windows.Media.Ocr）'
      );
    }
    return { caps, ...chooseOcrLanguage(language, caps) };
  };
  const caps = await detectOcrCapabilities();
  if (Date.now() - probedAt < REPROBE_AFTER_MS) return attempt(caps);
  try {
    const choice = attempt(caps);
    if (!choice.warning) return choice;
  } catch {
    // The second look decides
  }
  return attempt(await detectOcrCapabilities(true));
}

async function recognizeTile(
  tilePath: string,
  engine: OcrEngineKind,
  code: string,
  signal?: AbortSignal
): Promise<string> {
  if (engine === 'windows-ocr') {
    const reply = await runWinOcr(['-Mode', 'recognize', '-ImagePath', tilePath, '-Language', code], signal, 60000);
    if (!reply.ok) throw new Error(`Windows 原生 OCR 识别失败：${reply.error || '未知错误'}`);
    return reply.text ?? (reply.lines ?? []).join('\n');
  }
  const res = await runSubprocess('tesseract', [tilePath, 'stdout', '-l', code, '--psm', '3'], signal, 60000);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `Tesseract OCR 执行失败 (exit ${res.code})`);
  return res.stdout.replace(/\r\n/g, '\n').replace(/\f/g, '\n');
}

/** `page` counts from 0 and only matters for formats that hold several pages. */
export async function recognizeImageFile(
  imagePath: string,
  tempDir: string,
  language: OcrLanguage = 'auto',
  signal?: AbortSignal,
  page = 0
): Promise<OcrRecognizeResult> {
  const { caps, code, warning } = await resolveRecognizer(language);
  const tempFiles: string[] = [];
  try {
    const texts: string[] = [];
    for (const tile of await prepareOcrTiles(imagePath, page, caps.maxDimension, tempDir, tempFiles)) {
      if (signal?.aborted) throw new ConversionCancelledError();
      const text = joinEastAsianText(await recognizeTile(tile, caps.engine, code, signal)).trim();
      if (text) texts.push(text);
    }
    const text = texts.join('\n');
    return {
      text,
      lines: text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
      engineUsed: caps.engine === 'windows-ocr' ? 'Windows.Media.Ocr (Native Offline)' : `Tesseract OCR (${code})`,
      languageUsed: code,
      warnings: warning ? [warning] : [],
    };
  } finally {
    await Promise.all(tempFiles.map((file) => fs.unlink(file).catch(() => {})));
  }
}

export async function writeOcrOutputDocument(
  pages: Array<{ pageNumber: number; text: string }>,
  targetFormat: string,
  outputPath: string,
  engineUsed: string,
  languageUsed: string
): Promise<OcrConvertResult> {
  const isMultiPage = pages.length > 1;
  const plainJoined = isMultiPage
    ? pages.map((p) => `--- Page ${p.pageNumber} ---\n${p.text}`).join('\n\n').trim()
    : (pages[0]?.text || '').trim();

  if (targetFormat === 'txt') {
    await fs.writeFile(outputPath, plainJoined, 'utf-8');
    return {
      outputPath,
      engineUsed,
      metadata: {
        chars: plainJoined.length,
        lines: plainJoined ? plainJoined.split(/\r?\n/).length : 0,
        pages: pages.length,
        format: 'TXT',
      },
      textPreview: plainJoined.slice(0, 12000),
      commandSummary: `ocr (${languageUsed}) -> txt (${plainJoined.length} chars)`,
    };
  }

  if (targetFormat === 'md') {
    const mdBlocks = [
      `# OCR 文字识别结果`,
      '',
      `> 识别引擎：${engineUsed} · 语言：${languageUsed}${isMultiPage ? ` · 共 ${pages.length} 页` : ''}`,
      '',
      ...(isMultiPage
        ? pages.flatMap((p) => [`## 第 ${p.pageNumber} 页`, '', p.text || '*(本页未识别到文字)*', ''])
        : [pages[0]?.text || '*(未识别到文字)*']),
    ];
    const mdText = mdBlocks.join('\n').trim() + '\n';
    await fs.writeFile(outputPath, mdText, 'utf-8');
    return {
      outputPath,
      engineUsed,
      metadata: {
        chars: mdText.length,
        lines: mdText.split(/\r?\n/).length,
        pages: pages.length,
        format: 'MD',
      },
      textPreview: mdText.slice(0, 12000),
      commandSummary: `ocr (${languageUsed}) -> md (${plainJoined.length} chars)`,
    };
  }

  // DOCX output
  const children: Paragraph[] = [
    new Paragraph({
      text: 'OCR 文字识别结果',
      heading: HeadingLevel.HEADING_1,
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `识别引擎：${engineUsed} · 语言：${languageUsed}${isMultiPage ? ` · 共 ${pages.length} 页` : ''}`,
          italics: true,
          size: 20,
          color: '666666',
        }),
      ],
    }),
  ];

  for (const p of pages) {
    if (isMultiPage) {
      children.push(
        new Paragraph({
          text: `第 ${p.pageNumber} 页`,
          heading: HeadingLevel.HEADING_2,
        })
      );
    }
    const paraLines = (p.text || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (paraLines.length === 0) {
      children.push(new Paragraph({ text: '(未识别到文字)' }));
    } else {
      for (const line of paraLines) {
        children.push(new Paragraph({ text: line }));
      }
    }
  }

  const doc = new Document({ sections: [{ children }] });
  const buf = await Packer.toBuffer(doc);
  await fs.writeFile(outputPath, buf);

  return {
    outputPath,
    engineUsed,
    metadata: {
      chars: plainJoined.length,
      pages: pages.length,
      format: 'DOCX',
    },
    textPreview: plainJoined.slice(0, 12000),
    commandSummary: `ocr (${languageUsed}) -> docx (${plainJoined.length} chars)`,
  };
}

export async function ocrImageToDocument(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<OcrConvertResult> {
  onProgress?.(20, `正在预处理 ${sourceFormat.toUpperCase()} 图像以提升离线 OCR 精度`);
  const source = await normalizeInputForSharp(inputPath, sourceFormat, tempDir);
  try {
    // Scanners and fax machines store whole documents in one TIFF
    const totalPages = sourceFormat === 'tiff' ? ((await sharp(source.path).metadata()).pages ?? 1) : 1;
    const pageCount = Math.min(totalPages, MAX_OCR_PAGES);
    const pages: Array<{ pageNumber: number; text: string }> = [];
    let last: OcrRecognizeResult | undefined;
    for (let i = 0; i < pageCount; i++) {
      const pageNote = pageCount > 1 ? `第 ${i + 1}/${pageCount} 页，` : '';
      onProgress?.(25 + Math.round((i / pageCount) * 60), `${pageNote}正在调用本地离线 OCR 识别引擎...`);
      last = await recognizeImageFile(source.path, tempDir, options.ocrLanguage || 'auto', signal, i);
      pages.push({ pageNumber: i + 1, text: last.text });
    }
    const chars = pages.reduce((sum, p) => sum + p.text.length, 0);
    onProgress?.(85, `已识别 ${chars} 个字符，正在生成 ${targetFormat.toUpperCase()} 文档`);
    const result = await writeOcrOutputDocument(pages, targetFormat, outputPath, last!.engineUsed, last!.languageUsed);
    result.warnings = ocrWarnings(pages, totalPages, last!.warnings);
    onProgress?.(100, `离线 OCR 完成 (${chars} 字符)`);
    return result;
  } finally {
    if (source.cleanup) await fs.unlink(source.cleanup).catch(() => {});
  }
}

/** Everything a reader of the result should know: pages left out, languages missing, nothing found. */
export function ocrWarnings(pages: Array<{ text: string }>, totalPages: number, fromEngine: string[]): string[] {
  const warnings = [...fromEngine];
  if (pages.every((p) => !p.text)) warnings.unshift('没有识别到任何文字，请确认图片清晰、方向正确，并选对了识别语言');
  if (pages.length < totalPages) {
    warnings.push(`只识别了前 ${pages.length} 页，共有 ${totalPages} 页；其余页请拆分后再识别`);
  }
  return warnings;
}
