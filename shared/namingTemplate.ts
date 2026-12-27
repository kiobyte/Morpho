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
  { id: 'default', template: '{name}', labelZh: '原文件名', labelEn: 'as the original' },
  { id: 'dims', template: '{name}_{width}x{height}', labelZh: '加上尺寸', labelEn: 'with size' },
  { id: 'date', template: '{name}_{date}', labelZh: '加上日期', labelEn: 'with date' },
  { id: 'seq', template: '{name}_{seq:03}', labelZh: '加上序号', labelEn: 'with number' },
  { id: 'date-seq', template: '{date}_{seq:03}_{name}', labelZh: '日期加序号', labelEn: 'date and number' },
];

/** What the parts of a rule are called where Chinese is read. Rules are stored and worked with in English. */
const IN_CHINESE = new Map([
  ['name', '原名'],
  ['width', '宽'],
  ['height', '高'],
  ['date', '日期'],
  ['time', '时间'],
  ['seq', '序号'],
  ['format', '格式'],
  ['ext', '后缀'],
  ['source', '原格式'],
]);
const IN_ENGLISH = new Map([...IN_CHINESE].map(([english, chinese]) => [chinese, english]));

/** The rule as it is written in the field: "{原名}_{日期}". */
export const templateInWords = (template: string, lang: 'zh' | 'en'): string =>
  lang === 'zh' ? template.replace(/\{([a-zA-Z]+)(?=(?::0?\d+)?\})/g, (part, key: string) => (IN_CHINESE.has(key.toLowerCase()) ? `{${IN_CHINESE.get(key.toLowerCase())}` : part)) : template;

/** The other way round. Both languages are understood. */
export const templateFromWords = (words: string): string =>
  words.replace(/\{([\u4e00-\u9fff]+)(?=(?::0?\d+)?\})/g, (part, key: string) => (IN_ENGLISH.has(key) ? `{${IN_ENGLISH.get(key)}` : part));

/** The rule cut into what is filled in and what stands between: "{name}_{seq:03}" is the name, "_" and the number. */
export function partsOfTemplate(template: string, lang: 'zh' | 'en'): Array<{ text: string; filled: boolean }> {
  return template
    .split(/(\{width\}\s*[x×]\s*\{height\}|\{[a-zA-Z]+(?::0?\d+)?\})/i)
    .filter(Boolean)
    .map((piece) => {
      const keys = [...piece.matchAll(/\{([a-zA-Z]+)(?::0?\d+)?\}/g)].map((m) => m[1].toLowerCase());
      if (keys.length === 0 || keys.some((key) => !IN_CHINESE.has(key))) return { text: piece, filled: false };
      if (keys.length === 2) return { text: lang === 'zh' ? '宽x高' : 'width x height', filled: true };
      return { text: lang === 'zh' ? IN_CHINESE.get(keys[0])! : { seq: 'number', ext: 'extension', source: 'old format' }[keys[0]] ?? keys[0], filled: true };
    });
}

export function stripOriginalExtension(originalName: string): string {
  const clean = originalName.replace(/[/\\]+/g, ' ').trim();
  const stem = clean
    .replace(/\.tar\.gz$/i, '')
    .replace(/\.b64\.txt$/i, '')
    .replace(/\.hex\.txt$/i, '')
    .replace(/\.uri\.txt$/i, '')
    .replace(/\.checksum\.json$/i, '')
    // "report v1.2" and "Dr. Smith" have no extension
    .replace(/(?<=.)\.(7z|3gp|3g2|[a-z][a-z0-9_+-]{0,14})$/i, '');
  return stem || 'mutabo-output';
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

/** Device names that Windows does not allow as file names, with or without an extension. */
const RESERVED_ON_WINDOWS = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?=\.|$)/i;

function sanitizeStem(raw: string): string {
  const cleaned = Array.from(
    raw
      .replace(/(^|[/\\])\.+(?=[/\\])/g, '$1') // "../"
      .replace(/^[/\\]+/, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/^[.\s]+/, '')
  )
    .slice(0, 140)
    .join('')
    .replace(/[.\s]+$/, '')
    .replace(RESERVED_ON_WINDOWS, '$1_');
  return cleaned || 'mutabo-output';
}

/** Stands for a token without a value until the separators around it are tidied up. */
const NO_VALUE = '\u0000';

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
    return `${sanitizeStem(fallbackStem)}.${cleanExt}`;
  }

  const now = ctx.now ?? new Date();
  const seqNum = Math.max(1, Math.floor(ctx.seq ?? 1));
  const hasDims = Boolean(ctx.width && ctx.width > 0 && ctx.height && ctx.height > 0);
  const valueOf = (key: string, padSpec?: string): string | undefined => {
    switch (key.toLowerCase()) {
      case 'name':
        return fallbackStem;
      case 'width':
        return hasDims ? String(Math.round(ctx.width!)) : undefined;
      case 'height':
        return hasDims ? String(Math.round(ctx.height!)) : undefined;
      case 'date':
        return formatDateToken(now);
      case 'time':
        return formatTimeToken(now);
      case 'format':
        return (ctx.targetFormat || cleanExt).toUpperCase();
      case 'ext':
        return cleanExt.toLowerCase();
      case 'source':
        return ctx.sourceFormat?.toLowerCase() || undefined;
      case 'seq': {
        const width = padSpec ? Math.min(8, Math.max(1, Number.parseInt(padSpec, 10) || 1)) : 1;
        return String(seqNum).padStart(width, '0');
      }
      default:
        return undefined;
    }
  };

  // Tokens without a value go first, together with the separators around them; those inside the name itself stay
  const token = /\{([a-zA-Z]+)(?::(0?\d+))?\}/g;
  let rendered = tpl
    .replace(hasDims ? /$^/ : /\{width\}\s*[x×]\s*\{height\}/gi, NO_VALUE)
    .replace(token, (match, key: string) => (valueOf(key) === undefined ? NO_VALUE : match))
    .replace(/[-_\s]*\u0000(?:[-_\s]*\u0000)*([-_\s]*)/g, (_gap, after: string, at: number) => (at === 0 ? '' : after))
    .replace(token, (_match, key: string, padSpec?: string) => valueOf(key, padSpec) ?? '');

  // Strip trailing extension if the user explicitly typed `.{ext}` at the end of template
  const extSuffix = `.${cleanExt.toLowerCase()}`;
  if (rendered.toLowerCase().endsWith(extSuffix)) {
    rendered = rendered.slice(0, rendered.length - extSuffix.length);
  }

  return `${sanitizeStem(/[^.\s]/.test(rendered) ? rendered : fallbackStem)}.${cleanExt}`;
}
