import type { ConversionOptions } from '../../shared/types.js';

/** Widths in px at 96 dpi, as browsers count them */
export const PAPER = { A4: { width: 794, height: 1123 }, Letter: { width: 816, height: 1056 } };

export interface PrintLook {
  accent: string;
  fg: string;
  font: string;
  codeBg: string;
}

export function printLook(theme: ConversionOptions['pdfTheme'] = 'swiss'): PrintLook {
  if (theme === 'mono') {
    return { accent: '#e84514', fg: '#14171c', font: '"JetBrains Mono", "Consolas", "Microsoft YaHei", monospace', codeBg: '#f1f3f6' };
  }
  if (theme === 'classic') return { accent: '#1d4ed8', fg: '#1a1f28', font: '"Georgia", "SimSun", "Songti SC", serif', codeBg: '#f4f6f9' };
  return { accent: '#e84514', fg: '#14171c', font: '"Plus Jakarta Sans", "PingFang SC", "Microsoft YaHei", sans-serif', codeBg: '#f3f5f8' };
}

/** A line can break before and after these: Chinese, Japanese, Korean, full-width forms and emoji. */
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\ud83c-\ud87e][\udc00-\udfff]/g;

/** About as wide as the text is on paper, in em. On the safe side: too wide costs a little room, too narrow cuts words apart. */
function textWidth(text: string, mono: boolean): number {
  const wide = text.match(WIDE)?.length ?? 0;
  const capitals = mono ? 0 : (text.match(/[A-ZMWmw@%]/g)?.length ?? 0);
  return wide + (text.replace(WIDE, '').length - capitals) * (mono ? 0.64 : 0.62) + capitals * 0.8;
}

/** Longer words, such as web addresses, are broken instead of taking the room of the other columns. */
const LONGEST_WORD = 14;

/** Chinese could stand in a column of single characters, but nobody can read that. */
const READABLE_LINE = 6;

function widestWord(text: string, mono = false): number {
  let widest = Math.min(READABLE_LINE, text.match(WIDE)?.length ?? 0);
  for (const word of text.replace(WIDE, ' ').split(/\s+/)) if (word) widest = Math.max(widest, textWidth(word, mono));
  return widest;
}

export interface FittedTable {
  landscape: boolean;
  /** Of the normal size of text and spacing */
  scale: number;
  /** In per cent */
  widths: number[];
}

/**
 * Shares the width of the page among the columns so that every column is on it. Text gets smaller, and the page is turned
 * around, only as far as whole words need it.
 */
export function fitTable(rows: Iterable<string[]>, columnCount: number, room: { portrait: number; landscape: number }, fontSize: number, padding: number, mono: boolean): FittedTable {
  const word = Array<number>(columnCount).fill(1);
  const line = Array<number>(columnCount).fill(1);
  for (const row of rows) {
    for (let i = 0; i < columnCount; i++) {
      const text = row[i] ?? '';
      if (text.length <= word[i]) continue; // no character is wider than 1 em
      word[i] = Math.max(word[i], Math.min(LONGEST_WORD, widestWord(text, mono)));
      line[i] = Math.max(line[i], Math.min(60, textWidth(text, mono)));
    }
  }
  const needed = word.reduce((sum, w) => sum + w * fontSize + padding, 0);
  const landscape = room.portrait / needed < 0.8;
  const width = landscape ? room.landscape : room.portrait;
  const scale = Math.max(0.3, Math.min(1, width / needed));
  // Every column gets what its longest word needs, then more where text would go on in another line; the rest is for all
  const spare = Math.max(0, width - needed * scale);
  const wishes = line.map((l, i) => Math.max(0, l - word[i]) * fontSize * scale);
  const granted = Math.min(1, spare / Math.max(1, wishes.reduce((a, b) => a + b, 0)));
  const widths = word.map((w, i) => (w * fontSize + padding) * scale + wishes[i] * granted);
  const total = widths.reduce((a, b) => a + b, 0);
  return { landscape, scale, widths: widths.map((w) => (100 * w) / total) };
}

const TAGS = /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+|</gi;
const INLINE = /^(a|abbr|b|bdi|bdo|cite|code|del|em|font|i|ins|kbd|mark|q|s|samp|small|span|strike|strong|sub|sup|u|var)$/i;

/**
 * Makes the tables of a document narrow enough for the page, which would otherwise end in the middle of them. The widest get
 * a page of their own that is turned around.
 */
export function fitTablesOf(
  html: string,
  room: { portrait: number; landscape: number },
  fontSize: number,
  padding: number,
  mono: boolean,
  widePage: string | false = 'wide'
): string {
  if (!/<table\b/i.test(html)) return html;
  interface Open {
    at: number;
    hasStyle: boolean;
    widths: number[];
    column: number;
  }
  const open: Open[] = [];
  const attributes: Array<{ at: number; text: string }> = [];
  let cell: { at: number; plain: boolean; span: number; widest: number } | null = null;
  let word = '';
  const endWord = () => {
    if (cell && word) cell.widest = Math.max(cell.widest, widestWord(word, mono));
    word = '';
  };
  const endCell = () => {
    endWord();
    const table = open.at(-1);
    if (cell && table) {
      if (cell.widest > LONGEST_WORD && cell.plain) attributes.push({ at: cell.at, text: ' style="overflow-wrap: anywhere"' });
      const each = Math.min(LONGEST_WORD, cell.widest) / cell.span;
      for (let i = 0; i < cell.span; i++, table.column++) table.widths[table.column] = Math.max(table.widths[table.column] ?? 0, each);
    }
    cell = null;
  };
  for (const match of html.matchAll(TAGS)) {
    const [text, closing, name] = match;
    if (!name) {
      if (cell && !text.startsWith('<!--')) word += text.replace(/&(#?\w+);/g, (_all, entity) => (entity === 'nbsp' ? '\u00a0' : 'x'));
      continue;
    }
    const tag = name.toLowerCase();
    if (!INLINE.test(tag)) endWord();
    const nameEnd = match.index + 1 + name.length;
    if (tag === 'table' && !closing) {
      cell = null; // a table in a table: only what is around it no longer counts
      open.push({ at: nameEnd, hasStyle: /\sstyle\s*=/i.test(text), widths: [], column: 0 });
    } else if (tag === 'table') {
      endCell();
      const table = open.pop();
      const needed = table?.widths.reduce((sum, w) => sum + w * fontSize + padding, 0) ?? 0;
      if (table && !table.hasStyle && needed > room.portrait) {
        const wide = Boolean(widePage) && room.portrait / needed < 0.6 && open.length === 0;
        const fit = Math.max(0.3, (wide ? room.landscape : room.portrait) / needed).toFixed(3);
        attributes.push({ at: table.at, text: ` style="--fit: ${fit}${wide ? `; page: ${widePage}; width: ${room.landscape}px` : ''}"` });
      }
    } else if (tag === 'tr') {
      endCell();
      const table = open.at(-1);
      if (table) table.column = 0;
    } else if (tag === 'td' || tag === 'th') {
      endCell();
      const span = Number(text.match(/\scolspan\s*=\s*["']?(\d+)/i)?.[1] ?? 1);
      if (!closing) cell = { at: nameEnd, plain: !/\sstyle\s*=/i.test(text), span: Math.max(1, Math.min(200, span)), widest: 0 };
    }
  }
  attributes.sort((a, b) => a.at - b.at);
  let done = 0;
  const parts: string[] = [];
  for (const { at, text } of attributes) {
    parts.push(html.slice(done, at), text);
    done = at;
  }
  return parts.join('') + html.slice(done);
}
