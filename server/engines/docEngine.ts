import { conversionNote } from '../../shared/conversionNotes.js';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ChildProcess, spawn } from 'node:child_process';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { nanoid } from 'nanoid';
import { marked } from 'marked';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import JSZip from 'jszip';
import sharp from 'sharp';
import type { ArchiveEntryInfo, ConversionOptions, FileMetadata } from '../../shared/types.js';
import { zipDate } from './archiveEngine.js';
import { FORMAT_BY_ID } from '../registry/formats.js';
import { ConversionCancelledError, runFfmpeg } from './mediaEngine.js';
import {
  detectOcrCapabilities,
  MAX_OCR_PAGES,
  ocrWarnings,
  pageList,
  unreadPages,
  type OcrRecognizeResult,
  recognizeImageFile,
  writeOcrOutputDocument,
} from './ocrEngine.js';
import { PdfiumDocument, withPdfDocument, type RenderedPdfPage } from './pdfiumEngine.js';
import {
  convertOfficeViaLibreOffice,
  detectLibreOffice,
  LibreOfficeTimeoutError,
} from './officeLocator.js';
import { buildDocxFromHtml, buildDocxFromText } from './docxBuilder.js';
import { assertSoundDocx, prepareDocxWithoutLibreOffice } from './docxLayout.js';
import { embedLocalFiles } from './documentPictures.js';
import { readEbook } from './ebook.js';
import { htmlToMarkdown, htmlToPlainText } from './htmlText.js';
import { fitTablesOf, PAPER, printLook } from './printLayout.js';
import { rtfToPlainText } from './rtfText.js';
import { formatSubtitles, parseSubtitles, stripSubtitleMarkup } from './subtitles.js';
import { htmlOpening } from './textLanguage.js';
import { countLines, readTextFile, startOf, withBom } from './textDecoding.js';
import { removeFileWhenFree } from './safeFiles.js';

export interface DocConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
  /** Set when the artifact is not in the requested target format (e.g. one image per PDF page inside a ZIP). */
  outputFormat?: string;
  archiveEntries?: ArchiveEntryInfo[];
}

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

const CJK_FONT_CANDIDATES = [
  'C:\\Windows\\Fonts\\msyh.ttc',
  'C:\\Windows\\Fonts\\Deng.ttf',
  'C:\\Windows\\Fonts\\simhei.ttf',
  'C:\\Windows\\Fonts\\simsun.ttc',
  'C:\\Windows\\Fonts\\arial.ttf',
  '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
  '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
  '/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf',
  '/System/Library/Fonts/PingFang.ttc',
  '/System/Library/Fonts/STHeiti Medium.ttc',
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
];

export function findHeadlessBrowser(): string | null {
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  return null;
}

/** Test hook for simulating missing or custom headless Chromium installations. */
export const headlessBrowser = { find: findHeadlessBrowser };

/** Upper bound for browser-based HTML-to-PDF layout before terminating a hung renderer. */
export const documentPrintTimeout = { ms: 90_000 };

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const PAGE_MARGIN_X = 61; // 16 mm in px

function wrapStyledHtml(
  bodyHtml: string,
  title: string,
  theme: ConversionOptions['pdfTheme'] = 'swiss',
  pageSize: ConversionOptions['pageSize'] = 'A4'
): string {
  const cssPageSize = pageSize === 'Letter' ? 'Letter' : 'A4';
  const palette = { bg: '#ffffff', ...printLook(theme) };
  const { width, height } = PAPER[cssPageSize];
  const room = { portrait: width - 2 * PAGE_MARGIN_X - 2 * 40, landscape: height - 2 * PAGE_MARGIN_X - 2 * 40 };
  const body = fitTablesOf(disableMetaDirectives(bodyHtml), room, 13, 24, theme === 'mono');

  return `<!doctype html>
${htmlOpening(bodyHtml)}
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none'" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: ${cssPageSize}; margin: 18mm 16mm; }
  @page wide { size: ${cssPageSize} landscape; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 36px 40px;
    background: ${palette.bg};
    color: ${palette.fg};
    font-family: ${palette.font};
    font-size: 14px;
    line-height: 1.7;
    max-width: 820px;
    overflow-wrap: break-word;
  }
  img, svg, video { max-width: 100%; height: auto; }
  h1, h2, h3, h4 {
    color: ${palette.fg};
    line-height: 1.25;
    margin-top: 1.6em;
    margin-bottom: 0.6em;
    letter-spacing: -0.02em;
  }
  h1 {
    font-size: 26px;
    margin-top: 0;
    padding-bottom: 10px;
    border-bottom: 2px solid ${palette.accent};
  }
  h2 { font-size: 19px; }
  h3 { font-size: 16px; }
  p { margin: 0 0 12px; }
  code {
    background: ${palette.codeBg};
    padding: 2px 6px;
    border-radius: 4px;
    font-family: "JetBrains Mono", "Consolas", monospace;
    font-size: 0.9em;
  }
  pre {
    background: #14171c;
    color: #f1f3f6;
    padding: 14px 16px;
    border-radius: 8px;
    overflow-x: auto;
    font-family: "JetBrains Mono", "Consolas", monospace;
    font-size: 12.5px;
    line-height: 1.55;
  }
  pre code { background: transparent; color: inherit; padding: 0; }
  @media print {
    pre, code { white-space: pre-wrap; overflow-wrap: anywhere; }
    h1, h2, h3, h4 { break-after: avoid; }
    tr, img, svg { break-inside: avoid; }
  }
  blockquote {
    margin: 16px 0;
    padding: 10px 16px;
    border-left: 3px solid ${palette.accent};
    background: ${palette.codeBg};
    color: #424a56;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    margin: 16px 0;
    font-size: calc(13px * var(--fit, 1));
  }
  th {
    text-align: left;
    background: #f0f2f5;
    border-bottom: 2px solid #14171c;
    padding: calc(9px * var(--fit, 1)) calc(12px * var(--fit, 1));
    font-weight: 600;
  }
  td {
    border-bottom: 1px solid #dfe3ea;
    padding: calc(8px * var(--fit, 1)) calc(12px * var(--fit, 1));
  }
  ul, ol { padding-left: 22px; margin: 0 0 12px; }
  li { margin-bottom: 4px; }
  hr { border: none; border-top: 1px solid #dfe3ea; margin: 24px 0; }
  math { font-family: "Cambria Math", "STIX Two Math", "Latin Modern Math", "DejaVu Math TeX Gyre", "Noto Sans Math", serif; font-size: 1.05em; }
  .docx-math-block { display: block; text-align: center; margin: 12px 0; }
  .docx-textbox { border: 1px solid #cbd5e1; background: #f8fafc; border-radius: 6px; padding: 10px 14px; margin: 12px 0; }
  .docx-chart { margin: 16px 0; text-align: center; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

/** In HTML the first of two equal attributes wins, so this turns off <meta http-equiv="refresh"> however it is spelled. */
function disableMetaDirectives(html: string): string {
  return html.replace(/<meta(?=[\s/>])/gi, '<meta http-equiv="x-disabled"');
}

/**
 * Where scripts are switched off altogether, "please turn on JavaScript" would show up in the PDF. Browsers read <noframes>
 * just as they read <noscript> while scripts are on: as text that is never shown.
 */
function hideNoscript(html: string): string {
  return html.replace(/<(\/?)noscript(?=[\s/>])/gi, '<$1noframes');
}

/** The policy comes before anything the document says, so no markup in it can get around the policy. */
function restrictHtmlForPrinting(html: string, pageSize: ConversionOptions['pageSize']): string {
  const doctype =
    html.match(/^\s*(?:<\?xml[^>]*>\s*)?<!doctype[^>]*>/i)?.[0] ??
    (/<(?:html|head|body)\b/i.test(html) ? '' : '<!doctype html>');
  const rest = html.startsWith(doctype) ? html.slice(doctype.length) : html;
  return (
    `${doctype}<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:" />` +
    `<style>@page { size: ${pageSize === 'Letter' ? 'Letter' : 'A4'}; } img { max-width: 100%; object-fit: contain; } iframe, object, embed { display: none !important; }</style>\n` +
    hideNoscript(disableMetaDirectives(rest))
  );
}

