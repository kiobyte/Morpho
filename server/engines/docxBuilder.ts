import fs from 'node:fs/promises';
import { Document, Packer, Paragraph, Tab, Table, TextRun } from 'docx';
import { htmlToContent } from 'docx/html';
import JSZip from 'jszip';
import sharp from 'sharp';
import { inlineLocalStylesheets, loadPictures } from './documentPictures.js';

const BODY_FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: 'Microsoft YaHei', cs: 'Calibri' };

const STYLESHEET = `
  h1, h2 { margin-top: 18pt; margin-bottom: 6pt; }
  h3, h4, h5, h6 { margin-top: 12pt; margin-bottom: 5pt; }
  p { margin-bottom: 8pt; }
  li { margin-bottom: 3pt; }
  code { font-family: Consolas; background-color: #f1f3f6; }
  pre { font-family: Consolas; font-size: 9.5pt; background-color: #f3f5f8; border-left: 1.5pt solid #64748b; padding-left: 8pt; margin-bottom: 8pt; }
  blockquote { color: #475569; border-left: 2.25pt solid #94a3b8; padding-left: 10pt; }
  table { border-collapse: collapse; margin-bottom: 8pt; }
  th, td { border: 0.5pt solid #d0d7de; padding: 4pt 7pt; }
  th { background-color: #f0f2f5; font-weight: bold; }
`;

interface Rgb {
  r: number;
  g: number;
  b: number;
  a: number;
}

const CSS_NAMED_COLORS: Record<string, string> = {
  black: '000000',
  white: 'FFFFFF',
  navy: '000080',
  darkblue: '00008B',
  mediumblue: '0000CD',
  blue: '0000FF',
  midnightblue: '191970',
  royalblue: '4169E1',
  steelblue: '4682B4',
  slateblue: '6A5ACD',
  darkslateblue: '483D8B',
  indigo: '4B0082',
  purple: '800080',
  rebeccapurple: '663399',
  darkviolet: '9400D3',
  darkmagenta: '8B008B',
  crimson: 'DC143C',
  darkred: '8B0000',
  maroon: '800000',
  firebrick: 'B22222',
  red: 'FF0000',
  darkgreen: '006400',
  green: '008000',
  forestgreen: '228B22',
  seagreen: '2E8B57',
  teal: '008080',
  darkcyan: '008B8B',
  darkslategray: '2F4F4F',
  darkslategrey: '2F4F4F',
  slategray: '708090',
  slategrey: '708090',
  dimgray: '696969',
  dimgrey: '696969',
  gray: '808080',
  grey: '808080',
  darkgray: 'A9A9A9',
  darkgrey: 'A9A9A9',
  silver: 'C0C0C0',
  lightgray: 'D3D3D3',
  lightgrey: 'D3D3D3',
  whitesmoke: 'F5F5F5',
  ivory: 'FFFFF0',
  snow: 'FFFAFA',
  ghostwhite: 'F8F8FF',
  aliceblue: 'F0F8FF',
  orange: 'FFA500',
  darkorange: 'FF8C00',
  gold: 'FFD700',
  yellow: 'FFFF00',
  cyan: '00FFFF',
  aqua: '00FFFF',
  magenta: 'FF00FF',
  brown: 'A52A2A',
  chocolate: 'D2691E',
  olive: '808000',
};

const WORD_HIGHLIGHT_HEX: Record<string, string> = {
  black: '000000',
  blue: '0000FF',
  cyan: '00FFFF',
  darkBlue: '000080',
  darkCyan: '008080',
  darkGray: '808080',
  darkGreen: '008000',
  darkMagenta: '800080',
  darkRed: '800000',
  darkYellow: '808000',
  green: '00FF00',
  lightGray: 'D3D3D3',
  magenta: 'FF00FF',
  red: 'FF0000',
  white: 'FFFFFF',
  yellow: 'FFFF00',
};

