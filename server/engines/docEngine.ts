import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { marked } from 'marked';
import TurndownService from 'turndown';
import mammoth from 'mammoth';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { convert as htmlToText } from 'html-to-text';
import sharp from 'sharp';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';
import { runFfmpeg } from './mediaEngine.js';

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
];

const CJK_FONT_CANDIDATES = [
  'C:\\Windows\\Fonts\\Deng.ttf',
  'C:\\Windows\\Fonts\\simhei.ttf',
  'C:\\Windows\\Fonts\\arial.ttf',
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

export function wrapStyledHtml(bodyHtml: string, title: string, theme: ConversionOptions['pdfTheme'] = 'swiss'): string {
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
  @page { margin: 18mm 16mm; }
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

export async function renderHtmlToPdf(
  htmlContent: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string
): Promise<string> {
  const browserPath = findHeadlessBrowser();
  if (browserPath) {
    const tmpHtml = path.join(tempDir, `print-${Date.now()}.html`);
    await fs.writeFile(tmpHtml, htmlContent, 'utf-8');
    try {
      await new Promise<void>((resolve, reject) => {
        const fileUrl = pathToFileURL(tmpHtml).toString();
        const args = [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--run-all-compositor-stages-before-draw',
          `--print-to-pdf=${outputPath}`,
          '--no-pdf-header-footer',
          fileUrl,
        ];
        const proc = spawn(browserPath, args, { windowsHide: true });
        let errOut = '';
        proc.stderr.on('data', (d) => (errOut += d.toString()));
        proc.on('error', reject);
        proc.on('close', (code) => {
          if (code === 0 && existsSync(outputPath)) resolve();
          else reject(new Error(errOut || `Chrome PDF exit ${code}`));
        });
      });
      return 'Chromium Headless PDF';
    } catch {
      // Fall through to pdf-lib fallback
    } finally {
      await fs.unlink(tmpHtml).catch(() => {});
    }
  }

  // Pure Node fallback with pdf-lib + system CJK font
  const plainText = htmlToText(htmlContent, { wordwrap: 78 });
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
  const fontSize = 11;
  const lineHeight = 16;

  let page = pdfDoc.addPage(pageDims);
  let y = pageH - margin;

  for (const line of plainText.split(/\r?\n/)) {
    if (y < margin + lineHeight) {
      page = pdfDoc.addPage(pageDims);
      y = pageH - margin;
    }
    const safeLine = line.replace(/\t/g, '  ');
    if (safeLine.trim().length > 0) {
      page.drawText(safeLine, {
        x: margin,
        y,
        size: fontSize,
        font,
        color: rgb(0.08, 0.09, 0.11),
        maxWidth: pageW - margin * 2,
      });
    }
    y -= lineHeight;
  }

  const pdfBytes = await pdfDoc.save();
  await fs.writeFile(outputPath, pdfBytes);
  return 'pdf-lib + System Font';
}

async function buildDocxFromMarkdown(mdText: string, outputPath: string): Promise<void> {
  const lines = mdText.split(/\r?\n/);
  const paragraphs: Paragraph[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line.startsWith('# ')) {
      paragraphs.push(
        new Paragraph({
          text: line.slice(2).trim(),
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 120 },
        })
      );
    } else if (line.startsWith('## ')) {
      paragraphs.push(
        new Paragraph({
          text: line.slice(3).trim(),
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 200, after: 100 },
        })
      );
    } else if (line.startsWith('### ')) {
      paragraphs.push(
        new Paragraph({
          text: line.slice(4).trim(),
          heading: HeadingLevel.HEADING_3,
          spacing: { before: 160, after: 80 },
        })
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      paragraphs.push(
        new Paragraph({
          text: line.slice(2).trim(),
          bullet: { level: 0 },
        })
      );
    } else if (line.trim() === '') {
      paragraphs.push(new Paragraph({ text: '' }));
    } else {
      // Parse inline **bold** segments cleanly
      const parts = line.split(/(\*\*[^*]+\*\*)/g);
      const runs = parts.filter(Boolean).map((p) => {
        if (p.startsWith('**') && p.endsWith('**')) {
          return new TextRun({ text: p.slice(2, -2), bold: true });
        }
        return new TextRun({ text: p });
      });
      paragraphs.push(new Paragraph({ children: runs, spacing: { after: 100 } }));
    }
  }

  const doc = new Document({
    sections: [{ children: paragraphs }],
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
    const tmpPng = path.join(tempDir, `pdf-img-${Date.now()}.png`);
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

export async function convertDocument(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void
): Promise<DocConvertResult> {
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
    const tmpPdf = path.join(tempDir, `html-snap-${Date.now()}.pdf`);
    try {
      await renderHtmlToPdf(rawHtml, tmpPdf, options, tempDir);
      return await renderPdfToRasterImage(tmpPdf, targetFormat, outputPath, options, tempDir, onProgress);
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
  } else if (sourceFormat === 'pdf') {
    const extracted = await extractPdfText(inputPath);
    plainText = extracted.text.trim();
    pageCount = extracted.pages;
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
    const fullHtml = wrapStyledHtml(htmlBody, path.basename(inputPath), options.pdfTheme);
    const engineUsed = await renderHtmlToPdf(fullHtml, outputPath, options, tempDir);
    onProgress?.(100, '高精度 PDF 排版导出完成');
    return {
      outputPath,
      engineUsed,
      metadata: { format: 'PDF', pages: pageCount },
      commandSummary: `${sourceFormat} -> pdf theme=${options.pdfTheme || 'swiss'}`,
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
    engineUsed: sourceFormat === 'pdf' ? 'pdf-parse' : 'Morpho Text Engine',
    metadata: { pages: pageCount, lines: plainText.split(/\r?\n/).length, chars: plainText.length, format: 'TXT' },
    textPreview: plainText.slice(0, 10000),
    commandSummary: `${sourceFormat} -> txt`,
  };
}