/** Conversions are offline: every address, this computer included, leads to a proxy that does not exist. */
const OFFLINE_BROWSER_ARGS = [
  '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--no-first-run',
];

async function assertValidPdf(filePath: string, fullParse = true): Promise<void> {
  const bytes = await fs.readFile(filePath);
  if (bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('浏览器未生成有效的 PDF 文件');
  }
  if (!fullParse) return;
  if (!bytes.subarray(-1024).includes('%%EOF')) {
    throw new Error('浏览器未生成有效的 PDF 文件');
  }
  try {
    await withPdfDocument(bytes, (doc) => {
      if (doc.pageCount < 1) throw new Error('empty');
      for (let i = 0; i < doc.pageCount; i++) {
        const size = doc.getPageSize(i);
        if (!(size.width > 0 && size.height > 0)) throw new Error('invalid page');
      }
    });
  } catch (cause) {
    throw new Error('浏览器未生成有效的 PDF 文件', { cause });
  }
}

function stopBrowser(proc: ReturnType<typeof spawn>): void {
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => proc.kill());
      return;
    }
    const isRealChild = proc instanceof ChildProcess;
    if (isRealChild && proc.pid) {
      const pid = proc.pid;
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {}
      setTimeout(() => {
        if (proc.exitCode != null || proc.signalCode != null) return;
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {}
        try {
          proc.kill('SIGKILL');
        } catch {}
      }, 300).unref();
    }
    if (proc.exitCode == null && proc.signalCode == null) proc.kill('SIGTERM');
  } catch {}
}

function printWithBrowser(
  browserPath: string,
  extraArgs: string[],
  pageUrl: string,
  outputPath: string,
  signal?: AbortSignal,
  timeoutMs = documentPrintTimeout.ms
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--disable-extensions',
      ...OFFLINE_BROWSER_ARGS,
      ...extraArgs,
      '--run-all-compositor-stages-before-draw',
      `--print-to-pdf=${outputPath}`,
      '--no-pdf-header-footer',
      pageUrl,
    ];
    const proc = spawn(browserPath, args, { windowsHide: true, detached: process.platform !== 'win32' });
    let errOut = '';
    let settled = false;
    let aborted = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      stopBrowser(proc);
      void fs.unlink(outputPath).catch(() => {});
      finish(() => reject(Object.assign(new Error('文档排版超时，文件可能过大或样式过于复杂'), { code: 'PRINT_TIMEOUT' })));
    }, timeoutMs);
    const onAbort = () => {
      aborted = true;
      stopBrowser(proc);
      void fs.unlink(outputPath).catch(() => {});
      finish(() => reject(new ConversionCancelledError()));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    proc.stderr.on('data', (d) => (errOut += d.toString()));
    proc.on('error', (err) => {
      finish(() => {
        if (aborted) reject(new ConversionCancelledError());
        else reject(err);
      });
    });
    proc.on('close', (code) => {
      finish(() => {
        if (aborted || signal?.aborted) reject(new ConversionCancelledError());
        else if (code === 0 && existsSync(outputPath)) resolve();
        else reject(new Error(errOut || `Chrome PDF exit ${code}`));
      });
    });
  });
}

/** `tagged` tells screen readers what is a heading or a table. In long tables it makes up nearly all of the file. */
export type DocumentPrinter = (pageUrl: string, outputPath: string, signal?: AbortSignal, tagged?: boolean) => Promise<void>;
let ownPrinter: DocumentPrinter | undefined;

/** The app prints with its own browser. The command line has none, and uses the Chrome or Edge of the computer. */
export function configureDocumentPrinter(printer: DocumentPrinter | undefined): void {
  ownPrinter = printer;
}

export const documentPrinter = (): DocumentPrinter | undefined => ownPrinter;

function pushUnique(list: string[] | undefined, message: string): void {
  if (list && !list.includes(message)) list.push(message);
}

