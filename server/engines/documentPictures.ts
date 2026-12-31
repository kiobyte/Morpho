import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { readTextFile } from './textDecoding.js';

const MAX_LOCAL_FILE_BYTES = 50 * 1024 * 1024;
const PICTURES = /(<img\b[^>]*?\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** A file next to the document, by the relative path that the document has for it. */
async function localFile(source: string, baseDir: string): Promise<string | undefined> {
  const relative = decodeURIComponent(source.split(/[?#]/)[0]);
  // Also refuses \\server\share, which Windows would contact over the network
  if (!relative.trim() || /^\s*([a-z][a-z\d+.-]*:|[\\/])/i.test(relative)) return undefined;
  const escapes = (r: string) => r === '..' || /^\.\.[\\/]/.test(r) || path.isAbsolute(r);
  const resolvedBase = path.resolve(baseDir);
  const file = path.resolve(resolvedBase, relative);
  if (escapes(path.relative(resolvedBase, file))) return undefined;
  const [realBase, realFile] = await Promise.all([fs.realpath(resolvedBase), fs.realpath(file)]);
  if (escapes(path.relative(realBase, realFile))) return undefined;
  return (await fs.stat(realFile)).size <= MAX_LOCAL_FILE_BYTES ? realFile : undefined;
}

const WORD_SHOWS = ['png', 'jpeg', 'gif']; // and BMP
export const BROWSERS_SHOW = [...WORD_SHOWS, 'webp', 'svg'];

/** Everything that cannot be shown has to become a PNG first. Drawings with photos in them are `large`. */
export async function toShown(data: Buffer, shown: string[], large = false): Promise<{ data: Buffer; type: string } | undefined> {
  try {
    const { format } = await sharp(data, { unlimited: large }).metadata();
    if (format && shown.includes(format)) return { data, type: format === 'svg' ? 'svg+xml' : format };
    return { data: await sharp(data).png().toBuffer(), type: 'png' };
  } catch {
    return data[0] === 0x42 && data[1] === 0x4d ? { data, type: 'bmp' } : undefined; // BMP, which sharp cannot read
  }
}

/** Pictures inside the document (data URLs) and next to it (relative paths). Nothing is downloaded. */
export async function loadPictures(html: string, baseDir: string): Promise<Record<string, Buffer>> {
  const pictures: Record<string, Buffer> = {};
  for (const match of html.matchAll(PICTURES)) {
    const source = decode(match[2] ?? match[3] ?? '');
    if (!source || pictures[source]) continue;
    try {
      let data: Buffer | undefined;
      const inline = source.match(/^data:image\/[^;,]+((?:;[^;,]+)*),(.*)$/is);
      if (inline) {
        data = /;base64/i.test(inline[1]) ? Buffer.from(inline[2], 'base64') : Buffer.from(decodeURIComponent(inline[2]));
      } else {
        const file = await localFile(source, baseDir);
        if (file) data = await fs.readFile(file);
      }
      const picture = data && (await toShown(data, WORD_SHOWS));
      if (picture) pictures[source] = picture.data;
    } catch {
      // Reported as a missing picture
    }
  }
  return pictures;
}

/** Inlines local <link rel="stylesheet"> files relative to baseDir without fetching any remote URL or expanding links inside HTML comments. */
export async function inlineLocalStylesheets(html: string, baseDir: string): Promise<string> {
  const tokenRegex = /<!--[\s\S]*?-->|<link\b(?=[^>]*\brel\s*=\s*["']?stylesheet\b)[^>]*>/gi;
  let result = '';
  let last = 0;
  for (const match of html.matchAll(tokenRegex)) {
    const token = match[0];
    const index = match.index!;
    result += html.slice(last, index);
    last = index + token.length;
    if (token.startsWith('<!--')) {
      result += token;
      continue;
    }
    const href = token.match(/\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const file = href && (await localFile(decode(href[1] ?? href[2] ?? ''), baseDir).catch(() => undefined));
    if (!file || path.extname(file).toLowerCase() !== '.css') {
      result += token;
      continue;
    }
    const media = token.match(/\smedia\s*=\s*(?:"([^"<>]*)"|'([^'"<>]*)')/i);
    let safeCss = await readTextFile(file).catch(() => '');
    // Loop until no </style sequence remains so nested sequences like </sty</stylele> cannot break out
    while (/<\/style/i.test(safeCss)) safeCss = safeCss.replace(/<\/style/gi, '');
    result += `<style${media ? ` media="${media[1] ?? media[2]}"` : ''}>${safeCss}</style>`;
  }
  return result + html.slice(last);
}

/** The page that gets printed may read nothing but itself, so the pictures and styles next to the document are put into it. */
export async function embedLocalFiles(html: string, baseDir: string): Promise<{ html: string; warnings: string[] }> {
  const found = new Map<string, string | undefined>();
  let missing = 0;
  for (const match of html.matchAll(PICTURES)) {
    const source = decode(match[2] ?? match[3] ?? '');
    if (!source || /^\s*data:/i.test(source)) continue;
    if (!found.has(source)) {
      const file = await localFile(source, baseDir).catch(() => undefined);
      const picture = file && (await fs.readFile(file).then((data) => toShown(data, BROWSERS_SHOW), () => undefined));
      found.set(source, picture ? `data:image/${picture.type};base64,${picture.data.toString('base64')}` : undefined);
    }
    if (!found.get(source)) missing++;
  }
  let result = html.replace(PICTURES, (all, start: string, double?: string, single?: string) => {
    const data = found.get(decode(double ?? single ?? ''));
    return data ? `${start}"${data}"` : all;
  });
  result = await inlineLocalStylesheets(result, baseDir);
  const warnings =
    missing > 0 ? [`有 ${missing} 张图片没有放进去：网络图片不会自动下载，本地图片需与文档保持原来的相对位置`] : [];
  return { html: result, warnings };
}

function stripBalancedFallback(xml: string): string {
  const regex = /<(\/?)mc:Fallback(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>/g;
  let out = '';
  let last = 0;
  let depth = 0;
  let start = -1;
  for (const m of xml.matchAll(regex)) {
    const token = m[0];
    const isClose = m[1] === '/';
    if (!isClose && token.endsWith('/>')) {
      if (depth === 0) {
        out += xml.slice(last, m.index!);
        last = m.index! + token.length;
      }
      continue;
    }
    if (!isClose) {
      if (depth === 0) start = m.index!;
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        out += xml.slice(last, start);
        last = m.index! + token.length;
        start = -1;
      }
    }
  }
  return out + xml.slice(last);
}

/** Pictures come out of Word in their full size; this gives them the size that they have in the document. */
export async function wordPictureSizes(html: string, docxPath: string): Promise<string> {
  const count = html.match(/<img\b/gi)?.length ?? 0;
  if (count === 0) return html;
  try {
    const rawXml = await (await JSZip.loadAsync(await fs.readFile(docxPath))).file('word/document.xml')?.async('string');
    const xml = rawXml ? stripBalancedFallback(rawXml) : undefined;
    const drawings = (xml?.match(/<w:drawing\b[\s\S]*?<\/w:drawing>/g) ?? []).filter((d) => /<a:blip\b/.test(d));
    if (drawings.length !== count) return html; // which size belongs to which picture is not known
    const widths = drawings.map((d) => Math.round(Number(d.match(/<wp:extent\b[^>]*\bcx="(\d+)"/)?.[1] ?? 0) / 9525));
    let i = 0;
    return html.replace(/<img\b/gi, (tag) => {
      const width = widths[i++];
      return width > 0 ? `${tag} width="${width}"` : tag;
    });
  } catch {
    return html;
  }
}