const clampByte = (n: number): number => Math.max(0, Math.min(255, Math.round(n)));
const toHexByte = (n: number): string => clampByte(n).toString(16).padStart(2, '0').toUpperCase();
const rgbToHex = ({ r, g, b }: { r: number; g: number; b: number }): string => `${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;

function hexToRgb(hex: string): { r: number; g: number; b: number } | undefined {
  if (!/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}

function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 1;
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function blendOverWhite({ r, g, b, a }: Rgb): { r: number; g: number; b: number } {
  const alpha = Math.max(0, Math.min(1, a));
  return {
    r: r * alpha + 255 * (1 - alpha),
    g: g * alpha + 255 * (1 - alpha),
    b: b * alpha + 255 * (1 - alpha),
  };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    hue < 60 ? [c, x, 0]
      : hue < 120 ? [x, c, 0]
        : hue < 180 ? [0, c, x]
          : hue < 240 ? [0, x, c]
            : hue < 300 ? [x, 0, c]
              : [c, 0, x];
  return { r: (r1 + m) * 255, g: (g1 + m) * 255, b: (b1 + m) * 255 };
}

function parseCssColorToken(raw: string): Rgb | undefined {
  const token = raw.trim().toLowerCase();
  if (!token || token === 'transparent' || token === 'none') return undefined;
  const named = CSS_NAMED_COLORS[token];
  if (named) {
    const rgb = hexToRgb(named)!;
    return { ...rgb, a: 1 };
  }
  const hex = token.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
  if (hex) {
    if (hex.length === 3 || hex.length === 4) {
      return {
        r: Number.parseInt(hex[0] + hex[0], 16),
        g: Number.parseInt(hex[1] + hex[1], 16),
        b: Number.parseInt(hex[2] + hex[2], 16),
        a: hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1,
      };
    }
    return {
      r: Number.parseInt(hex.slice(0, 2), 16),
      g: Number.parseInt(hex.slice(2, 4), 16),
      b: Number.parseInt(hex.slice(4, 6), 16),
      a: hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgbMatch = token.match(/^rgba?\(([^)]+)\)$/);
  if (rgbMatch) {
    const parts = rgbMatch[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3) return undefined;
    const channel = (v: string) => (v.endsWith('%') ? (Number.parseFloat(v) * 255) / 100 : Number.parseFloat(v));
    const [r, g, b] = parts.slice(0, 3).map(channel);
    const a = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3]);
    if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
  }
  const hslMatch = token.match(/^hsla?\(([^)]+)\)$/);
  if (hslMatch) {
    const parts = hslMatch[1].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3) return undefined;
    const h = Number.parseFloat(parts[0]);
    const s = Number.parseFloat(parts[1]) / 100;
    const l = Number.parseFloat(parts[2]) / 100;
    const a = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3]);
    if ([h, s, l, a].every(Number.isFinite)) return { ...hslToRgb(h, Math.max(0, Math.min(1, s)), Math.max(0, Math.min(1, l))), a };
  }
  return undefined;
}

function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    else if (depth === 0 && ch === separator) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function extractGradientFallbackColor(value: string, vars: Map<string, string>): string | undefined {
  const resolved = value.replace(/var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)/gi, (all, name: string, fallback?: string) =>
    vars.get(name) ?? fallback?.trim() ?? all
  );
  const startMatch = /(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.exec(resolved);
  if (!startMatch) return undefined;
  const open = startMatch.index + startMatch[0].length;
  let depth = 1;
  let end = open;
  for (; end < resolved.length && depth > 0; end++) {
    if (resolved[end] === '(') depth++;
    else if (resolved[end] === ')') depth--;
  }
  if (depth !== 0) return undefined;
  const inner = resolved.slice(open, end - 1);
  const stops: Rgb[] = [];
  for (const arg of splitTopLevel(inner, ',')) {
    const tokens = arg.trim().match(/(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]{3,8}\b|\b[a-z]+\b/gi) ?? [];
    for (const token of tokens) {
      const parsed = parseCssColorToken(token);
      if (parsed && parsed.a > 0.05) {
        stops.push(parsed);
        break;
      }
    }
  }
  if (stops.length === 0) return undefined;
  // Blend the first and last color stops so dark banners keep a representative solid Word shading
  const first = blendOverWhite(stops[0]);
  const last = blendOverWhite(stops[stops.length - 1]);
  return `#${rgbToHex({ r: (first.r + last.r) / 2, g: (first.g + last.g) / 2, b: (first.b + last.b) / 2 })}`;
}

function collectRootVars(html: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const [, css] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    for (const [, name, val] of css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) {
      if (!vars.has(name)) vars.set(name, val.trim());
    }
  }
  return vars;
}

