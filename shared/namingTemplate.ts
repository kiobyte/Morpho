export interface NamingTemplateContext {
  originalName: string;
  targetExt: string;
  targetFormat?: string;
  sourceFormat?: string;
  width?: number;
  height?: number;
  seq?: number;
  now?: Date;
}

export const DEFAULT_NAMING_TEMPLATE = '{name}';

export const NAMING_TEMPLATE_PRESETS: Array<{
  id: string;
  template: string;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'default', template: '{name}', labelZh: '原文件名', labelEn: 'Original Name' },
  { id: 'dims', template: '{name}_{width}x{height}', labelZh: '含尺寸分辨率', labelEn: 'With Dimensions' },
  { id: 'date', template: '{name}_{date}', labelZh: '含日期后缀', labelEn: 'With Date' },
  { id: 'seq', template: '{name}_{seq:03}', labelZh: '三位数序号', labelEn: '3-Digit Sequence' },
  { id: 'date-seq', template: '{date}_{seq:03}_{name}', labelZh: '日期 + 序号', labelEn: 'Date + Sequence' },
];

export function stripOriginalExtension(originalName: string): string {
  const clean = originalName.replace(/[/\\]+/g, ' ').trim();
  const stem = clean
    .replace(/\.tar\.gz$/i, '')
    .replace(/\.b64\.txt$/i, '')
    .replace(/\.hex\.txt$/i, '')
    .replace(/\.uri\.txt$/i, '')
    .replace(/\.checksum\.json$/i, '')
    .replace(/\.[^.]+$/, '');
  return stem || 'morpho-output';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDateToken(d: Date): string {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

function formatTimeToken(d: Date): string {
  return `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function sanitizeStem(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/\0/g, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/([_-])\1{2,}/g, '$1')
    .replace(/^[._\-\s]+|[._\-\s]+$/g, '')
    .trim()
    .slice(0, 140);
  if (cleaned && cleaned !== '.' && cleaned !== '..') {
    return cleaned;
  }
  const safeFallback = fallback
    .replace(/\0/g, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 120);
  return safeFallback || 'morpho-output';
}

/**
 * Render an output filename (with target extension) from a user naming template.
 * Supported tokens:
 *  - {name}: original file stem
 *  - {width}, {height}: output pixel dimensions (cleanly omitted if unavailable)
 *  - {date}: YYYYMMDD
 *  - {time}: HHmmss
 *  - {seq}, {seq:02}, {seq:03}, {seq:04}: 1-based batch sequence
 *  - {format}: target format uppercase
 *  - {ext}: target extension lowercase
 *  - {source}: source format lowercase
 */
export function formatOutputFilename(
  template: string | undefined,
  ctx: NamingTemplateContext
): string {
  const fallbackStem = stripOriginalExtension(ctx.originalName);
  const cleanExt = ctx.targetExt.replace(/^\.+/, '').replace(/[^a-zA-Z0-9.]/g, '') || 'bin';
  const tpl = (template ?? '').trim();

  if (!tpl || tpl === DEFAULT_NAMING_TEMPLATE) {
    return `${sanitizeStem(fallbackStem, 'morpho-output')}.${cleanExt}`;
  }

  const now = ctx.now ?? new Date();
  const seqNum = Math.max(1, Math.floor(ctx.seq ?? 1));
  const hasDims = Boolean(ctx.width && ctx.width > 0 && ctx.height && ctx.height > 0);
  const widthStr = hasDims ? String(Math.round(ctx.width!)) : '';
  const heightStr = hasDims ? String(Math.round(ctx.height!)) : '';
  const dateStr = formatDateToken(now);
  const timeStr = formatTimeToken(now);
  const fmtUpper = (ctx.targetFormat || cleanExt).toUpperCase();
  const srcLower = (ctx.sourceFormat || '').toLowerCase();

  let rendered = tpl;

  // Cleanly collapse "{width}x{height}" (and optional preceding separator) when dimensions don't exist
  if (!hasDims) {
    rendered = rendered.replace(/[-_\s]*\{width\}\s*[x×]\s*\{height\}/gi, '');
    rendered = rendered.replace(/[-_\s]*\{width\}/gi, '');
    rendered = rendered.replace(/[-_\s]*\{height\}/gi, '');
  }

  rendered = rendered.replace(/\{([a-zA-Z]+)(?::(0?\d+))?\}/g, (_match, rawKey: string, padSpec?: string) => {
    const key = rawKey.toLowerCase();
    switch (key) {
      case 'name':
        return fallbackStem;
      case 'width':
        return widthStr;
      case 'height':
        return heightStr;
      case 'date':
        return dateStr;
      case 'time':
        return timeStr;
      case 'format':
        return fmtUpper;
      case 'ext':
        return cleanExt.toLowerCase();
      case 'source':
        return srcLower;
      case 'seq': {
        const width = padSpec ? Math.min(8, Math.max(1, Number.parseInt(padSpec, 10) || 1)) : 1;
        return String(seqNum).padStart(width, '0');
      }
      default:
        return '';
    }
  });

  // Strip trailing extension if the user explicitly typed `.{ext}` at the end of template
  const extSuffix = `.${cleanExt.toLowerCase()}`;
  if (rendered.toLowerCase().endsWith(extSuffix)) {
    rendered = rendered.slice(0, rendered.length - extSuffix.length);
  }

  const finalStem = sanitizeStem(rendered, fallbackStem);
  return `${finalStem}.${cleanExt}`;
}
