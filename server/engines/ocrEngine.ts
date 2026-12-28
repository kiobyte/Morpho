import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import type { ConversionOptions, FileMetadata, OcrLanguage } from '../../shared/types.js';
import { normalizeInputForSharp } from './imageEngine.js';
import { Detection } from './detection.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { chooseOcrLanguage, joinEastAsianText } from './ocrLanguage.js';
import { prepareOcrTiles } from './ocrTiles.js';
import { textLanguage } from './textLanguage.js';
import { countLines, startOf } from './textDecoding.js';

export type OcrEngineKind = 'windows-ocr' | 'tesseract' | 'none';

export interface OcrCapabilities {
  available: boolean;
  engine: OcrEngineKind;
  languages: string[];
  /** The recognizer Windows itself would pick for this user. */
  defaultLanguage?: string;
  nativeIssue?: string;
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
  blank?: boolean;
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

const winOcrProgram = path.join(__dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'), 'win-ocr.exe');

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
    let error: Error | undefined;
    let expired = false;
    let force: NodeJS.Timeout | undefined;
    const stop = () => {
      if (force) return;
      if (proc.kill('SIGTERM')) force = setTimeout(() => proc.kill('SIGKILL'), 300);
    };
    const timer = setTimeout(() => {
      expired = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });

    // One JSON line can span multiple pipe reads, including in the middle of a UTF-8 character.
    proc.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    proc.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    proc.on('error', (err) => { error = err; });
    proc.once('close', (code) => {
      clearTimeout(timer);
      clearTimeout(force);
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new ConversionCancelledError());
      else if (error) reject(error);
      else if (expired) resolve({ code: -1, stdout: '', stderr: `OCR timeout (${timeoutMs}ms)` });
      else resolve({ code, stdout, stderr });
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

class NativeOcrError extends Error {}

/** A single UTF-8 JSON reply and a successful process exit are both part of the protocol. */
export function decodeNativeOcr(code: number | null, stdout: string, probe: boolean): WinOcrReply {
  if (code === -1) throw new NativeOcrError('Windows 文字识别超时');
  if (code !== 0) throw new NativeOcrError(`Windows 文字识别程序异常退出 (exit ${code})`);
  let reply: WinOcrReply;
  try {
    reply = JSON.parse(stdout.trim());
  } catch (error) {
    throw new NativeOcrError('Windows 原生 OCR 未返回有效结果', { cause: error });
  }
  if (reply?.ok !== true || (probe
    ? !Array.isArray(reply.languages) || !reply.languages.every(l => typeof l === 'string' && l.length > 0)
    : typeof reply.text !== 'string' && !(Array.isArray(reply.lines) && reply.lines.every(l => typeof l === 'string')))) {
    throw new NativeOcrError('Windows 原生 OCR 未返回有效结果');
  }
  return reply;
}

async function runWinOcr(args: string[], signal?: AbortSignal, timeoutMs?: number): Promise<WinOcrReply> {
  const res = await runSubprocess(winOcrProgram, args, signal, timeoutMs);
  return decodeNativeOcr(res.code, res.stdout, args[0] === 'probe');
}

async function probeWindowsNativeOcr(): Promise<OcrCapabilities> {
  if (!existsSync(winOcrProgram)) throw new NativeOcrError('缺少 Windows 文字识别程序，请修复安装');
  const reply = await runWinOcr(['probe'], undefined, 12000);
  const languages = reply.languages!;
  if (languages.length === 0) throw new NativeOcrError('Windows 尚未安装文字识别语言包');
  return {
    available: true,
    engine: 'windows-ocr',
    languages,
    defaultLanguage: reply.defaultLanguage || undefined,
    maxDimension: reply.maxDimension || WINDOWS_MIN_MAX_DIMENSION,
  };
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

  let nativeIssue: string | undefined;
  if (process.platform === 'win32') {
    try {
      return await probeWindowsNativeOcr();
    } catch (error) {
      nativeIssue = error instanceof NativeOcrError ? error.message : '无法启动 Windows 文字识别程序，请检查权限';
    }
  }
  const tess = await probeTesseractOcr();
  return {
    nativeIssue,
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
      if (caps.nativeIssue) throw new NativeOcrError(caps.nativeIssue);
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
    const reply = await runWinOcr(['recognize', tilePath, code], signal, 60000);
    return reply.text ?? (reply.lines ?? []).join('\n');
  }
  const res = await runSubprocess('tesseract', [tilePath, 'stdout', '-l', code, '--psm', '3'], signal, 60000);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `Tesseract OCR 执行失败 (exit ${res.code})`);
  return res.stdout.replace(/\r\n/g, '\n').replace(/\f/g, '\n');
}

/** Pass a zero-based page number for a multipage image to distinguish blank from unread pages. */
export async function recognizeImageFile(
  imagePath: string,
  tempDir: string,
  language: OcrLanguage = 'auto',
  signal?: AbortSignal,
  page?: number
): Promise<OcrRecognizeResult> {
  const { caps, code, warning } = await resolveRecognizer(language);
  const tempFiles: string[] = [];
  try {
    const texts: string[] = [];
    const { whole, tiles } = await prepareOcrTiles(imagePath, page ?? 0, caps.maxDimension, tempDir, tempFiles);
    for (const tile of tiles) {
      if (signal?.aborted) throw new ConversionCancelledError();
      const text = joinEastAsianText(await recognizeTile(tile, caps.engine, code, signal)).trim();
      if (text) texts.push(text);
    }
    const text = texts.join('\n');
    // Check the whole flattened 8-bit page used for OCR, including when the source
    // is 16-bit or the recognizer needed several tiles. Ignore near-white scanner noise.
    const blank = page !== undefined && !text &&
      (await sharp(whole).stats()).channels.every((channel) => channel.max - channel.min < 24);
    return {
      text,
      blank,
      lines: text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
      engineUsed: caps.engine === 'windows-ocr' ? 'Windows.Media.Ocr (Native Offline)' : `Tesseract OCR (${code})`,
      languageUsed: code,
      warnings: [caps.nativeIssue, warning].filter((w): w is string => Boolean(w)),
    };
  } finally {
    await Promise.all(tempFiles.map((file) => fs.unlink(file).catch(() => {})));
  }
}

/** Headings between pages are in the language of the text. Nothing else is added to what was on the pages. */
const pageHeading = (language: ReturnType<typeof textLanguage>, page: number): string =>
  language === 'zh' ? `第 ${page} 页` : language === 'ja' ? `${page} ページ` : language === 'ko' ? `${page}페이지` : `Page ${page}`;

export async function writeOcrOutputDocument(
  pages: Array<{ pageNumber: number; text: string }>,
  targetFormat: string,
  outputPath: string,
  engineUsed: string,
  languageUsed: string
): Promise<OcrConvertResult> {
  const isMultiPage = pages.length > 1;
  const language = textLanguage(pages.map((p) => p.text).join('\n'));
  const joined = (heading: (title: string) => string): string =>
    (isMultiPage ? pages.map((p) => `${heading(pageHeading(language, p.pageNumber))}${p.text}`).join('\n\n') : (pages[0]?.text ?? '')).trim();
  const chars = pages.reduce((sum, p) => sum + p.text.length, 0);

  if (targetFormat === 'txt' || targetFormat === 'md') {
    const text = targetFormat === 'txt' ? joined((title) => `--- ${title} ---\n`) : `${joined((title) => `## ${title}\n\n`)}\n`;
    await fs.writeFile(outputPath, text, 'utf-8');
    return {
      outputPath,
      engineUsed,
      metadata: {
        chars: text.length,
        lines: text.trim() ? countLines(text.trimEnd()) : 0,
        pages: pages.length,
        format: targetFormat.toUpperCase(),
      },
      textPreview: startOf(text, 12_000),
      commandSummary: `ocr (${languageUsed}) -> ${targetFormat} (${chars} chars)`,
    };
  }

  // DOCX output
  const children = pages.flatMap((p) => [
    ...(isMultiPage ? [new Paragraph({ text: pageHeading(language, p.pageNumber), heading: HeadingLevel.HEADING_2 })] : []),
    ...p.text
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => new Paragraph({ text: line })),
  ]);

  const doc = new Document({ sections: [{ children }] });
  const buf = await Packer.toBuffer(doc);
  await fs.writeFile(outputPath, buf);

  return {
    outputPath,
    engineUsed,
    metadata: { chars, pages: pages.length, format: 'DOCX' },
    textPreview: startOf(joined((title) => `${title}\n`), 12_000),
    commandSummary: `ocr (${languageUsed}) -> docx (${chars} chars)`,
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
  onProgress?.(20, '正在准备图片');
  const source = await normalizeInputForSharp(inputPath, sourceFormat, tempDir);
  try {
    // Scanners and fax machines store whole documents in one TIFF
    const totalPages = sourceFormat === 'tiff' ? ((await sharp(source.path).metadata()).pages ?? 1) : 1;
    const pageCount = Math.min(totalPages, MAX_OCR_PAGES);
    const pages: Array<{ pageNumber: number; text: string; blank?: boolean }> = [];
    let last: OcrRecognizeResult | undefined;
    const warnings = new Set<string>();
    for (let i = 0; i < pageCount; i++) {
      onProgress?.(25 + Math.round((i / pageCount) * 60), pageCount > 1 ? `正在识别第 ${i + 1}/${pageCount} 页的文字` : '正在识别文字');
      last = await recognizeImageFile(source.path, tempDir, options.ocrLanguage || 'auto', signal, pageCount > 1 ? i : undefined);
      for (const warning of last.warnings) warnings.add(warning);
      pages.push({ pageNumber: i + 1, text: last.text, blank: last.blank });
    }
    const chars = pages.reduce((sum, p) => sum + p.text.length, 0);
    onProgress?.(85, `认出 ${chars} 个字，正在写成 ${targetFormat.toUpperCase()}`);
    const result = await writeOcrOutputDocument(pages, targetFormat, outputPath, last!.engineUsed, last!.languageUsed);
    result.warnings = ocrWarnings(pages, totalPages, [...warnings]);
    onProgress?.(100, `离线 OCR 完成 (${chars} 字符)`);
    return result;
  } finally {
    if (source.cleanup) await fs.unlink(source.cleanup).catch(() => {});
  }
}

/** Which pages, in few words: 2、5-9 */
export function pageList(indexes: number[]): string {
  const ranges: Array<[number, number]> = [];
  for (const index of indexes) {
    const range = ranges.at(-1);
    if (range && range[1] === index - 1) range[1] = index;
    else ranges.push([index, index]);
  }
  const listed = ranges.slice(0, 8).map(([from, to]) => (from === to ? `${from + 1}` : `${from + 1}-${to + 1}`));
  return `${listed.join('、')}${ranges.length > listed.length ? '…' : ''}`;
}

export const unreadPages = (indexes: number[]): string => `有 ${indexes.length} 页是图片，没有识别到文字：第 ${pageList(indexes)} 页`;

/** Everything a reader of the result should know: pages left out, languages missing, nothing found. */
export function ocrWarnings(pages: Array<{ text: string; blank?: boolean }>, totalPages: number, fromEngine: string[]): string[] {
  const warnings = [...fromEngine];
  if (pages.every((p) => !p.text)) {
    warnings.unshift('没有识别到任何文字，请确认图片清晰、方向正确，并选对了识别语言');
  } else {
    const unread = pages.flatMap((page, i) => !page.text && !page.blank ? [i] : []);
    if (unread.length) warnings.push(unreadPages(unread));
  }
  if (pages.length < totalPages) {
    warnings.push(`只识别了前 ${pages.length} 页，共有 ${totalPages} 页；其余页请拆分后再识别`);
  }
  return warnings;
}