function augmentDeclarationsWithGradientFallback(declarations: string, vars: Map<string, string>): string {
  if (!/gradient\(/i.test(declarations)) return declarations;
  const items = splitTopLevel(declarations, ';');
  let hasExplicitSolidBgColor = false;
  let lastBgGradientIndex = -1;
  let gradientFallback: string | undefined;
  let gradientImportant = false;

  items.forEach((raw, idx) => {
    const colon = raw.indexOf(':');
    if (colon < 0) return;
    const prop = raw.slice(0, colon).trim().toLowerCase();
    const val = raw.slice(colon + 1).trim();
    const important = /!important\s*$/i.test(val);
    const cleanVal = val.replace(/!important\s*$/i, '').trim();
    if (prop === 'background' || prop === 'background-image') {
      const color = extractGradientFallbackColor(cleanVal, vars);
      if (color) {
        lastBgGradientIndex = idx;
        gradientFallback = color;
        gradientImportant = important;
        if (prop === 'background') hasExplicitSolidBgColor = false;
      }
    } else if (prop === 'background-color') {
      const parsed = parseCssColorToken(cleanVal);
      if (parsed && parsed.a > 0.05) hasExplicitSolidBgColor = true;
    }
  });

  if (lastBgGradientIndex < 0 || !gradientFallback || hasExplicitSolidBgColor) return declarations;
  const suffix = gradientImportant ? ' !important' : '';
  items.splice(lastBgGradientIndex + 1, 0, ` background-color: ${gradientFallback}${suffix}`);
  return items.join(';');
}

/**
 * docx/html drops CSS gradients to `background-color: transparent`, which leaves white text on a dark
 * gradient banner invisible against Word's white page. Adding a solid fallback `background-color` keeps
 * banner shading intact in Word.
 */
function addGradientBackgroundFallbacks(html: string): string {
  if (!/gradient\(/i.test(html)) return html;
  const vars = collectRootVars(html);
  let out = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_all, open: string, css: string, close: string) => {
    const rewritten = css.replace(/\{([^{}]+)\}/g, (_block, body: string) => `{${augmentDeclarationsWithGradientFallback(body, vars)}}`);
    return `${open}${rewritten}${close}`;
  });
  out = out.replace(/(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (all, prefix: string, dbl?: string, sgl?: string) => {
    const raw = dbl ?? sgl ?? '';
    if (!/gradient\(/i.test(raw)) return all;
    const updated = augmentDeclarationsWithGradientFallback(raw, vars);
    return dbl !== undefined ? `${prefix}"${updated}"` : `${prefix}'${updated}'`;
  });
  return out;
}

/**
 * Rasterizes standalone inline <svg> blocks to PNG data URIs so charts and diagrams survive HTML -> Word
 * instead of being dropped as unsupported elements.
 */
async function rasterizeInlineSvgs(html: string): Promise<string> {
  if (!/<svg\b/i.test(html)) return html;
  const matches = [...html.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)];
  if (matches.length === 0) return html;
  let result = '';
  let last = 0;
  for (const match of matches) {
    const svg = match[0];
    const start = match.index!;
    result += html.slice(last, start);
    last = start + svg.length;
    if (/<(?:script|foreignObject)\b/i.test(svg)) {
      result += svg;
      continue;
    }
    try {
      const normalized = /\bxmlns\s*=/i.test(svg)
        ? svg
        : svg.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      const png = await sharp(Buffer.from(normalized, 'utf-8'), { density: 144 }).png().toBuffer();
      const { width } = await sharp(png).metadata();
      const displayWidth = width ? Math.min(600, Math.round(width / 2)) : undefined;
      const widthAttr = displayWidth ? ` width="${displayWidth}"` : '';
      result += `<img src="data:image/png;base64,${png.toString('base64')}"${widthAttr} alt="" />`;
    } catch {
      result += svg;
    }
  }
  return result + html.slice(last);
}

function adjustColorForContrast(fgHex: string, bgHex: string): string {
  const bgLum = relativeLuminance(bgHex);
  if (bgLum < 0.25) return 'F8FAFC';
  const rgb = hexToRgb(fgHex);
  if (!rgb) return '14171C';
  const max = Math.max(rgb.r, rgb.g, rgb.b);
  const min = Math.min(rgb.r, rgb.g, rgb.b);
  const saturation = max === 0 ? 0 : (max - min) / max;
  // White / near-white / pale gray becomes crisp dark ink
  if (saturation < 0.22 || min > 210) return '14171C';
  // Tinted pale colors are darkened proportionally while preserving hue
  for (let factor = 0.7; factor >= 0.1; factor -= 0.1) {
    const candidate = rgbToHex({ r: rgb.r * factor, g: rgb.g * factor, b: rgb.b * factor });
    if (contrastRatio(candidate, bgHex) >= 4.5) return candidate;
  }
  return '14171C';
}

function extractShadingFill(xmlSection: string): string | undefined {
  const match = xmlSection.match(/<w:shd\b[^>]*\bw:fill="([0-9a-f]{6})"/i);
  return match ? match[1].toUpperCase() : undefined;
}

function extractHighlightBg(rPrXml: string): string | undefined {
  const match = rPrXml.match(/<w:highlight\b[^>]*\bw:val="([^"]+)"/i);
  return match ? WORD_HIGHLIGHT_HEX[match[1]] : undefined;
}

