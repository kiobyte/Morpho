import { JAPANESE, KOREAN, SIMPLIFIED, TRADITIONAL } from './frequentCharacters.js';

/**
 * Tells old encodings apart by what the text turns into: read with the right one, nearly every character is one that people
 * use every day in that language; read with a wrong one, it is a rare character, a symbol or nothing at all.
 */

const SAMPLE_BYTES = 64 * 1024;

/** What a character says about the encoding it was read with. */
const FREQUENT = 1;
const EVERYDAY = 0.7;
const UNLIKELY = 0.2;
const RARE = 0;
const BROKEN = -1;

/** Below this average a reading is not believed. */
const LEAST_SCORE = 0.4;
/** What counts for the encoding that programs on this computer use themselves. */
const HOME_BONUS = 0.1;
/** What counts against encodings that nothing on this computer suggests. Shared among the characters: a few say little. */
const FOREIGN_MALUS = 0.3;
/** The same for those with one byte per character, where whole words have to fit. */
const FOREIGN_WORDS_MALUS = 0.15;

type Range = [firstLead: number, lastLead: number, firstTrail: number, lastTrail: number];

interface EastAsian {
  label: string;
  /** Where the encoding keeps its everyday characters. */
  everyday: Range[];
  frequent: string;
  /** Characters that belong to the language besides those. */
  also?: RegExp;
}

/** Signs that every encoding of East Asia has: quotes, wide letters, circled numbers, arrows, bullets, units, and the の of brand names. */
const SIGNS = /[\u3000-\u301f\u306e\uff01-\uff5e\uffe0-\uffe6\u00a4-\u00b7\u00d7\u00f7\u2014-\u203b\u2103-\u2299\u2460-\u249b\u2500-\u266a\u338e-\u33d5]/;
const KANA = /[\u3041-\u3096\u30a1-\u30fc]/;

const EAST_ASIAN: EastAsian[] = [
  { label: 'gb18030', everyday: [[0xb0, 0xd7, 0xa1, 0xfe]], frequent: SIMPLIFIED },
  { label: 'big5', everyday: [[0xa4, 0xc6, 0x40, 0x7e], [0xa4, 0xc5, 0xa1, 0xfe]], frequent: TRADITIONAL },
  { label: 'shift_jis', everyday: [[0x88, 0x97, 0x40, 0xfc]], frequent: JAPANESE, also: KANA },
  { label: 'euc-kr', everyday: [[0xb0, 0xc8, 0xa1, 0xfe]], frequent: KOREAN },
  { label: 'euc-jp', everyday: [[0xb0, 0xcf, 0xa1, 0xfe]], frequent: JAPANESE, also: KANA },
];

/** What Windows programs write in each language when they do not write Unicode. */
const BY_LANGUAGE: Array<[RegExp, string]> = [
  [/^zh-(Hant|TW|HK|MO)\b/i, 'big5'],
  [/^zh\b/i, 'gb18030'],
  [/^ja\b/i, 'shift_jis'],
  [/^ko\b/i, 'euc-kr'],
  [/^(ru|uk|be|bg|mk|kk|ky|sr-Cyrl)\b/i, 'windows-1251'],
  [/^(pl|cs|sk|hu|sl|hr|bs|ro|sq|sr)\b/i, 'windows-1250'],
  [/^el\b/i, 'windows-1253'],
  [/^(tr|az)\b/i, 'windows-1254'],
  [/^he\b/i, 'windows-1255'],
  [/^(ar|fa|ur)\b/i, 'windows-1256'],
  [/^(lt|lv|et)\b/i, 'windows-1257'],
  [/^vi\b/i, 'windows-1258'],
  [/^th\b/i, 'windows-874'],
];

const LATIN = new Set(['windows-1250', 'windows-1252', 'windows-1254', 'windows-1257', 'windows-1258']);

const characterValues = new Map<string, Map<string, number>>();

function valuesOf({ label, everyday, frequent }: EastAsian): Map<string, number> {
  let values = characterValues.get(label);
  if (!values) {
    values = new Map();
    const decoder = new TextDecoder(label);
    for (const [firstLead, lastLead, firstTrail, lastTrail] of everyday) {
      for (let lead = firstLead; lead <= lastLead; lead++) {
        for (let trail = firstTrail; trail <= lastTrail; trail++) {
          const text = decoder.decode(Uint8Array.of(lead, trail));
          if (text.length === 1 && text !== '\ufffd') values.set(text, EVERYDAY);
        }
      }
    }
    for (const char of frequent) values.set(char, FREQUENT);
    characterValues.set(label, values);
  }
  return values;
}

interface Reading {
  /** The average of what its characters outside ASCII say. */
  score: number;
  /** How many different ones there are. */
  different: number;
}

/** Collects what characters say. One that is in every line of a table does not count as often as it occurs. */
class Tally {
  private readonly seen = new Map<string, { value: number; count: number }>();

  add(char: string, value: number): void {
    const known = this.seen.get(char);
    if (known) known.count++;
    else this.seen.set(char, { value, count: 1 });
  }

  reading(): Reading {
    let sum = 0;
    let weights = 0;
    for (const { value, count } of this.seen.values()) {
      const weight = 1 + Math.log2(count);
      sum += value * weight;
      weights += weight;
    }
    return { score: weights === 0 ? 0 : sum / weights, different: this.seen.size };
  }
}

