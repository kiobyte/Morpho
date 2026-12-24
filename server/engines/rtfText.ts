/** Plain-text extraction for RTF, used when LibreOffice is not needed or not installed. */

const CHARSET_ENCODINGS: Record<number, string> = {
  128: 'shift_jis',
  129: 'euc-kr',
  134: 'gb18030',
  136: 'big5',
  161: 'windows-1253',
  162: 'windows-1254',
  163: 'windows-1258',
  177: 'windows-1255',
  178: 'windows-1256',
  186: 'windows-1257',
  204: 'windows-1251',
  222: 'windows-874',
  238: 'windows-1250',
};

const CODEPAGE_ENCODINGS: Record<number, string> = {
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gb18030',
  949: 'euc-kr',
  950: 'big5',
  10000: 'macintosh',
  65001: 'utf-8',
};

const DOUBLE_BYTE = new Set(['shift_jis', 'euc-kr', 'gb18030', 'big5']);
const SYMBOL_CHARSET = 2;

/** Groups that hold document data rather than text. Groups marked `\*` are skipped as well, except text boxes. */
const NON_TEXT_GROUPS = new Set([
  'colortbl', 'stylesheet', 'info', 'pict', 'objdata', 'nonshppict', 'shprslt', 'sp', 'fldinst', 'filetbl',
  'listtable', 'listoverridetable', 'revtbl', 'rsidtbl', 'generator', 'themedata', 'colorschememapping', 'datastore',
  'latentstyles', 'xmlnstbl', 'mmathPr', 'bkmkstart', 'bkmkend', 'template',
  'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf',
]);

const SYMBOL_WORDS = new Map(Object.entries({
  par: '\n', line: '\n', sect: '\n', page: '\n', row: '\n', nestrow: '\n',
  tab: '\t', cell: '\t', nestcell: '\t',
  emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”',
  emspace: '\u2003', enspace: '\u2002',
}));

interface GroupState {
  skip: boolean;
  hidden: boolean;
  inFontTable: boolean;
  font: number;
  /** How many fallback characters follow each \uN */
  uc: number;
}

function decodeBytes(bytes: number[], encoding: string, fatal = false): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

/** @param rtf the file read as latin1, so that every character stands for one byte */
export function rtfToPlainText(rtf: string): string {
  let out = '';
  let state: GroupState = { skip: false, hidden: false, inFontTable: false, font: -1, uc: 1 };
  const stack: GroupState[] = [];
  const fontCharsets = new Map<number, number>();
  let documentEncoding = 'windows-1252';
  let defaultFont = -1;
  let pending: number[] = []; // bytes of the current 8-bit run
  let fallbackToSkip = 0;
  let groupJustOpened = false;
  let starred = false;

  const fontEncoding = (): string | undefined => CHARSET_ENCODINGS[fontCharsets.get(state.font) ?? 0];

  const flush = () => {
    if (pending.length === 0) return;
    const bytes = pending;
    pending = [];
    if (fontCharsets.get(state.font) === SYMBOL_CHARSET) {
      out += bytes.map((b) => (b === 0xb7 ? '•' : String.fromCharCode(b))).join('');
      return;
    }
    const own = fontEncoding();
    // Word leaves the Latin font active for East Asian runs, so the document code page is tried first there
    const text =
      (own && decodeBytes(bytes, own)) ??
      decodeBytes(bytes, documentEncoding, true) ??
      decodeBytes(bytes, 'windows-1252');
    out += text ?? '';
  };

  /** True when the byte run ends in the first half of a double-byte character. */
  const endsInLeadByte = (): boolean => {
    let i = 0;
    while (i < pending.length) i += pending[i] >= 0x81 ? 2 : 1;
    return i > pending.length;
  };

  const emit = (text: string) => {
    if (fallbackToSkip > 0) {
      fallbackToSkip--;
      return;
    }
    if (state.skip || state.hidden || state.inFontTable) return;
    flush();
    out += text;
  };

  const emitByte = (byte: number) => {
    if (fallbackToSkip > 0) {
      fallbackToSkip--;
      return;
    }
    if (state.skip || state.hidden || state.inFontTable) return;
    pending.push(byte);
  };

  let i = 0;
  while (i < rtf.length) {
    const ch = rtf[i];

    if (ch === '{') {
      flush();
      fallbackToSkip = 0;
      stack.push({ ...state });
      groupJustOpened = true;
      starred = false;
      i++;
      continue;
    }
    if (ch === '}') {
      flush();
      fallbackToSkip = 0;
      state = stack.pop() ?? state;
      groupJustOpened = false;
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (ch !== '\\') {
      groupJustOpened = false;
      const code = rtf.charCodeAt(i);
      const own = fontEncoding();
      const isTrailByte = code >= 0x40 && code < 0x7f && own !== undefined && DOUBLE_BYTE.has(own) && endsInLeadByte();
      if (code >= 0x80 || isTrailByte) emitByte(code);
      else emit(ch);
      i++;
      continue;
    }

    // Control symbol
    const next = rtf[i + 1] ?? '';
    if (!/[a-zA-Z]/.test(next)) {
      i += 2;
      if (next === '*') {
        starred = groupJustOpened;
        continue;
      }
      groupJustOpened = false;
      if (next === "'") {
        const byte = Number.parseInt(rtf.slice(i, i + 2), 16);
        i += 2;
        if (Number.isFinite(byte)) emitByte(byte);
      } else if (next === '\\' || next === '{' || next === '}') emit(next);
      else if (next === '~') emit(' ');
      else if (next === '_') emit('-');
      else if (next === '\r' || next === '\n') emit('\n');
      continue;
    }

    // Control word: letters, an optional number, and one optional space that belongs to it
    let end = i + 1;
    while (end < rtf.length && /[a-zA-Z]/.test(rtf[end])) end++;
    const word = rtf.slice(i + 1, end);
    const numberMatch = /^-?\d{1,10}/.exec(rtf.slice(end, end + 11));
    const param = numberMatch ? Number(numberMatch[0]) : undefined;
    if (numberMatch) end += numberMatch[0].length;
    if (rtf[end] === ' ') end++;
    i = end;

    const opensGroup = groupJustOpened;
    groupJustOpened = false;
    if (opensGroup) {
      if (word === 'fonttbl') state.inFontTable = true;
      else if (NON_TEXT_GROUPS.has(word) || (starred && word !== 'shpinst')) state.skip = true;
    }
    starred = false;

    if (word === 'bin') {
      i += Math.max(0, param ?? 0);
    } else if (word === 'u' && param !== undefined) {
      fallbackToSkip = 0;
      emit(String.fromCharCode(param & 0xffff));
      fallbackToSkip = state.uc;
    } else if (word === 'uc') {
      state.uc = Math.max(0, param ?? 1);
    } else if (word === 'ansicpg') {
      documentEncoding = CODEPAGE_ENCODINGS[param ?? 0] ?? `windows-${param}`;
    } else if (word === 'mac') {
      documentEncoding = 'macintosh';
    } else if (word === 'deff') {
      defaultFont = param ?? -1;
      state.font = defaultFont;
    } else if (word === 'f' && param !== undefined) {
      flush();
      state.font = param;
    } else if (word === 'fcharset') {
      if (state.inFontTable) fontCharsets.set(state.font, param ?? 0);
    } else if (word === 'plain') {
      flush();
      state.font = defaultFont;
      state.hidden = false;
    } else if (word === 'v' || word === 'deleted') {
      flush();
      state.hidden = param !== 0;
    } else {
      const symbol = SYMBOL_WORDS.get(word);
      if (symbol) emit(symbol);
    }
  }
  flush();

  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