/**
 * Ensures no text run in the generated Word document is invisible against its effective background
 * (e.g. white headings from dark-mode HTML body, image overlays, or remote stylesheets on Word's white page).
 */
async function ensureReadableDocxContrast(buffer: Buffer): Promise<{ buffer: Buffer; adjusted: number }> {
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) return { buffer, adjusted: 0 };
  const xml = await docFile.async('string');

  const cellBgStack: Array<string | undefined> = [];
  const paraStack: Array<{ bg: string | undefined; isHeading: boolean }> = [];
  let adjusted = 0;

  // Walk block and run tags in order while keeping all unrelated markup byte-identical
  const tokens = xml.matchAll(/<w:tc(?:\s[^>]*)?>|<\/w:tc>|<w:tcPr>[\s\S]*?<\/w:tcPr>|<w:p(?:\s[^>]*)?>|<\/w:p>|<w:pPr>[\s\S]*?<\/w:pPr>|<w:r(?:\s[^>]*)?>|<\/w:r>|<w:rPr>[\s\S]*?<\/w:rPr>/g);
  let out = '';
  let last = 0;
  let inRun = false;

  for (const match of tokens) {
    const token = match[0];
    const index = match.index!;
    out += xml.slice(last, index);
    last = index + token.length;

    if (token.startsWith('<w:tc') && !token.startsWith('<w:tcPr')) {
      cellBgStack.push(undefined);
      out += token;
    } else if (token === '</w:tc>') {
      cellBgStack.pop();
      out += token;
    } else if (token.startsWith('<w:tcPr>')) {
      const fill = extractShadingFill(token);
      if (cellBgStack.length > 0 && fill) cellBgStack[cellBgStack.length - 1] = fill;
      out += token;
    } else if (token.startsWith('<w:p') && !token.startsWith('<w:pPr')) {
      paraStack.push({ bg: undefined, isHeading: false });
      out += token;
    } else if (token === '</w:p>') {
      paraStack.pop();
      out += token;
    } else if (token.startsWith('<w:pPr>')) {
      const currentPara = paraStack.at(-1);
      if (currentPara) {
        currentPara.bg = extractShadingFill(token);
        currentPara.isHeading = /<w:pStyle\b[^>]*\bw:val="Heading[1-6]"/i.test(token);
      }
      out += token;
    } else if (token.startsWith('<w:r') && !token.startsWith('<w:rPr')) {
      inRun = true;
      const currentPara = paraStack.at(-1);
      const cellBg = [...cellBgStack].reverse().find(Boolean);
      const effectiveBg = currentPara?.bg ?? cellBg ?? 'FFFFFF';
      const hasRPrNext = xml.startsWith('<w:rPr>', last);
      if (!hasRPrNext && currentPara?.isHeading && relativeLuminance(effectiveBg) < 0.18) {
        adjusted++;
        out += `${token}<w:rPr><w:color w:val="FFFFFF"/></w:rPr>`;
      } else {
        out += token;
      }
    } else if (token === '</w:r>') {
      inRun = false;
      out += token;
    } else if (token.startsWith('<w:rPr>') && inRun) {
      const currentPara = paraStack.at(-1);
      const cellBg = [...cellBgStack].reverse().find(Boolean);
      const runBg = extractHighlightBg(token) ?? extractShadingFill(token);
      const effectiveBg = runBg ?? currentPara?.bg ?? cellBg ?? 'FFFFFF';
      const colorMatch = token.match(/<w:color\b[^>]*\bw:val="([0-9a-f]{6})"[^>]*\/?>/i);
      if (colorMatch) {
        const fg = colorMatch[1].toUpperCase();
        if (contrastRatio(fg, effectiveBg) < 2.2) {
          const replacement = adjustColorForContrast(fg, effectiveBg);
          adjusted++;
          out += token.replace(colorMatch[0], colorMatch[0].replace(colorMatch[1], replacement));
          continue;
        }
      } else if (currentPara?.isHeading && relativeLuminance(effectiveBg) < 0.18) {
        // Word's built-in Heading1..6 styles use dark blue text, which becomes illegible on dark shading
        adjusted++;
        out += token.replace('</w:rPr>', '<w:color w:val="FFFFFF"/></w:rPr>');
        continue;
      }
      out += token;
    } else {
      out += token;
    }
  }
  out += xml.slice(last);

  if (adjusted === 0) return { buffer, adjusted: 0 };
  zip.file('word/document.xml', out);
  return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), adjusted };
}