function readEastAsian(sample: Uint8Array, encoding: EastAsian): Reading {
  const values = valuesOf(encoding);
  const tally = new Tally();
  for (const char of new TextDecoder(encoding.label).decode(sample, { stream: true })) {
    if (char <= '\x7f') continue;
    if (char === '\ufffd') tally.add(char, BROKEN);
    else tally.add(char, values.get(char) ?? (encoding.also?.test(char) ? FREQUENT : SIGNS.test(char) ? EVERYDAY : RARE));
  }
  return tally.reading();
}

/** Quotes, dashes and the like next to words, and the others where people write them: 5 °C, 20 µm, ±3, № 5, 10 m². */
const WESTERN_SIGN =
  /\u00a0|(?<![^\x00-\x7f\p{L}\u00a0])(?:[\u00a1\u00a3\u00a7\u00a9\u00ab\u00ae\u00bb\u00bf\u201c-\u201e\u2013-\u2019\u2022\u2026\u20ac\u2122]|\u00b0(?=[CFK]?(?!\p{L}))|\u00b5(?=[A-Za-z]{1,2}(?!\p{L}))|[\u00b1-\u00b3\u00b7\u00b9\u00bc-\u00be\u00d7\u00f7\u2116](?!\p{L}))(?![^\x00-\x7f\p{L}\u00a0])/u;

/** For encodings with one byte per character: `valueOf` says how likely a word is, or a letter of it. */
function readWords(sample: Uint8Array, charset: string, valueOf: (word: string, letter: string) => number): Reading {
  const tally = new Tally();
  const text = new TextDecoder(charset).decode(sample);
  for (const { 0: piece, index } of text.matchAll(/\p{L}+|[^\x00-\x7f]/gu)) {
    if (/\p{L}/u.test(piece)) {
      for (const letter of piece) if (letter > '\x7f') tally.add(letter, valueOf(piece, letter));
    } else {
      const around = text.slice(Math.max(0, index - 1), index + 4);
      const isAtHome = new RegExp(WESTERN_SIGN.source, 'uy');
      isAtHome.lastIndex = index > 0 ? 1 : 0;
      tally.add(piece, isAtHome.test(around) ? EVERYDAY : /[\x80-\x9f]/.test(piece) ? BROKEN : UNLIKELY);
    }
  }
  return tally.reading();
}

/** Words in lower case, perhaps with a capital in front, or all in capitals. */
const cyrillicLetter = (word: string, letter: string): number => {
  const isFrequent = /[аеиоунтсрвлкмдпяё]/i.test(letter);
  if (/^[Ё-ЯҐ]{2,}$/.test(word)) return isFrequent ? EVERYDAY : UNLIKELY;
  if (!/^[Ё-ЯҐ]?[а-џґ]+$/.test(word) || /[ђ-ѕј-џ]/.test(letter)) return UNLIKELY;
  return isFrequent && word.length > 2 ? FREQUENT : EVERYDAY;
};

/** Accented letters inside words that are otherwise plain ones. */
const latinLetter = (word: string, letter: string): number => {
  if (letter === 'ƒ' || (!/^\p{Lu}?\p{Ll}+$/u.test(word) && !/^[\p{Lu}ß]+$/u.test(word))) return UNLIKELY;
  if (word.length === 1) return EVERYDAY;
  const accented = word.match(/[^\x00-\x7f]/g)!.length;
  return accented > (word.length + 1) / 2 ? UNLIKELY : word.length > 2 ? FREQUENT : EVERYDAY;
};

/** The encoding this computer's own programs use for text that is not Unicode. */
export function homeCharset(locale = Intl.DateTimeFormat().resolvedOptions().locale): string {
  return BY_LANGUAGE.find(([language]) => language.test(locale))?.[1] ?? 'windows-1252';
}

/** The encoding of text that is neither Unicode nor ASCII, or null when nothing fits well. */
export function guessLegacyCharset(bytes: Uint8Array, home: string): string | null {
  const first = bytes.findIndex((byte) => byte > 0x7f);
  if (first < 0) return null;
  const start = Math.max(0, first - 40);
  const sample = bytes.subarray(start, start + SAMPLE_BYTES);
  const isLatinHome = LATIN.has(home);
  // Greek, Hebrew, Arabic and Thai fill the same places as the others and only show by where the computer is
  if (home.startsWith('windows-') && home !== 'windows-1251' && !isLatinHome) return home;

  // Without a hint from the system, Chinese is the most likely one here
  const latin = isLatinHome ? home : 'windows-1252';
  const expected = isLatinHome ? [home, 'gb18030'] : [home];
  let best: string | null = null;
  let bestScore = LEAST_SCORE;
  const consider = (label: string, { score, different }: Reading, malus: number): void => {
    const total = score + (label === home ? HOME_BONUS : expected.includes(label) ? 0 : -malus / different);
    if (total <= bestScore) return;
    best = label;
    bestScore = total;
  };
  for (const encoding of EAST_ASIAN) consider(encoding.label, readEastAsian(sample, encoding), FOREIGN_MALUS);
  consider(latin, readWords(sample, latin, latinLetter), FOREIGN_WORDS_MALUS);
  consider('windows-1251', readWords(sample, 'windows-1251', cyrillicLetter), FOREIGN_WORDS_MALUS);
  return best;
}
