import fs from 'node:fs/promises';
import { isUtf8 } from 'node:buffer';
import { guessLegacyCharset, homeCharset } from './legacyCharsets.js';

const DECLARED_CHARSET = /(?:<meta[^>]+charset\s*=\s*|<\?xml[^>]+encoding\s*=\s*|^@charset\s+)["']?([\w-]+)/i;

function tryDecode(buf: Uint8Array, label: string): string | null {
  try {
    return new TextDecoder(label).decode(buf);
  } catch {
    return null; // unknown label
  }
}

/** UTF-16 without a byte order mark: mostly-ASCII text has a NUL in every other byte. */
function guessBomlessUtf16(buf: Buffer): 'utf-16le' | 'utf-16be' | null {
  const len = Math.min(buf.length, 4096) & ~1;
  if (len < 4) return null;
  let evenNul = 0;
  let oddNul = 0;
  for (let i = 0; i < len; i += 2) {
    if (buf[i] === 0) evenNul++;
    if (buf[i + 1] === 0) oddNul++;
  }
  const pairs = len / 2;
  if (oddNul > pairs * 0.3 && evenNul < pairs * 0.02) return 'utf-16le';
  if (evenNul > pairs * 0.3 && oddNul < pairs * 0.02) return 'utf-16be';
  return null;
}

/** Letters outside today's alphabets, and accents without a letter. */
// oxlint-disable-next-line no-misleading-character-class -- accents on their own are what it looks for
const ODD_LETTER = /[\u013f\u0140\u0180-\u02ba\u02bd-\u0373\u03cf-\u03ff\u0460-\u052f\u0591-\u05c7]/;

/** True when a few broken bytes (a truncated tail, one corrupt character) sit in otherwise sound text. */
function isMostlyIntact(text: string): boolean {
  let bad = 0;
  let good = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0xfffd) bad++;
    else if (c > 0x7f) good++;
  }
  return bad * 20 <= good;
}

/** So many different characters do not turn out to be sound UTF-8 by chance, unless others next to them are not. */
const TOO_MANY_BY_CHANCE = 13;

/**
 * Whether what looks like UTF-8 may be a few words of Chinese in the old encoding, or one that fills a column: "目前" would
 * be "Ŀǰ", and "模式" would be "ģʽ". Within words of Latin letters, as in Pinyin or Vietnamese, such letters are meant.
 */
function maySayChinese(text: string): boolean {
  let others = 0;
  let odd = 0;
  let inWords = 0;
  const different = new Set<string>();
  for (const { 0: letter, index } of text.matchAll(/[^\0-\x7f\ufffd]/g)) {
    different.add(letter);
    others++;
    if (ODD_LETTER.test(letter)) odd++;
    if (/[a-z]/.test(text.slice(Math.max(0, index - 1), index + 2))) inWords++;
  }
  const broken = text.split('\ufffd').length - 1;
  return different.size < TOO_MANY_BY_CHANCE + broken * 2 && odd > 0 && odd * 3 >= others && inWords * 2 <= others;
}

/** Accented letters of Western single-byte text stand alone between ASCII letters; Chinese bytes come in pairs. */
function looksSingleByte(buf: Buffer): boolean {
  let runs = 0;
  let singles = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] < 0x80) continue;
    const start = i;
    while (i + 1 < buf.length && buf[i + 1] >= 0x80) i++;
    runs++;
    if (i === start) singles++;
  }
  return singles * 2 > runs;
}

/**
 * The encoding of a text: byte order mark, then UTF-8, then the charset the document declares, then the old encoding whose
 * everyday characters it is made of, then what programs on this computer write.
 */
function charsetOf(buf: Buffer, home: string): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  const utf16 = guessBomlessUtf16(buf);
  if (utf16) return utf16;

  const declared = buf.subarray(0, 2048).toString('latin1').match(DECLARED_CHARSET)?.[1];
  const text = new TextDecoder('utf-8').decode(buf);
  if (isMostlyIntact(text)) {
    if (/^utf-?8$/i.test(declared ?? '') || !maySayChinese(text) || guessLegacyCharset(buf, home) !== 'gb18030') return 'utf-8';
  }
  if (declared && !/^utf-?(8|16)/i.test(declared) && tryDecode(buf.subarray(0, 0), declared) !== null) return declared;

  const guessed = guessLegacyCharset(buf, home);
  if (guessed) return guessed;
  const [singleByte, eastAsian] = home.startsWith('windows-') ? [home, 'gb18030'] : ['windows-1252', home];
  if (singleByte === 'windows-1252' && !looksSingleByte(buf)) {
    const wide = tryDecode(buf, eastAsian);
    if (wide !== null && isMostlyIntact(wide)) return eastAsian;
  }
  return singleByte;
}

/** Decodes text of unknown encoding. The result never starts with a BOM. */
export function decodeText(buf: Buffer, home = homeCharset()): string {
  return new TextDecoder(charsetOf(buf, home)).decode(buf);
}

// Some programs write UTF-8 without saying so, and three bytes that belong together are hardly a coincidence
const isUnicode = (name: Buffer): boolean => isUtf8(name) && name.some((byte) => byte >= 0xe0);

/** The encoding of the names of files in one archive. Each alone is too short to tell, but all have the same. */
export function charsetOfNames(names: Buffer[], home = homeCharset()): string {
  const others = names.filter((name) => !isUnicode(name));
  return names.length > 0 && others.length === 0 ? 'utf-8' : charsetOf(Buffer.concat(others.flatMap((name) => [name, Buffer.from('\n')])), home);
}

export function decodeNames(names: Buffer[], home = homeCharset()): string[] {
  const charset = charsetOfNames(names, home);
  return names.map((name) => new TextDecoder(isUnicode(name) ? 'utf-8' : charset).decode(name));
}

export async function readTextFile(filePath: string): Promise<string> {
  return decodeText(await fs.readFile(filePath));
}

/** For previews: never holds more than `maxBytes` of a file in memory. */
export async function readTextStart(filePath: string, maxBytes: number): Promise<string> {
  const handle = await fs.open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(maxBytes), 0, maxBytes, 0);
    return decodeText(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

/** Excel only recognises UTF-8 in CSV/TSV files that start with a byte order mark. */
export function withBom(text: string): string {
  return text.startsWith('\uFEFF') ? text : `\uFEFF${text}`;
}

/** The first characters of a text. A plain slice would keep the whole text in memory for as long as the piece is used. */
export function startOf(text: string, characters: number): string {
  if (text.length <= characters) return text;
  return Buffer.from(text.slice(0, characters), 'utf16le').toString('utf16le');
}

/** Without making a list of all lines, which would take many times the memory of the text. */
export function countLines(text: string): number {
  let lines = 1;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) lines++;
  return lines;
}
