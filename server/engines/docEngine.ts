import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { nanoid } from 'nanoid';
import { marked, type Token, type Tokens } from 'marked';
import TurndownService from 'turndown';
import mammoth from 'mammoth';
import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { convert as htmlToText } from 'html-to-text';
import sharp from 'sharp';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';
import { ConversionCancelledError, runFfmpeg } from './mediaEngine.js';
import {
  detectOcrCapabilities,
  recognizeImageFile,
  writeOcrOutputDocument,
} from './ocrEngine.js';
import {
  convertOfficeViaLibreOffice,
  detectLibreOffice,
  stripRtfToPlainText,
} from './officeLocator.js';

export interface DocConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  commandSummary?: string;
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
  'C:\\Windows\\Fonts\\Deng.ttf',
  'C:\\Windows\\Fonts\\simhei.ttf',
  'C:\\Windows\\Fonts\\arial.ttf',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
];

export function findHeadlessBrowser(): string | null {
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function wrapStyledHtml(
  bodyHtml: string,
  title: string,
  theme: ConversionOptions['pdfTheme'] = 'swiss',
  pageSize: ConversionOptions['pageSize'] = 'A4'
): string {
  const cssPageSize = pageSize === 'Letter' ? 'Letter' : 'A4';
  const palette =
    theme === 'mono'
      ? {
          bg: '#ffffff',
          fg: '#14171c',
          accent: '#e84514',
          font: '"JetBrains Mono", "Consolas", "Microsoft YaHei", monospace',
          codeBg: '#f1f3f6',
        }
      : theme === 'classic'
        ? {
            bg: '#ffffff',
            fg: '#1a1f28',
            accent: '#1d4ed8',
            font: '"Georgia", "SimSun", "Songti SC", serif',
            codeBg: '#f4f6f9',
          }
        : {
            bg: '#ffffff',
            fg: '#14171c',
            accent: '#e84514',
            font: '"Plus Jakarta Sans", "PingFang SC", "Microsoft YaHei", sans-serif',
            codeBg: '#f3f5f8',
          };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: ${cssPageSize}; margin: 18mm 16mm; }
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
  }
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
    font-size: 13px;
  }
  th {
    text-align: left;
    background: #f0f2f5;
    border-bottom: 2px solid #14171c;
    padding: 9px 12px;
    font-weight: 600;
  }
  td {
    border-bottom: 1px solid #dfe3ea;
    padding: 8px 12px;
  }
  ul, ol { padding-left: 22px; margin: 0 0 12px; }
  li { margin-bottom: 4px; }
  hr { border: none; border-top: 1px solid #dfe3ea; margin: 24px 0; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

function sanitizeHtmlForHeadlessPdf(htmlContent: string, pageSize: ConversionOptions['pageSize']): string {
  const cssPageSize = pageSize === 'Letter' ? 'Letter' : 'A4';
  // Strip executable scripts, embedded frames/objects, inline event handlers, and javascript: URIs
  let safe = htmlContent
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<(iframe|object|embed|applet|base)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(iframe|object|embed|applet|base)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=$2#$2');

  // Inject strict offline CSP + explicit @page size rule so A4/Letter always takes effect
  const securityAndPageHead =
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;" />` +
    `<style>@page { size: ${cssPageSize}; }</style>`;

  if (/<head\b[^>]*>/i.test(safe)) {
    safe = safe.replace(/<head\b[^>]*>/i, (m) => `${m}\n${securityAndPageHead}\n`);
  } else if (/<html\b[^>]*>/i.test(safe)) {
    safe = safe.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>${securityAndPageHead}</head>\n`);
  } else {
    safe = `<!doctype html><html><head>${securityAndPageHead}</head><body>${safe}</body></html>`;
  }
  return safe;
}

export async function renderHtmlToPdf(
  htmlContent: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const browserPath = findHeadlessBrowser();
  if (browserPath) {
    const tmpHtml = path.join(tempDir, `print-${Date.now()}-${nanoid(6)}.html`);
    const safeHtml = sanitizeHtmlForHeadlessPdf(htmlContent, options.pageSize);
    await fs.writeFile(tmpHtml, safeHtml, 'utf-8');
    try {
      await new Promise<void>((resolve, reject) => {
        const fileUrl = pathToFileURL(tmpHtml).toString();
        const args = [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--disable-extensions',
          '--disable-background-networking',
          '--run-all-compositor-stages-before-draw',
          `--print-to-pdf=${outputPath}`,
          '--no-pdf-header-footer',
          fileUrl,
        ];
        const proc = spawn(browserPath, args, { windowsHide: true });
        let errOut = '';
        let aborted = false;
        const onAbort = () => {
          aborted = true;
          try {
            proc.kill();
          } catch {}
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        proc.stderr.on('data', (d) => (errOut += d.toString()));
        proc.on('error', (err) => {
          signal?.removeEventListener('abort', onAbort);
          if (aborted) reject(new ConversionCancelledError());
          else reject(err);
        });
        proc.on('close', (code) => {
          signal?.removeEventListener('abort', onAbort);
          if (aborted || signal?.aborted) reject(new ConversionCancelledError());
          else if (code === 0 && existsSync(outputPath)) resolve();
          else reject(new Error(errOut || `Chrome PDF exit ${code}`));
        });
      });
      return 'Chromium Headless PDF';
    } catch (err) {
      if (err instanceof ConversionCancelledError) throw err;
      // Fall through to pdf-lib fallback
    } finally {
      await fs.unlink(tmpHtml).catch(() => {});
    }
  }

  // Pure Node fallback with pdf-lib + system CJK font (with accurate line wrapping)
  const plainText = htmlToText(htmlContent, { wordwrap: 72 });
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  let font;
  for (const fontPath of CJK_FONT_CANDIDATES) {
    if (existsSync(fontPath)) {
      const bytes = await fs.readFile(fontPath);
      font = await pdfDoc.embedFont(bytes);
      break;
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

  const wrapLine = (text: string): string[] => {
    const clean = text.replace(/\t/g, '  ');
    if (!clean.trim()) return [''];
    const wrapped: string[] = [];
    let current = '';
    for (const ch of clean) {
      const candidate = current + ch;
      if (font.widthOfTextAtSize(candidate, fontSize) > maxWidth && current.length > 0) {
        wrapped.push(current);
        current = ch;
      } else {
        current = candidate;
      }
    }
    if (current) wrapped.push(current);
    return wrapped;
  };

  let page = pdfDoc.addPage(pageDims);
  let y = pageH - margin;

  for (const rawLine of plainText.split(/\r?\n/)) {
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

function inlineTokensToRuns(tokens: Token[] | undefined, fallbackText = ''): TextRun[] {
  if (!tokens || tokens.length === 0) {
    return fallbackText ? [new TextRun({ text: fallbackText })] : [];
  }
  const runs: TextRun[] = [];
  const walk = (list: Token[], style: { bold?: boolean; italics?: boolean } = {}) => {
    for (const tok of list) {
      if (tok.type === 'strong') {
        walk((tok as Tokens.Strong).tokens, { ...style, bold: true });
      } else if (tok.type === 'em') {
        walk((tok as Tokens.Em).tokens, { ...style, italics: true });
      } else if (tok.type === 'codespan') {
        runs.push(
          new TextRun({
            text: (tok as Tokens.Codespan).text,
            font: 'Consolas',
            shading: { type: ShadingType.CLEAR, fill: 'F1F3F6', color: 'auto' },
            ...style,
          })
        );
      } else if (tok.type === 'link') {
        const linkTok = tok as Tokens.Link;
        if (linkTok.tokens?.length) walk(linkTok.tokens, style);
        else runs.push(new TextRun({ text: linkTok.text || linkTok.href, ...style }));
      } else if (tok.type === 'br') {
        runs.push(new TextRun({ break: 1 }));
      } else if ('tokens' in tok && Array.isArray(tok.tokens) && tok.tokens.length > 0) {
        walk(tok.tokens, style);
      } else if ('text' in tok && typeof tok.text === 'string') {
        runs.push(new TextRun({ text: tok.text, ...style }));
      }
    }
  };
  walk(tokens);
  return runs.length > 0 ? runs : [new TextRun({ text: fallbackText })];
}

const HEADING_MAP = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

async function buildDocxFromMarkdown(mdText: string, outputPath: string): Promise<void> {
  const tokens = marked.lexer(mdText);
  const children: Array<Paragraph | Table> = [];

  for (const tok of tokens) {
    if (tok.type === 'heading') {
      const h = tok as Tokens.Heading;
      const lvl = HEADING_MAP[Math.min(Math.max(1, h.depth), 6) - 1];
      children.push(
        new Paragraph({
          children: inlineTokensToRuns(h.tokens, h.text),
          heading: lvl,
          spacing: { before: h.depth <= 2 ? 240 : 160, after: 100 },
        })
      );
    } else if (tok.type === 'paragraph') {
      const p = tok as Tokens.Paragraph;
      children.push(
        new Paragraph({
          children: inlineTokensToRuns(p.tokens, p.text),
          spacing: { after: 120 },
        })
      );
    } else if (tok.type === 'list') {
      const list = tok as Tokens.List;
      for (let i = 0; i < list.items.length; i++) {
        const item = list.items[i];
        const firstPara = item.tokens?.find((t) => t.type === 'text' || t.type === 'paragraph') as
          | { tokens?: Token[]; text?: string }
          | undefined;
        const runs = inlineTokensToRuns(firstPara?.tokens, firstPara?.text || item.text);
        if (list.ordered) {
          children.push(
            new Paragraph({
              children: [new TextRun({ text: `${(Number(list.start) || 1) + i}. `, bold: true }), ...runs],
              indent: { left: 360 },
              spacing: { after: 80 },
            })
          );
        } else {
          children.push(
            new Paragraph({
              children: runs,
              bullet: { level: 0 },
              spacing: { after: 60 },
            })
          );
        }
      }
    } else if (tok.type === 'table') {
      const tbl = tok as Tokens.Table;
      const border = { style: BorderStyle.SINGLE, size: 4, color: 'D0D7DE' };
      const cellBorders = { top: border, bottom: border, left: border, right: border };
      const colCount = Math.max(1, tbl.header.length);
      const colPct = Math.floor(100 / colCount);

      const headerRow = new TableRow({
        tableHeader: true,
        children: tbl.header.map(
          (cell) =>
            new TableCell({
              width: { size: colPct, type: WidthType.PERCENTAGE },
              shading: { type: ShadingType.CLEAR, fill: 'F0F2F5', color: 'auto' },
              borders: cellBorders,
              margins: { top: 100, bottom: 100, left: 140, right: 140 },
              children: [
                new Paragraph({
                  children: inlineTokensToRuns(cell.tokens, cell.text).map(
                    () => new TextRun({ text: cell.text, bold: true })
                  ),
                }),
              ],
            })
        ),
      });

      const bodyRows = tbl.rows.map(
        (row) =>
          new TableRow({
            children: row.map(
              (cell) =>
                new TableCell({
                  width: { size: colPct, type: WidthType.PERCENTAGE },
                  borders: cellBorders,
                  margins: { top: 80, bottom: 80, left: 140, right: 140 },
                  children: [
                    new Paragraph({
                      children: inlineTokensToRuns(cell.tokens, cell.text),
                    }),
                  ],
                })
            ),
          })
      );

      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...bodyRows],
        })
      );
      children.push(new Paragraph({ text: '', spacing: { after: 100 } }));
    } else if (tok.type === 'code') {
      const codeTok = tok as Tokens.Code;
      const codeLines = codeTok.text.split(/\r?\n/);
      for (const line of codeLines) {
        children.push(
          new Paragraph({
            children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 19 })],
            shading: { type: ShadingType.CLEAR, fill: 'F3F5F8', color: 'auto' },
            border: { left: { style: BorderStyle.SINGLE, size: 12, color: '64748B', space: 8 } },
            indent: { left: 200 },
            spacing: { before: 20, after: 20 },
          })
        );
      }
      children.push(new Paragraph({ text: '', spacing: { after: 100 } }));
    } else if (tok.type === 'blockquote') {
      const bq = tok as Tokens.Blockquote;
      children.push(
        new Paragraph({
          children: [new TextRun({ text: bq.text.trim(), italics: true, color: '475569' })],
          border: { left: { style: BorderStyle.SINGLE, size: 18, color: 'E84514', space: 10 } },
          shading: { type: ShadingType.CLEAR, fill: 'F8FAFC', color: 'auto' },
          indent: { left: 220 },
          spacing: { before: 80, after: 120 },
        })
      );
    } else if (tok.type === 'hr') {
      children.push(
        new Paragraph({
          text: '',
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1' } },
          spacing: { before: 120, after: 120 },
        })
      );
    }
  }

  if (children.length === 0) {
    children.push(new Paragraph({ text: mdText }));
  }

  const doc = new Document({
    sections: [{ children }],
  });

  const buffer = await Packer.toBuffer(doc);
  await fs.writeFile(outputPath, buffer);
}

interface SubtitleCue {
  index: number;
  start: string;
  end: string;
  text: string;
}

function assTimeToStandard(t: string): string {
  // ASS format: H:MM:SS.cs -> HH:MM:SS.mmm
  const m = t.trim().match(/^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return '00:00:00.000';
  const hh = m[1].padStart(2, '0');
  const cs = m[4].length === 2 ? `${m[4]}0` : m[4].padEnd(3, '0');
  return `${hh}:${m[2]}:${m[3]}.${cs}`;
}

function standardTimeToAss(t: string): string {
  const norm = t.replace(',', '.').trim();
  const m = norm.match(/^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?$/);
  if (!m) return '0:00:00.00';
  const h = Number(m[1]);
  const cs = (m[4] || '00').slice(0, 2).padEnd(2, '0');
  return `${h}:${m[2]}:${m[3]}.${cs}`;
}

function parseSubtitles(content: string, format: 'srt' | 'vtt' | 'ass'): SubtitleCue[] {
  const cleaned = content.replace(/^\uFEFF/, '');
  if (format === 'ass') {
    const cues: SubtitleCue[] = [];
    let idx = 1;
    for (const line of cleaned.split(/\r?\n/)) {
      if (!line.startsWith('Dialogue:')) continue;
      const body = line.slice('Dialogue:'.length).trim();
      const parts = body.split(',');
      if (parts.length < 10) continue;
      const start = assTimeToStandard(parts[1]);
      const end = assTimeToStandard(parts[2]);
      const rawText = parts.slice(9).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').trim();
      if (rawText) cues.push({ index: idx++, start, end, text: rawText });
    }
    return cues;
  }

  const stripped = cleaned.replace(/^WEBVTT[^\n]*\n+/i, '').trim();
  const blocks = stripped.split(/\r?\n\r?\n+/);
  const cues: SubtitleCue[] = [];
  let idx = 1;

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;
    const [rawStart, rawEnd] = lines[timeLineIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const text = lines.slice(timeLineIdx + 1).join('\n');
    const normStart = format === 'srt' ? rawStart.replace(',', '.') : rawStart;
    const normEnd = format === 'srt' ? rawEnd.replace(',', '.') : rawEnd;
    cues.push({ index: idx++, start: normStart, end: normEnd, text });
  }
  return cues;
}

function formatSubtitles(cues: SubtitleCue[], target: 'srt' | 'vtt' | 'ass'): string {
  if (target === 'vtt') {
    const body = cues
      .map((c) => `${c.start.replace(',', '.')} --> ${c.end.replace(',', '.')}\n${c.text}`)
      .join('\n\n');
    return `WEBVTT\n\n${body}\n`;
  }
  if (target === 'ass') {
    const header = [
      '[Script Info]',
      'ScriptType: v4.00+',
      'PlayResX: 1920',
      'PlayResY: 1080',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Microsoft YaHei,54,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,40,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ].join('\n');
    const events = cues
      .map(
        (c) =>
          `Dialogue: 0,${standardTimeToAss(c.start)},${standardTimeToAss(c.end)},Default,,0,0,0,,${c.text.replace(/\r?\n/g, '\\N')}`
      )
      .join('\n');
    return `${header}\n${events}\n`;
  }
  return (
    cues
      .map((c, i) => `${i + 1}\n${c.start.replace('.', ',')} --> ${c.end.replace('.', ',')}\n${c.text}`)
      .join('\n\n') + '\n'
  );
}

/**
 * Render PDF pages directly to high-DPI raster image using MuPDF WASM + Sharp.
 * Supports single-page direct export and clean vertical stitching for multi-page documents.
 */
async function renderPdfToRasterImage(
  pdfPath: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void
): Promise<DocConvertResult> {
  onProgress?.(25, 'MuPDF 正在栅格化渲染 PDF 页面');
  const mupdf = await import('mupdf');
  const bytes = await fs.readFile(pdfPath);
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const totalPages = Math.max(1, doc.countPages());
  const maxPages = options.pdfPageMode === 'first' ? 1 : Math.min(totalPages, 8);
  const scale = 2.0; // ~144-192 DPI crisp rendering

  const renderedPages: Array<{ buf: Buffer; width: number; height: number }> = [];
  for (let i = 0; i < maxPages; i++) {
    const page = doc.loadPage(i);
    const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    const pngBytes = Buffer.from(pixmap.asPNG());
    const meta = await sharp(pngBytes).metadata();
    renderedPages.push({
      buf: pngBytes,
      width: meta.width || 1190,
      height: meta.height || 1684,
    });
    onProgress?.(25 + Math.round(((i + 1) / maxPages) * 45), `已渲染第 ${i + 1}/${maxPages} 页`);
  }

  let basePng: Buffer;
  let finalW: number;
  let finalH: number;

  if (renderedPages.length === 1) {
    basePng = renderedPages[0].buf;
    finalW = renderedPages[0].width;
    finalH = renderedPages[0].height;
  } else {
    const gap = 24;
    finalW = Math.max(...renderedPages.map((p) => p.width));
    finalH = renderedPages.reduce((sum, p) => sum + p.height, 0) + gap * (renderedPages.length - 1);
    const composites: sharp.OverlayOptions[] = [];
    let top = 0;
    for (const p of renderedPages) {
      composites.push({ input: p.buf, top, left: Math.floor((finalW - p.width) / 2) });
      top += p.height + gap;
    }
    basePng = await sharp({
      create: { width: finalW, height: finalH, channels: 4, background: { r: 242, g: 244, b: 248, alpha: 1 } },
    })
      .composite(composites)
      .png()
      .toBuffer();
  }

  onProgress?.(80, `正在编码为 ${targetFormat.toUpperCase()}`);
  const quality = Math.min(100, Math.max(10, options.quality ?? 88));

  if (targetFormat === 'bmp') {
    const tmpPng = path.join(tempDir, `pdf-img-${Date.now()}-${nanoid(6)}.png`);
    await fs.writeFile(tmpPng, basePng);
    try {
      await runFfmpeg(['-y', '-i', tmpPng, outputPath]);
    } finally {
      await fs.unlink(tmpPng).catch(() => {});
    }
  } else {
    let pipe = sharp(basePng);
    if (targetFormat === 'jpg') pipe = pipe.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true });
    else if (targetFormat === 'webp') pipe = pipe.webp({ quality, effort: 5 });
    else if (targetFormat === 'avif') pipe = pipe.avif({ quality: Math.min(92, quality), effort: 4 });
    else if (targetFormat === 'tiff') pipe = pipe.tiff({ quality, compression: 'lzw' });
    else pipe = pipe.png({ compressionLevel: 7 });
    await pipe.toFile(outputPath);
  }

  onProgress?.(100, `PDF 页面图像渲染完成 (${maxPages}/${totalPages} 页)`);
  return {
    outputPath,
    engineUsed: 'MuPDF WASM + Sharp',
    metadata: { width: finalW, height: finalH, pages: totalPages, format: targetFormat.toUpperCase() },
    commandSummary: `mupdf render scale=${scale}x pages=${maxPages}/${totalPages} -> ${targetFormat}`,
  };
}

async function extractPdfText(inputPath: string): Promise<{ text: string; pages: number }> {
  const buffer = await fs.readFile(inputPath);

  // Primary: MuPDF WASM handles modern PDF 1.7/2.0 object streams, CJK fonts, and complex xrefs cleanly
  try {
    const mupdf = await import('mupdf');
    const doc = mupdf.Document.openDocument(buffer, 'application/pdf');
    const pages = Math.max(1, doc.countPages());
    const chunks: string[] = [];
    for (let i = 0; i < pages; i++) {
      const page = doc.loadPage(i);
      const st = page.toStructuredText('preserve-whitespace');
      const txt = st.asText().trim();
      if (txt) chunks.push(txt);
    }
    return { text: chunks.join('\n\n'), pages };
  } catch {
    // Fallback to pdf-parse if MuPDF encounters an unusual stream
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const pdfParseFn = req('pdf-parse/lib/pdf-parse.js') as (buf: Buffer) => Promise<{ text: string; numpages: number }>;
    const parsed = await pdfParseFn(buffer);
    return { text: parsed.text || '', pages: parsed.numpages || 1 };
  }
}

async function ocrScannedPdfToDocument(
  inputPath: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<DocConvertResult> {
  const mupdf = await import('mupdf');
  const bytes = await fs.readFile(inputPath);
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const totalPages = Math.max(1, doc.countPages());
  const maxPages = Math.min(totalPages, 30);
  const scale = 2.5; // ~180–220 DPI for crisp Chinese/English glyph clarity
  const matrix = mupdf.Matrix.scale(scale, scale);

  const ocrPages: Array<{ pageNumber: number; text: string }> = [];
  let engineUsed = 'Offline OCR';
  let languageUsed: string = options.ocrLanguage || 'auto';

  try {
    for (let i = 0; i < maxPages; i++) {
      if (signal?.aborted) throw new ConversionCancelledError();
      onProgress?.(
        18 + Math.round(((i + 0.3) / maxPages) * 70),
        `离线 OCR 正在识别第 ${i + 1}/${maxPages} 页...`
      );
      const page = doc.loadPage(i);
      const tmpPng = path.join(tempDir, `pdf-ocr-p${i + 1}-${Date.now()}-${nanoid(6)}.png`);
      try {
        const pixmap = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
        try {
          await fs.writeFile(tmpPng, Buffer.from(pixmap.asPNG()));
        } finally {
          pixmap.destroy();
        }
        const rec = await recognizeImageFile(tmpPng, tempDir, options.ocrLanguage || 'auto', signal);
        engineUsed = `MuPDF + ${rec.engineUsed}`;
        languageUsed = rec.languageUsed;
        ocrPages.push({ pageNumber: i + 1, text: rec.text });
      } finally {
        page.destroy();
        await fs.unlink(tmpPng).catch(() => {});
      }
    }
  } finally {
    doc.destroy();
  }

  onProgress?.(92, `正在导出 OCR ${targetFormat.toUpperCase()} 文档...`);
  const written = await writeOcrOutputDocument(ocrPages, targetFormat, outputPath, engineUsed, languageUsed);
  onProgress?.(100, `扫描 PDF 离线 OCR 完成 (${maxPages}/${totalPages} 页)`);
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
  signal?: AbortSignal
): Promise<DocConvertResult> {
  if (signal?.aborted) throw new ConversionCancelledError();
  onProgress?.(20, `读取并解析 ${sourceFormat.toUpperCase()} 文档结构`);

  // Subtitle family (SRT / VTT / ASS)
  if (sourceFormat === 'srt' || sourceFormat === 'vtt' || sourceFormat === 'ass') {
    const raw = await fs.readFile(inputPath, 'utf-8');
    const cues = parseSubtitles(raw, sourceFormat);
    let outText = '';
    if (targetFormat === 'srt' || targetFormat === 'vtt' || targetFormat === 'ass') {
      outText = formatSubtitles(cues, targetFormat);
    } else if (targetFormat === 'txt') {
      outText = cues.map((c) => c.text).join('\n');
    } else if (targetFormat === 'json') {
      outText = JSON.stringify(cues, null, 2);
    } else if (targetFormat === 'csv') {
      outText =
        'index,start,end,text\n' +
        cues
          .map((c) => `${c.index},${c.start},${c.end},"${c.text.replace(/"/g, '""').replace(/\n/g, ' ')}"`)
          .join('\n');
    } else if (targetFormat === 'html') {
      const rows = cues
        .map(
          (c) =>
            `<tr><td>${c.index}</td><td><code>${escapeHtml(c.start)} -> ${escapeHtml(c.end)}</code></td><td>${escapeHtml(c.text).replace(/\n/g, '<br/>')}</td></tr>`
        )
        .join('');
      outText = wrapStyledHtml(`<h1>Subtitle Transcript</h1><table><thead><tr><th>#</th><th>Timecode</th><th>Text</th></tr></thead><tbody>${rows}</tbody></table>`, 'Subtitles', options.pdfTheme);
    }
    await fs.writeFile(outputPath, outText, 'utf-8');
    onProgress?.(100, `字幕转换完成 (${cues.length} 条时间轴)`);
    return {
      outputPath,
      engineUsed: 'Morpho Subtitle AST',
      metadata: { records: cues.length, lines: outText.split(/\r?\n/).length, format: targetFormat.toUpperCase() },
      textPreview: outText.slice(0, 10000),
      commandSummary: `${sourceFormat} -> ${targetFormat} (${cues.length} cues)`,
    };
  }

  // PDF -> Raster Image directly via MuPDF WASM
  if (sourceFormat === 'pdf' && ['png', 'jpg', 'webp', 'avif', 'tiff', 'bmp'].includes(targetFormat)) {
    return renderPdfToRasterImage(inputPath, targetFormat, outputPath, options, tempDir, onProgress);
  }

  // HTML -> Raster Image via Chromium PDF -> MuPDF WASM
  if (sourceFormat === 'html' && ['png', 'jpg', 'webp'].includes(targetFormat)) {
    const rawHtml = await fs.readFile(inputPath, 'utf-8');
    const tmpPdf = path.join(tempDir, `html-snap-${Date.now()}-${nanoid(6)}.pdf`);
    try {
      await renderHtmlToPdf(rawHtml, tmpPdf, options, tempDir);
      return await renderPdfToRasterImage(tmpPdf, targetFormat, outputPath, options, tempDir, onProgress);
    } finally {
      await fs.unlink(tmpPdf).catch(() => {});
    }
  }

  // Office Suite Bridge (PPTX / DOC / ODT) via headless LibreOffice
  if (sourceFormat === 'pptx' || sourceFormat === 'doc' || sourceFormat === 'odt') {
    onProgress?.(35, `正在调用本机 LibreOffice 引擎解析 ${sourceFormat.toUpperCase()}...`);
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
    // Chain through intermediate PDF for raster image or text/markdown/html exports
    const tmpPdf = path.join(tempDir, `office-${Date.now()}-${nanoid(6)}.pdf`);
    try {
      const engine = await convertOfficeViaLibreOffice(inputPath, 'pdf', tmpPdf, tempDir, signal);
      if (['png', 'jpg', 'webp'].includes(targetFormat)) {
        const raster = await renderPdfToRasterImage(tmpPdf, targetFormat, outputPath, options, tempDir, onProgress);
        return {
          ...raster,
          engineUsed: `${engine} + ${raster.engineUsed}`,
        };
      }
      const extracted = await extractPdfText(tmpPdf);
      const textOut = extracted.text.trim();
      if (targetFormat === 'html') {
        const body = textOut
          .split(/\r?\n\r?\n+/)
          .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br/>')}</p>`)
          .join('\n');
        const fullHtml = wrapStyledHtml(body, path.basename(inputPath), options.pdfTheme);
        await fs.writeFile(outputPath, fullHtml, 'utf-8');
        onProgress?.(100, `${sourceFormat.toUpperCase()} -> HTML 完成`);
        return {
          outputPath,
          engineUsed: `${engine} + MuPDF`,
          metadata: { pages: extracted.pages, chars: textOut.length, format: 'HTML' },
          textPreview: fullHtml.slice(0, 10000),
          commandSummary: `soffice -> pdf -> html`,
        };
      }
      await fs.writeFile(outputPath, textOut, 'utf-8');
      onProgress?.(100, `${sourceFormat.toUpperCase()} 文本提取完成`);
      return {
        outputPath,
        engineUsed: `${engine} + MuPDF`,
        metadata: { pages: extracted.pages, chars: textOut.length, format: targetFormat.toUpperCase() },
        textPreview: textOut.slice(0, 10000),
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
  const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });

  if (sourceFormat === 'md') {
    mdText = await fs.readFile(inputPath, 'utf-8');
    htmlBody = await marked.parse(mdText);
    plainText = htmlToText(htmlBody, { wordwrap: false });
  } else if (sourceFormat === 'html') {
    const rawHtml = await fs.readFile(inputPath, 'utf-8');
    const bodyMatch = rawHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    htmlBody = bodyMatch ? bodyMatch[1] : rawHtml;
    mdText = turndown.turndown(htmlBody);
    plainText = htmlToText(htmlBody, { wordwrap: false });
  } else if (sourceFormat === 'docx') {
    const res = await mammoth.convertToHtml({ path: inputPath });
    htmlBody = res.value;
    mdText = turndown.turndown(htmlBody);
    plainText = htmlToText(htmlBody, { wordwrap: false });
  } else if (sourceFormat === 'rtf') {
    // Prefer LibreOffice for PDF/DOCX if installed, otherwise use Morpho's built-in pure-TS RTF parser!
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
    }
    const rawRtf = await fs.readFile(inputPath, 'utf-8');
    plainText = stripRtfToPlainText(rawRtf);
    mdText = plainText;
    htmlBody = plainText
      .split(/\r?\n\r?\n+/)
      .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br/>')}</p>`)
      .join('\n');
  } else if (sourceFormat === 'pdf') {
    const isTextDocTarget = ['txt', 'md', 'docx'].includes(targetFormat);
    if (isTextDocTarget && options.ocrMode === 'force') {
      return ocrScannedPdfToDocument(inputPath, targetFormat, outputPath, options, tempDir, onProgress, signal);
    }

    const extracted = await extractPdfText(inputPath);
    plainText = extracted.text.trim();
    pageCount = extracted.pages;

    // Auto-detect scanned image-only PDFs (near-empty selectable text layer) and route to offline OCR
    if (
      isTextDocTarget &&
      options.ocrMode !== 'off' &&
      plainText.replace(/\s+/g, '').length < 16
    ) {
      const ocrCaps = await detectOcrCapabilities();
      if (ocrCaps.available) {
        return ocrScannedPdfToDocument(inputPath, targetFormat, outputPath, options, tempDir, onProgress, signal);
      }
    }

    mdText = plainText;
    htmlBody = plainText
      .split(/\r?\n\r?\n+/)
      .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br/>')}</p>`)
      .join('\n');
  } else {
    // txt
    plainText = await fs.readFile(inputPath, 'utf-8');
    mdText = plainText;
    htmlBody = `<pre style="white-space:pre-wrap;background:transparent;color:inherit;padding:0;font-family:inherit;">${escapeHtml(plainText)}</pre>`;
  }

  onProgress?.(60, `正在构建目标文档 ${targetFormat.toUpperCase()}`);

  if (targetFormat === 'pdf') {
    const fullHtml = wrapStyledHtml(htmlBody, path.basename(inputPath), options.pdfTheme, options.pageSize);
    const engineUsed = await renderHtmlToPdf(fullHtml, outputPath, options, tempDir, signal);
    onProgress?.(100, '高精度 PDF 排版导出完成');
    return {
      outputPath,
      engineUsed,
      metadata: { format: 'PDF', pages: pageCount },
      commandSummary: `${sourceFormat} -> pdf theme=${options.pdfTheme || 'swiss'} size=${options.pageSize || 'A4'}`,
    };
  }

  if (targetFormat === 'docx') {
    await buildDocxFromMarkdown(mdText, outputPath);
    onProgress?.(100, 'Word DOCX 文档生成完成');
    return {
      outputPath,
      engineUsed: 'docx OpenXML Builder',
      metadata: { lines: mdText.split(/\r?\n/).length, chars: mdText.length, format: 'DOCX' },
      textPreview: mdText.slice(0, 8000),
      commandSummary: `${sourceFormat} -> docx`,
    };
  }

  if (targetFormat === 'html') {
    const fullHtml = wrapStyledHtml(htmlBody, path.basename(inputPath), options.pdfTheme);
    await fs.writeFile(outputPath, fullHtml, 'utf-8');
    onProgress?.(100, '独立样式 HTML 生成完成');
    return {
      outputPath,
      engineUsed: 'Marked / Morpho HTML',
      metadata: { lines: fullHtml.split(/\r?\n/).length, chars: fullHtml.length, format: 'HTML' },
      textPreview: fullHtml.slice(0, 10000),
      commandSummary: `${sourceFormat} -> html`,
    };
  }

  if (targetFormat === 'md') {
    await fs.writeFile(outputPath, mdText, 'utf-8');
    onProgress?.(100, 'Markdown 转换完成');
    return {
      outputPath,
      engineUsed: sourceFormat === 'docx' ? 'Mammoth + Turndown' : 'Turndown',
      metadata: { lines: mdText.split(/\r?\n/).length, chars: mdText.length, format: 'MD' },
      textPreview: mdText.slice(0, 10000),
      commandSummary: `${sourceFormat} -> markdown`,
    };
  }

  if (targetFormat === 'json') {
    const jsonDoc = JSON.stringify(
      {
        sourceFormat,
        pages: pageCount,
        characters: plainText.length,
        lines: plainText.split(/\r?\n/).length,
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
      engineUsed: 'Morpho Doc Extractor',
      metadata: { pages: pageCount, chars: plainText.length, format: 'JSON' },
      textPreview: jsonDoc.slice(0, 10000),
      commandSummary: `${sourceFormat} -> json`,
    };
  }

  // txt
  await fs.writeFile(outputPath, plainText, 'utf-8');
  onProgress?.(100, '纯文本提取完成');
  return {
    outputPath,
    engineUsed: sourceFormat === 'pdf' ? 'MuPDF WASM' : 'Morpho Text Engine',
    metadata: { pages: pageCount, lines: plainText.split(/\r?\n/).length, chars: plainText.length, format: 'TXT' },
    textPreview: plainText.slice(0, 10000),
    commandSummary: `${sourceFormat} -> txt`,
  };
}