export async function renderHtmlToPdf(
  htmlContent: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  signal?: AbortSignal,
  { tagged = true, warnings }: { tagged?: boolean; warnings?: string[] } = {}
): Promise<string> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const own = ownPrinter;
  const browserPath = headlessBrowser.find();
  const hadBrowser = Boolean(own || browserPath);
  if (hadBrowser) {
    const tmpHtml = path.join(tempDir, `print-${Date.now()}-${nanoid(6)}.html`);
    // The BOM outranks a <meta charset> left over from a document in another encoding
    await fs.writeFile(tmpHtml, withBom(restrictHtmlForPrinting(htmlContent, options.pageSize)), 'utf-8');
    const pageUrl = pathToFileURL(tmpHtml).toString();
    // Chrome's sandbox does not work for root, nor on Linux systems that forbid user namespaces
    const sandboxModes = process.platform !== 'linux' ? [[]] : process.getuid?.() === 0 ? [['--no-sandbox']] : [[], ['--no-sandbox']];
    const ways: Array<{ engine: string; fullParse: boolean; print: () => Promise<void> }> = [];
    // A page can crash, for want of memory for example. It gets another chance before the browser of the computer does
    if (own) for (let i = 0; i < 2; i++) ways.push({ engine: 'Chromium PDF', fullParse: false, print: () => own(pageUrl, outputPath, signal, tagged) });
    if (browserPath) {
      for (const sandbox of sandboxModes) {
        const mode = tagged ? sandbox : [...sandbox, '--disable-pdf-tagging'];
        ways.push({
          engine: 'Chromium Headless PDF',
          fullParse: true,
          print: () => printWithBrowser(browserPath, mode, pageUrl, outputPath, signal),
        });
      }
    }
    let pagesGone = 0;
    try {
      for (const { engine, fullParse, print } of ways) {
        try {
          await print();
          await assertValidPdf(outputPath, fullParse);
          return engine;
        } catch (err) {
          await fs.unlink(outputPath).catch(() => {});
          if (signal?.aborted || err instanceof ConversionCancelledError) throw new ConversionCancelledError();
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'PRINT_TIMEOUT') {
            throw new Error('文档排版超时，文件可能过大或样式过于复杂。可以把它分成几份再转', { cause: err });
          }
          // Two pages in a row are gone: the document needs more memory than there is, in any other browser as well
          if (code === 'PAGE_GONE' && ++pagesGone === 2) {
            throw new Error('这份文件太大或太复杂，内存不够，没法排成 PDF。可以把它分成几份再转');
          }
          // Fall through to the next way, then to pdf-lib
        }
      }
    } finally {
      await fs.unlink(tmpHtml).catch(() => {});
    }
  }

  // Pure Node fallback with pdf-lib + system CJK font (with accurate line wrapping)
  pushUnique(
    warnings,
    hadBrowser
      ? '浏览器排版失败，已降级为纯文本 PDF（无版式和图片）'
      : '没有找到能排版的浏览器（Chrome 或 Edge），PDF 里只有文字，没有版式和图片'
  );
  const plainText = htmlToPlainText(htmlContent, 72);
  const hasCjk = /[\u3000-\u9fff\uf900-\ufaff\uac00-\ud7a3]/.test(plainText);
  const pdfDoc = await PDFDocument.create();
  interface FontFaceLike {
    postscriptName?: string;
    directory?: { tables?: Record<string, unknown> };
    hasGlyphForCodePoint?: (cp: number) => boolean;
  }
  const hasTrueTypeGlyf = (face: FontFaceLike | undefined): boolean =>
    Boolean(face?.directory?.tables && 'glyf' in face.directory.tables && !('CFF ' in face.directory.tables));
  const supportsCjk = (face: FontFaceLike | undefined): boolean =>
    Boolean(face && typeof face.hasGlyphForCodePoint === 'function' && face.hasGlyphForCodePoint(0x4e2d));
  let requireCjkGlyph = false;
  const unwrappedFontkit = {
    create(buffer: Uint8Array, postscriptName?: string) {
      const created = fontkit.create(buffer as Buffer, postscriptName) as unknown as FontFaceLike & {
        fonts?: FontFaceLike[];
      };
      let face: FontFaceLike | undefined = created;
      if (created && Array.isArray(created.fonts) && created.fonts.length > 0) {
        const ttfFaces = created.fonts.filter(hasTrueTypeGlyf);
        const cjkTtfFaces = requireCjkGlyph ? ttfFaces.filter(supportsCjk) : ttfFaces;
        const pool = cjkTtfFaces.length > 0 ? cjkTtfFaces : ttfFaces.length > 0 ? ttfFaces : created.fonts;
        face =
          pool.find((f) =>
            /(?:CJKsc|Hans|WenQuanYi|YaHei|PingFang|SimSun|SimHei|DengXian|(?:^|[^A-Za-z])(?:SC|CN)(?:$|[^A-Za-z]))/.test(
              f.postscriptName ?? ''
            )
          ) ?? pool[0];
      }
      // pdf-lib + fontkit cannot visibly draw CID CFF outlines and can throw uncaught RangeError inside CFFSubset.encode
      if (!hasTrueTypeGlyf(face)) {
        throw new Error('Font lacks TrueType glyf outlines');
      }
      if (requireCjkGlyph && !supportsCjk(face)) {
        throw new Error('Font lacks CJK glyphs');
      }
      return face;
    },
  };
  pdfDoc.registerFontkit(unwrappedFontkit as unknown as typeof fontkit);

  const tryEmbedSystemFont = async (needCjk: boolean) => {
    requireCjkGlyph = needCjk;
    for (const fontPath of CJK_FONT_CANDIDATES) {
      if (!existsSync(fontPath)) continue;
      try {
        const bytes = await fs.readFile(fontPath);
        const embedded = await pdfDoc.embedFont(bytes, { subset: true });
        embedded.widthOfTextAtSize(needCjk ? `${String.fromCodePoint(0x4e2d)}A` : 'A', 11);
        return embedded;
      } catch {
        // Skip damaged, CFF-only, non-CJK (when needCjk), or incompatible system fonts
      }
    }
    return undefined;
  };

  let font;
  if (plainText.trim().length > 0) {
    if (hasCjk) {
      font = await tryEmbedSystemFont(true);
      if (!font) {
        pushUnique(
          warnings,
          '本机未找到可用的 TrueType 中文字体，降级生成的纯文本 PDF 中中文字符可能无法显示；安装浏览器或 LibreOffice 可完整排版'
        );
        font = await tryEmbedSystemFont(false);
      }
    } else {
      font = await tryEmbedSystemFont(false);
    }
  }
  if (!font) {
    const { StandardFonts } = await import('pdf-lib');
    font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  }

  const pageDims: [number, number] = options.pageSize === 'Letter' ? [612, 792] : [595.28, 841.89];
  const [pageW, pageH] = pageDims;
  const margin = 48;
  const maxWidth = pageW - margin * 2;
  const fontSize = 11;
  const lineHeight = 16;

  const charWidths = new Map<string, { char: string; width: number }>();
  const fallbackWidth = font.widthOfTextAtSize('?', fontSize);
  const measureChar = (ch: string): { char: string; width: number } => {
    const cached = charWidths.get(ch);
    if (cached) return cached;
    try {
      const width = font.widthOfTextAtSize(ch, fontSize);
      const entry = { char: ch, width };
      charWidths.set(ch, entry);
      return entry;
    } catch {
      const entry = { char: '?', width: fallbackWidth };
      charWidths.set(ch, entry);
      return entry;
    }
  };
  const wrapLine = (text: string): string[] => {
    const clean = text.replace(/\t/g, '  ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
    if (!clean.trim()) return [''];
    const wrapped: string[] = [];
    let current = '';
    let width = 0;
    for (const ch of clean) {
      const { char, width: chWidth } = measureChar(ch);
      if (width + chWidth > maxWidth && current.length > 0) {
        wrapped.push(current);
        current = '';
        width = 0;
      }
      current += char;
      width += chWidth;
    }
    if (current) wrapped.push(current);
    return wrapped;
  };

  let page = pdfDoc.addPage(pageDims);
  let y = pageH - margin;

  let lineCount = 0;
  for (const rawLine of plainText.split(/\r?\n/)) {
    if (++lineCount % 200 === 0) {
      await nextTurn(); // the app goes on meanwhile
      if (signal?.aborted) throw new ConversionCancelledError();
    }
    const visualLines = wrapLine(rawLine);
    for (const vLine of visualLines) {
      if (y < margin + lineHeight) {
        page = pdfDoc.addPage(pageDims);
        y = pageH - margin;
      }
      if (vLine.trim().length > 0) {
        page.drawText(vLine, {
          x: margin,
          y,
          size: fontSize,
          font,
          color: rgb(0.08, 0.09, 0.11),
        });
      }
      y -= lineHeight;
    }
  }

  const pdfBytes = await pdfDoc.save();
  await fs.writeFile(outputPath, pdfBytes);
  return 'pdf-lib + System Font';
}