async function writeDocx(children: Array<Paragraph | Table>, outputPath: string, checkContrast = false): Promise<number> {
  const doc = new Document({
    styles: { default: { document: { run: { font: BODY_FONT, size: 22 } } } },
    sections: [{ children: children.length > 0 ? children : [new Paragraph('')] }],
  });
  let buffer = await Packer.toBuffer(doc);
  let adjusted = 0;
  if (checkContrast) {
    const checked = await ensureReadableDocxContrast(buffer);
    buffer = checked.buffer;
    adjusted = checked.adjusted;
  }
  await fs.writeFile(outputPath, buffer);
  return adjusted;
}

export async function buildDocxFromHtml(
  html: string,
  outputPath: string,
  baseDir: string,
  useDefaultLook = true
): Promise<string[]> {
  let prepared = await inlineLocalStylesheets(html, baseDir);
  prepared = await rasterizeInlineSvgs(prepared);
  prepared = addGradientBackgroundFallbacks(prepared);

  const images = await loadPictures(prepared, baseDir);
  let missingImages = 0;
  let leftOut = 0;
  let invalidMath = 0;
  let tooDeep = 0;
  const content = htmlToContent(prepared, {
    stylesheet: useDefaultLook ? STYLESHEET : undefined,
    images: (source) => images[source],
    onWarning: ({ code }) => {
      if (code === 'missing-image' || code === 'unsupported-image') missingImages++;
      else if (code === 'unsupported-element') leftOut++;
      else if (code === 'invalid-math') invalidMath++;
      else if (code === 'too-deep') tooDeep++;
    },
  });
  const adjustedColors = await writeDocx([...content], outputPath, true);
  const warnings: string[] = [];
  if (missingImages > 0) warnings.push(`有 ${missingImages} 张图片未放入 Word：网络图片不会自动下载，本地图片需与文档保持原来的相对位置`);
  if (leftOut > 0) warnings.push(`有 ${leftOut} 处内容（如视频、内嵌网页）Word 无法显示，已略去`);
  if (invalidMath > 0) warnings.push(`有 ${invalidMath} 处数学公式无法解析为 Word 公式，已保留纯文本`);
  if (tooDeep > 0) warnings.push('网页嵌套层级过深，部分深层内容仅保留文字，未保留样式');
  if (adjustedColors > 0) warnings.push('部分浅色或低对比度文字颜色已自动调整，避免在 Word 页面上看不见');
  return warnings;
}

/** Plain text stays plain: one paragraph per line, with its indentation, tabs and symbols. */
export async function buildDocxFromText(text: string, outputPath: string): Promise<void> {
  const paragraphs = text.split(/\r\n|\r|\n/).map((line) => {
    // Control characters are not allowed in XML and would make Word reject the file
    const parts = line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').split('\t');
    const children = parts.flatMap((part, i) => (i === 0 ? [part] : [new Tab(), part])).filter((part) => part !== '');
    return new Paragraph({ children: children.length > 0 ? [new TextRun({ children })] : [], spacing: { after: 0 } });
  });
  await writeDocx(paragraphs, outputPath);
}