/** Documents up to this many pages are stitched into one long image unless the user picks another mode. */
const AUTO_STITCH_MAX_PAGES = 8;
const PDF_RASTER_SCALE = 2.0; // 144 DPI
const STITCH_GAP = 24;

/** Longest edge each encoder can represent, and the total pixel count sharp agrees to process. */
const MAX_IMAGE_EDGE: Record<string, number> = { jpg: 65_535, webp: 16_383, avif: 16_384 };
const MAX_STITCH_PIXELS = 268_000_000;

function stitchedSize(sizes: Array<{ width: number; height: number }>): { width: number; height: number } {
  return {
    width: Math.max(...sizes.map((s) => s.width)),
    height: sizes.reduce((sum, s) => sum + s.height, 0) + STITCH_GAP * (sizes.length - 1),
  };
}

function fitsInOneImage(size: { width: number; height: number }, targetFormat: string): boolean {
  const edge = MAX_IMAGE_EDGE[targetFormat] ?? Number.MAX_SAFE_INTEGER;
  return size.width <= edge && size.height <= edge && size.width * size.height <= MAX_STITCH_PIXELS;
}

async function encodeRasterPage(
  { data, width, height, channels }: RenderedPdfPage,
  targetFormat: string,
  outputPath: string,
  quality: number,
  tempDir: string
): Promise<void> {
  let pipe = sharp(data, { raw: { width, height, channels } });
  if (targetFormat === 'bmp') {
    const tmpPng = path.join(tempDir, `pdf-img-${Date.now()}-${nanoid(6)}.png`);
    try {
      await pipe.png({ compressionLevel: 1 }).toFile(tmpPng);
      await runFfmpeg(['-y', '-i', tmpPng, outputPath]);
    } finally {
      await fs.unlink(tmpPng).catch(() => {});
    }
    return;
  }
  if (targetFormat === 'jpg') pipe = pipe.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true });
  else if (targetFormat === 'webp') pipe = pipe.webp({ quality, effort: 5 });
  else if (targetFormat === 'avif') pipe = pipe.avif({ quality: Math.min(92, quality), effort: 3 });
  else if (targetFormat === 'tiff') pipe = pipe.tiff({ quality, compression: 'lzw' });
  else pipe = pipe.png({ compressionLevel: 7 });
  await pipe.toFile(outputPath);
}

/**
 * Render PDF pages to raster images using PDFium WASM + Sharp.
 *  - 'first': page 1 only
 *  - 'stitch': every page in one long image (rejected when it exceeds what the image format can hold)
 *  - 'pages': one image per page inside a ZIP archive
 * Without an explicit mode, short documents are stitched and longer ones are exported page by page,
 * so no page is ever dropped silently.
 */
async function renderPdfToRasterImage(
  pdfPath: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  documentName: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<DocConvertResult> {
  onProgress?.(20, '正在读取 PDF');
  const quality = Math.min(100, Math.max(10, options.quality ?? 88));
  const bytes = await fs.readFile(pdfPath);

  return withPdfDocument(bytes, async (doc) => {
    const totalPages = doc.pageCount;
    if (totalPages < 1) throw new Error('源 PDF 不包含任何有效页面');

    const sizes = Array.from({ length: totalPages }, (_, i) => {
      const { width, height } = doc.getPageSize(i);
      return {
        width: Math.max(1, Math.round(width * PDF_RASTER_SCALE)),
        height: Math.max(1, Math.round(height * PDF_RASTER_SCALE)),
      };
    });
    const stitched = stitchedSize(sizes);
    const canStitch = fitsInOneImage(stitched, targetFormat);

    let mode = options.pdfPageMode;
    if (!mode) mode = totalPages <= AUTO_STITCH_MAX_PAGES && canStitch ? 'stitch' : 'pages';
    if (totalPages === 1) mode = 'first';
    if (mode === 'stitch' && !canStitch) {
      throw new Error(
        `共 ${totalPages} 页，拼接后的长图 (${stitched.width}×${stitched.height}) 超出 ${targetFormat.toUpperCase()} 的尺寸上限，请改选“每页一张”`
      );
    }

    const reportPage = (i: number, count: number) =>
      onProgress?.(22 + Math.round(((i + 1) / count) * 55), `已画好第 ${i + 1}/${count} 页`);

    if (mode === 'pages') {
      const zip = new JSZip();
      const stem = documentName.replace(/\.[^.]+$/, '') || 'document';
      const ext = FORMAT_BY_ID[targetFormat]?.ext ?? targetFormat;
      const padWidth = Math.max(2, String(totalPages).length);
      const archiveEntries: ArchiveEntryInfo[] = [];
      const pagePath = path.join(tempDir, `pdf-page-${Date.now()}-${nanoid(6)}.${ext}`);
      try {
        for (let i = 0; i < totalPages; i++) {
          if (signal?.aborted) throw new ConversionCancelledError();
          await encodeRasterPage(doc.renderPage(i, PDF_RASTER_SCALE), targetFormat, pagePath, quality, tempDir);
          const encoded = await fs.readFile(pagePath);
          const name = `${stem}_page-${String(i + 1).padStart(padWidth, '0')}.${ext}`;
          zip.file(name, encoded, { date: zipDate(), compression: targetFormat === 'bmp' ? 'DEFLATE' : 'STORE' });
          archiveEntries.push({ name, size: encoded.length, isDir: false });
          reportPage(i, totalPages);
        }
      } finally {
        await fs.unlink(pagePath).catch(() => {});
      }
      onProgress?.(90, `正在把 ${totalPages} 张图片打成 ZIP`);
      await fs.writeFile(outputPath, await zip.generateAsync({ type: 'nodebuffer' }));
      onProgress?.(100, `PDF 已逐页导出为 ${totalPages} 张图像`);
      return {
        outputPath,
        outputFormat: 'zip',
        archiveEntries,
        engineUsed: 'PDFium WASM + Sharp',
        metadata: { pages: totalPages, entries: totalPages, format: 'ZIP' },
        commandSummary: `pdfium render scale=${PDF_RASTER_SCALE}x pages=${totalPages}/${totalPages} -> ${targetFormat} (zip)`,
      };
    }

    const pageCount = mode === 'first' ? 1 : totalPages;
    let picture = doc.renderPage(0, PDF_RASTER_SCALE);
    reportPage(0, pageCount);
    if (pageCount > 1) {
      const { channels } = picture;
      const data = Buffer.alloc(stitched.width * stitched.height * channels, Buffer.from([242, 244, 248]));
      let top = 0;
      for (let i = 0; i < pageCount; i++) {
        if (signal?.aborted) throw new ConversionCancelledError();
        await nextTurn(); // drawing a page holds up everything else
        const page = i === 0 ? picture : doc.renderPage(i, PDF_RASTER_SCALE);
        const left = Math.floor((stitched.width - page.width) / 2);
        for (let y = 0; y < page.height; y++) {
          page.data.copy(data, ((top + y) * stitched.width + left) * channels, y * page.width * channels, (y + 1) * page.width * channels);
        }
        top += page.height + STITCH_GAP;
        reportPage(i, pageCount);
      }
      picture = { data, ...stitched, channels };
    }

    onProgress?.(82, `正在写成 ${targetFormat.toUpperCase()}`);
    await encodeRasterPage(picture, targetFormat, outputPath, quality, tempDir);
    onProgress?.(100, `PDF 页面图像渲染完成 (${pageCount}/${totalPages} 页)`);
    return {
      outputPath,
      engineUsed: 'PDFium WASM + Sharp',
      metadata: { width: picture.width, height: picture.height, pages: pageCount, format: targetFormat.toUpperCase() },
      commandSummary: `pdfium render scale=${PDF_RASTER_SCALE}x pages=${pageCount}/${totalPages} -> ${targetFormat}`,
    };
  });
}

/** Fewer letters than this on a page are a page number or a stamp, not its text. */
const FEW_LETTERS = 16;
const lettersIn = (text: string): number => text.replace(/\s+/g, '').length;

interface PdfPageText {
  text: string;
  /** The page shows something that is not in its text: it was scanned, or its letters were drawn as shapes. */
  isPicture: boolean;
}

/** True when next to nothing is on the page. */
async function isBlankPage(doc: PdfiumDocument, index: number): Promise<boolean> {
  const { data, width, height, channels } = doc.renderPage(index, 0.5, { grayscale: true });
  const { channels: [grey] } = await sharp(data, { raw: { width, height, channels } }).stats();
  return grey.max - grey.min < 24;
}

async function extractPdfText(inputPath: string, signal?: AbortSignal): Promise<PdfPageText[]> {
  return withPdfDocument(await fs.readFile(inputPath), async (doc) => {
    const pages: PdfPageText[] = [];
    let shapes = 0;
    for (let i = 0; i < doc.pageCount; i++) {
      if (signal?.aborted) throw new ConversionCancelledError();
      const text = doc.getPageText(i).trim();
      const letters = lettersIn(text);
      let isPicture = false;
      if (letters < FEW_LETTERS) {
        const content = doc.pictureContent(i);
        shapes += content.shapes;
        // Drawing a page takes long, so it is only done where nothing else tells
        isPicture = content.pictures > 0.3 || (letters === 0 && !(await isBlankPage(doc, i)));
        await nextTurn();
      }
      pages.push({ text, isPicture });
    }
    // Next to no text in the whole document, but plenty is drawn: its letters are shapes
    const letters = pages.reduce((sum, page) => sum + lettersIn(page.text), 0);
    if (letters < FEW_LETTERS && shapes > 40) for (const page of pages) if (page.text) page.isPicture = true;
    return pages;
  });
}

/** Mostly words, as opposed to the scattered signs that are found in a photograph. */
function readsLikeText(text: string): boolean {
  const pieces = text.split(/\s+/).filter(Boolean);
  const inWords = pieces
    .filter((piece) => /[\p{L}\p{N}]{3}/u.test(piece) || /[\u3041-\u9fff\uac00-\ud7a3]{2}/.test(piece))
    .reduce((sum, piece) => sum + piece.length, 0);
  return inWords >= lettersIn(text) * 0.7;
}

/** The typed text of a page is always right. What was read from its picture replaces it only if it says the same and more. */
function withReadText(typed: string, read: string): string {
  const plain = (text: string): string => text.toLowerCase().replace(/[\s\p{P}]+/gu, '');
  if (lettersIn(read) <= lettersIn(typed)) return typed;
  if (plain(read).includes(plain(typed))) return read;
  return readsLikeText(read) ? `${typed}\n\n${read}` : typed;
}

const joinPages = (pages: PdfPageText[]): string =>
  pages
    .map((page) => page.text)
    .filter(Boolean)
    .join('\n\n');

interface ReadPdfPages {
  /** An empty string means the engine ran but found no text on the page. */
  texts: Map<number, string>;
  /** Pages with nothing on them. */
  blank: Set<number>;
  engineUsed: string;
  languageUsed: string;
  warnings: string[];
}

/** Reads some pages of a PDF from their pictures. */
async function recognizePdfPages(
  inputPath: string,
  indexes: number[],
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<ReadPdfPages> {
  const scale = 2.5; // ~180–220 DPI for crisp Chinese/English glyph clarity
  const texts = new Map<number, string>();
  const blank = new Set<number>();
  let last: OcrRecognizeResult | undefined;
  const warnings = new Set<string>();
  await withPdfDocument(await fs.readFile(inputPath), async (doc) => {
    for (const [done, index] of indexes.entries()) {
      if (signal?.aborted) throw new ConversionCancelledError();
      onProgress?.(18 + Math.round(((done + 0.3) / indexes.length) * 70), `正在识别第 ${done + 1}/${indexes.length} 页的文字`);
      const picture = path.join(tempDir, `pdf-ocr-p${index + 1}-${Date.now()}-${nanoid(6)}.png`);
      // A failed render or recognition would leave a hole in an otherwise plausible document.
      const { png } = await doc.renderPagePng(index, scale);
      try {
        await fs.writeFile(picture, png);
        last = await recognizeImageFile(picture, tempDir, options.ocrLanguage || 'auto', signal);
        for (const warning of last.warnings) warnings.add(warning);
        texts.set(index, last.text);
        if (!last.text && (await isBlankPage(doc, index))) blank.add(index);
      } catch (error) {
        // Never replace a page error or cancellation with a secondary cleanup failure.
        // The engine also sweeps stale temporary files.
        await removeFileWhenFree(picture).catch((cleanup: NodeJS.ErrnoException) => {
          console.warn('[Mutabo] Could not remove temporary OCR page', cleanup.code);
        });
        throw error;
      }
      await removeFileWhenFree(picture);
    }
  });
  if (!last) throw new Error('源 PDF 不包含任何有效页面');
  return {
    texts,
    blank,
    engineUsed: `PDFium + ${last.engineUsed}`,
    languageUsed: last.languageUsed,
    warnings: [...warnings],
  };
}

/** Reads every page from its picture. */
async function ocrScannedPdfToDocument(
  inputPath: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<DocConvertResult> {
  const totalPages = await withPdfDocument(await fs.readFile(inputPath), (doc) => doc.pageCount);
  const maxPages = Math.min(totalPages, MAX_OCR_PAGES);
  const indexes = Array.from({ length: maxPages }, (_, i) => i);
  const { texts, blank, engineUsed, languageUsed, warnings } = await recognizePdfPages(inputPath, indexes, options, tempDir, onProgress, signal);
  const pages = indexes.map((i) => ({ pageNumber: i + 1, text: texts.get(i) ?? '', blank: blank.has(i) }));

  onProgress?.(92, `正在写成 ${targetFormat.toUpperCase()}`);
  const written = await writeOcrOutputDocument(pages, targetFormat, outputPath, engineUsed, languageUsed);
  onProgress?.(100, `扫描 PDF 离线 OCR 完成 (${maxPages}/${totalPages} 页)`);
  const note = conversionNote('pdf', targetFormat, 'force');
  written.warnings = ocrWarnings(pages, totalPages, warnings);
  if (note) written.warnings.push(note);
  return written;
}

export async function convertDocument(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal,
  documentName = path.basename(inputPath)
): Promise<DocConvertResult> {
  if (signal?.aborted) throw new ConversionCancelledError();
  onProgress?.(20, `正在读取 ${sourceFormat.toUpperCase()}`);

  // Subtitle family (SRT / VTT / ASS)
  if (sourceFormat === 'srt' || sourceFormat === 'vtt' || sourceFormat === 'ass') {
    const raw = await readTextFile(inputPath);
    const { cues, unreadable } = parseSubtitles(raw, sourceFormat);
    if (cues.length === 0) throw new Error('没有识别到任何字幕，请确认文件内容完整');
    const plainCues = cues.map((c) => ({ ...c, text: stripSubtitleMarkup(c.text) }));
    let outText = '';
    if (targetFormat === 'srt' || targetFormat === 'vtt' || targetFormat === 'ass') {
      outText = formatSubtitles(cues, targetFormat);
    } else if (targetFormat === 'txt') {
      outText = plainCues.map((c) => c.text).join('\n');
    } else if (targetFormat === 'json') {
      outText = JSON.stringify(plainCues, null, 2);
    } else if (targetFormat === 'csv') {
      outText =
        'index,start,end,text\n' +
        plainCues
          .map((c) => `${c.index},${c.start},${c.end},"${c.text.replace(/"/g, '""').replace(/\n/g, ' ')}"`)
          .join('\n');
    } else if (targetFormat === 'html') {
      const rows = plainCues
        .map(
          (c) =>
            `<tr><td>${c.index}</td><td><code>${escapeHtml(c.start)} – ${escapeHtml(c.end)}</code></td><td>${escapeHtml(c.text).replace(/\n/g, '<br/>')}</td></tr>`
        )
        .join('');
      const title = documentName.replace(/\.[^.]+$/, '');
      outText = wrapStyledHtml(`<h1>${escapeHtml(title)}</h1><table><tbody>${rows}</tbody></table>`, title, options.pdfTheme);
    }
    await fs.writeFile(outputPath, targetFormat === 'csv' ? withBom(outText) : outText, 'utf-8');
    onProgress?.(100, `字幕转换完成 (${cues.length} 条时间轴)`);
    return {
      outputPath,
      engineUsed: 'Mutabo Subtitle AST',
      metadata: { records: cues.length, lines: countLines(outText), format: targetFormat.toUpperCase() },
      textPreview: startOf(outText, 10_000),
      warnings: unreadable > 0 ? [`有 ${unreadable} 条字幕的时间码无法识别，已跳过`] : undefined,
      commandSummary: `${sourceFormat} -> ${targetFormat} (${cues.length} cues)`,
    };
  }

  // PDF -> Raster Image directly via PDFium WASM
  if (sourceFormat === 'pdf' && ['png', 'jpg', 'webp', 'avif', 'tiff', 'bmp'].includes(targetFormat)) {
    return renderPdfToRasterImage(inputPath, targetFormat, outputPath, options, tempDir, documentName, onProgress, signal);
  }

  // HTML -> Raster Image via Chromium PDF -> PDFium WASM
  if (sourceFormat === 'html' && ['png', 'jpg', 'webp'].includes(targetFormat)) {
    const rawHtml = await readTextFile(inputPath);
    const tmpPdf = path.join(tempDir, `html-snap-${Date.now()}-${nanoid(6)}.pdf`);
    try {
      const { html, warnings } = await embedLocalFiles(rawHtml, path.dirname(inputPath));
      await renderHtmlToPdf(html, tmpPdf, options, tempDir, signal, { warnings });
      const res = await renderPdfToRasterImage(tmpPdf, targetFormat, outputPath, options, tempDir, documentName, onProgress, signal);
      return { ...res, warnings: [...warnings, ...(res.warnings ?? [])] };
    } finally {
      await fs.unlink(tmpPdf).catch(() => {});
    }
  }

  // Office Suite Bridge (PPTX / DOC / ODT) via headless LibreOffice
  if (sourceFormat === 'pptx' || sourceFormat === 'doc' || sourceFormat === 'odt') {
    onProgress?.(35, `正在用 LibreOffice 读取 ${sourceFormat.toUpperCase()}`);
    if (targetFormat === 'pdf') {
      const engine = await convertOfficeViaLibreOffice(inputPath, 'pdf', outputPath, tempDir, signal);
      onProgress?.(100, `${sourceFormat.toUpperCase()} -> PDF 转换完成`);
      return {
        outputPath,
        engineUsed: engine,
        metadata: { format: 'PDF' },
        commandSummary: `soffice --convert-to pdf (${sourceFormat})`,
      };
    }
    if (targetFormat === 'docx' && sourceFormat !== 'pptx') {
      const engine = await convertOfficeViaLibreOffice(inputPath, 'docx', outputPath, tempDir, signal);
      onProgress?.(100, `${sourceFormat.toUpperCase()} -> DOCX 转换完成`);
      return {
        outputPath,
        engineUsed: engine,
        metadata: { format: 'DOCX' },
        commandSummary: `soffice --convert-to docx (${sourceFormat})`,
      };
    }
    // Text documents go through DOCX, which keeps headings, lists, tables and pictures; a PDF only knows lines of text
    if (sourceFormat !== 'pptx' && ['md', 'html', 'txt', 'json'].includes(targetFormat)) {
      const tmpDocx = path.join(tempDir, `office-${Date.now()}-${nanoid(6)}.docx`);
      try {
        const engine = await convertOfficeViaLibreOffice(inputPath, 'docx', tmpDocx, tempDir, signal);
        const res = await convertDocument(tmpDocx, 'docx', targetFormat, outputPath, options, tempDir, onProgress, signal, documentName);
        return { ...res, engineUsed: `${engine} + ${res.engineUsed}`, commandSummary: `soffice -> docx -> ${targetFormat}` };
      } finally {
        await fs.unlink(tmpDocx).catch(() => {});
      }
    }
    // Chain through intermediate PDF for raster image or presentation text exports
    const tmpPdf = path.join(tempDir, `office-${Date.now()}-${nanoid(6)}.pdf`);
    try {
      const engine = await convertOfficeViaLibreOffice(inputPath, 'pdf', tmpPdf, tempDir, signal);
      if (['png', 'jpg', 'webp'].includes(targetFormat)) {
        const raster = await renderPdfToRasterImage(tmpPdf, targetFormat, outputPath, options, tempDir, documentName, onProgress, signal);
        return {
          ...raster,
          engineUsed: `${engine} + ${raster.engineUsed}`,
        };
      }
      const pages = await extractPdfText(tmpPdf, signal);
      const textOut = joinPages(pages);
      if (targetFormat === 'html') {
        const body = textOut
          .split(/\r?\n\r?\n+/)
          .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br/>')}</p>`)
          .join('\n');
        const fullHtml = wrapStyledHtml(body, documentName, options.pdfTheme);
        await fs.writeFile(outputPath, fullHtml, 'utf-8');
        onProgress?.(100, `${sourceFormat.toUpperCase()} -> HTML 完成`);
        return {
          outputPath,
          engineUsed: `${engine} + PDFium`,
          metadata: { pages: pages.length, chars: textOut.length, format: 'HTML' },
          textPreview: startOf(fullHtml, 10_000),
          commandSummary: `soffice -> pdf -> html`,
        };
      }
      await fs.writeFile(outputPath, textOut, 'utf-8');
      onProgress?.(100, `${sourceFormat.toUpperCase()} 文本提取完成`);
      return {
        outputPath,
        engineUsed: `${engine} + PDFium`,
        metadata: { pages: pages.length, chars: textOut.length, format: targetFormat.toUpperCase() },
        textPreview: startOf(textOut, 10_000),
        commandSummary: `soffice -> pdf -> ${targetFormat}`,
      };
    } finally {
      await fs.unlink(tmpPdf).catch(() => {});
    }
  }

  // Extract normalized intermediate representations: html, md, txt
  let htmlBody = '';
  let mdText = '';
  let plainText = '';
  let pageCount: number | undefined;
  const warnings: string[] = [];
  let styledHtml: string | undefined; // HTML that brings its own look

  if (sourceFormat === 'md') {
    mdText = await readTextFile(inputPath);
    // What some programs note about the file at its top (title, date, tags) is not part of the text
    htmlBody = await marked.parse(mdText.replace(/^---[ \t]*\r?\n(?=[\w-]+[ \t]*:)[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, ''));
    plainText = htmlToPlainText(htmlBody);
  } else if (sourceFormat === 'html') {
    const rawHtml = await readTextFile(inputPath);
    styledHtml = /<style\b|\sstyle\s*=|<link\b[^>]*\bstylesheet\b/i.test(rawHtml) ? rawHtml : undefined;
    const bodyMatch = rawHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    htmlBody = bodyMatch ? bodyMatch[1] : rawHtml;
    mdText = htmlToMarkdown(htmlBody);
    plainText = htmlToPlainText(htmlBody);
  } else if (sourceFormat === 'docx') {
    const docxBytes = await fs.readFile(inputPath);
    await assertSoundDocx(docxBytes);
    if (targetFormat === 'pdf') {
      if ((await detectLibreOffice()).available) {
        try {
          const engineUsed = await convertOfficeViaLibreOffice(inputPath, 'pdf', outputPath, tempDir, signal);
          onProgress?.(100, 'DOCX -> PDF 转换完成');
          return { outputPath, engineUsed, metadata: { format: 'PDF' }, commandSummary: 'soffice --convert-to pdf (docx)' };
        } catch (err) {
          if (signal?.aborted || err instanceof ConversionCancelledError) throw err;
          warnings.push(
            err instanceof LibreOfficeTimeoutError || (err as NodeJS.ErrnoException).code === 'ETIMEDOUT'
              ? 'LibreOffice 转换超时，已改用内置排版引擎生成 PDF；复杂版式可能与 Word 原样略有差异'
              : 'LibreOffice 转换失败，已改用内置排版引擎生成 PDF；复杂版式可能与 Word 原样略有差异'
          );
        }
      } else {
        warnings.push('未安装 LibreOffice，已使用内置排版引擎生成 PDF（保留页眉页脚、页面方向、表格、图片与常见公式）；安装 LibreOffice 可获得更接近 Word 原样的复杂版式');
      }
    }
    const prepared = await prepareDocxWithoutLibreOffice(inputPath, docxBytes);
    warnings.push(...prepared.warnings);
    htmlBody = prepared.bodyHtml;
    if (targetFormat === 'pdf') {
      styledHtml = prepared.buildPdfHtml(documentName, options.pdfTheme, options.pageSize);
    }
    mdText = htmlToMarkdown(prepared.textFriendlyHtml);
    plainText = htmlToPlainText(prepared.textFriendlyHtml);
  } else if (sourceFormat === 'epub') {
    const book = await readEbook(inputPath);
    warnings.push(...book.warnings);
    htmlBody = book.html;
    // Links from one place of the book to another have nowhere to go in plain text
    mdText = targetFormat === 'md' || targetFormat === 'docx' ? htmlToMarkdown(htmlBody.replace(/<a\b[^<>]*\shref="#[^"]*"[^<>]*>([\s\S]*?)<\/a>/gi, '$1')) : '';
    plainText = targetFormat === 'txt' || targetFormat === 'docx' ? htmlToPlainText(htmlBody) : '';
  } else if (sourceFormat === 'rtf') {
    // Prefer LibreOffice for PDF/DOCX if installed, otherwise use Mutabo's built-in pure-TS RTF parser!
    if (targetFormat === 'pdf' || targetFormat === 'docx') {
      const lo = await detectLibreOffice();
      if (lo.available) {
        const engine = await convertOfficeViaLibreOffice(inputPath, targetFormat, outputPath, tempDir, signal);
        onProgress?.(100, `RTF -> ${targetFormat.toUpperCase()} 完成`);
        return {
          outputPath,
          engineUsed: engine,
          metadata: { format: targetFormat.toUpperCase() },
          commandSummary: `soffice --convert-to ${targetFormat} (rtf)`,
        };
      }
      warnings.push('未安装 LibreOffice，RTF 仅保留纯文本，未保留样式、图片和表格；安装 LibreOffice 后可完整还原版式');
    }
    plainText = rtfToPlainText(await fs.readFile(inputPath, 'latin1'));
    const paragraphs = plainText.split(/\n+/);
    mdText = paragraphs.join('\n\n');
    htmlBody = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n');
  } else if (sourceFormat === 'pdf') {
    const isTextDocTarget = ['txt', 'md', 'docx'].includes(targetFormat);
    if (isTextDocTarget && options.ocrMode === 'force') {
      return ocrScannedPdfToDocument(inputPath, targetFormat, outputPath, options, tempDir, onProgress, signal);
    }

    const pages = await extractPdfText(inputPath, signal);
    pageCount = Math.max(1, pages.length);
    const pictures = pages.flatMap((page, i) => (page.isPicture ? [i] : []));
    if (pictures.length === 0 && pages.every((page) => !page.text)) warnings.push('这份 PDF 是空白的，里面没有文字');
    if (pictures.length > 0) {
      const ocrAvailable = (await detectOcrCapabilities()).available;
      if (ocrAvailable && isTextDocTarget && options.ocrMode !== 'off') {
        if (pictures.length === pages.length && pages.every((page) => !page.text)) {
          return ocrScannedPdfToDocument(inputPath, targetFormat, outputPath, options, tempDir, onProgress, signal);
        }
        const readable = pictures.slice(0, MAX_OCR_PAGES);
        const read = await recognizePdfPages(inputPath, readable, options, tempDir, onProgress, signal);
        const found: number[] = [];
        const unread: number[] = [];
        for (const index of readable) {
          const typed = pages[index].text;
          pages[index].text = withReadText(typed, read.texts.get(index) ?? '');
          if (pages[index].text !== typed) found.push(index);
          else if (!typed && !read.blank.has(index)) unread.push(index);
        }
        warnings.push(...read.warnings);
        if (found.length > 0) warnings.push(`有 ${found.length} 页是扫描的图片，文字是识别出来的，可能有错字：第 ${pageList(found)} 页`);
        if (unread.length > 0) warnings.push(unreadPages(unread));
        if (pictures.length > readable.length) {
          warnings.push(`图片页太多，只识别了前 ${readable.length} 页，这些页没有文字：第 ${pageList(pictures.slice(readable.length))} 页`);
        }
      } else {
        const advice = !ocrAvailable
          ? '本机还没有离线 OCR 引擎或语言包，装好后可自动识别'
          : isTextDocTarget
            ? '请把“文字从哪来”改为“自动判断”'
            : '转成 TXT、MD 或 DOCX 时可自动识别文字';
        warnings.push(
          pictures.length === pages.length
            ? `这份 PDF 没有可提取的文字，可能是扫描件；${advice}`
            : `有 ${pictures.length} 页没有可提取的文字，可能是扫描的图片：第 ${pageList(pictures)} 页；${advice}`
        );
      }
    }
    plainText = joinPages(pages);

    mdText = plainText;
    htmlBody = plainText
      .split(/\r?\n\r?\n+/)
      .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br/>')}</p>`)
      .join('\n');
  } else {
    // txt
    plainText = await readTextFile(inputPath);
    mdText = plainText;
    htmlBody = `<pre style="white-space:pre-wrap;background:transparent;color:inherit;padding:0;font-family:inherit;">${escapeHtml(plainText)}</pre>`;
  }

  onProgress?.(60, `正在写成 ${targetFormat.toUpperCase()}`);

  if (targetFormat === 'pdf') {
    const page = styledHtml ?? wrapStyledHtml(htmlBody, documentName, options.pdfTheme, options.pageSize);
    const { html, warnings: missing } = await embedLocalFiles(page, path.dirname(inputPath));
    warnings.push(...missing);
    const engineUsed = await renderHtmlToPdf(html, outputPath, options, tempDir, signal, { warnings });
    onProgress?.(100, engineUsed.startsWith('pdf-lib') ? '已降级生成纯文本 PDF' : '高精度 PDF 排版导出完成');
    return {
      outputPath,
      engineUsed,
      metadata: { format: 'PDF', pages: pageCount },
      warnings,
      commandSummary: `${sourceFormat} -> pdf theme=${options.pdfTheme || 'swiss'} size=${options.pageSize || 'A4'}`,
    };
  }

  if (targetFormat === 'docx') {
    const note = conversionNote(sourceFormat, targetFormat, options.ocrMode);
    if (note) warnings.push(note);
    // Sources without any structure stay exactly as written: "#" or "*" at the start of a line is just text there
    if (['txt', 'rtf', 'pdf'].includes(sourceFormat)) await buildDocxFromText(plainText, outputPath);
    else warnings.push(...(await buildDocxFromHtml(styledHtml ?? htmlBody, outputPath, path.dirname(inputPath), !styledHtml)));
    onProgress?.(100, 'Word DOCX 文档生成完成');
    return {
      outputPath,
      engineUsed: 'docx OpenXML Builder',
      metadata: { lines: countLines(plainText), chars: plainText.length, format: 'DOCX' },
      textPreview: startOf(mdText, 8_000),
      warnings,
      commandSummary: `${sourceFormat} -> docx`,
    };
  }

  if (targetFormat === 'html') {
    if (/<script[\s/>]/i.test(htmlBody)) warnings.push('文档里嵌入的网页脚本（<script>）已停用，打开导出的网页时不会运行');
    if (sourceFormat === 'md') {
      const embedded = await embedLocalFiles(htmlBody, path.dirname(inputPath));
      htmlBody = embedded.html;
      warnings.push(...embedded.warnings);
    }
    const fullHtml = wrapStyledHtml(htmlBody, documentName, options.pdfTheme);
    await fs.writeFile(outputPath, fullHtml, 'utf-8');
    onProgress?.(100, '独立样式 HTML 生成完成');
    return {
      outputPath,
      engineUsed: 'Marked / Mutabo HTML',
      metadata: { lines: countLines(fullHtml), chars: fullHtml.length, format: 'HTML' },
      textPreview: startOf(fullHtml, 10_000),
      warnings,
      commandSummary: `${sourceFormat} -> html`,
    };
  }

  if (targetFormat === 'md') {
    await fs.writeFile(outputPath, mdText, 'utf-8');
    onProgress?.(100, 'Markdown 转换完成');
    return {
      outputPath,
      engineUsed: sourceFormat === 'docx' ? 'Mammoth + Turndown' : 'Turndown',
      metadata: { lines: countLines(mdText), chars: mdText.length, format: 'MD' },
      textPreview: startOf(mdText, 10_000),
      warnings,
      commandSummary: `${sourceFormat} -> markdown`,
    };
  }

  if (targetFormat === 'json') {
    const jsonDoc = JSON.stringify(
      {
        sourceFormat,
        pages: pageCount,
        characters: plainText.length,
        lines: countLines(plainText),
        paragraphs: plainText.split(/\r?\n\r?\n+/).filter((p) => p.trim().length > 0),
        text: plainText,
      },
      null,
      2
    );
    await fs.writeFile(outputPath, jsonDoc, 'utf-8');
    onProgress?.(100, '结构化 JSON 文本导出完成');
    return {
      outputPath,
      engineUsed: 'Mutabo Doc Extractor',
      metadata: { pages: pageCount, chars: plainText.length, format: 'JSON' },
      textPreview: startOf(jsonDoc, 10_000),
      warnings,
      commandSummary: `${sourceFormat} -> json`,
    };
  }

  // txt
  await fs.writeFile(outputPath, plainText, 'utf-8');
  onProgress?.(100, '纯文本提取完成');
  return {
    outputPath,
    engineUsed: sourceFormat === 'pdf' ? 'PDFium WASM' : 'Mutabo Text Engine',
    metadata: { pages: pageCount, lines: countLines(plainText), chars: plainText.length, format: 'TXT' },
    textPreview: startOf(plainText, 10_000),
    warnings,
    commandSummary: `${sourceFormat} -> txt`,
  };
}
