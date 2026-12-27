/**
 * Tells old encodings apart by what the text turns into: read with the right one, nearly every character is one that people
 * use every day in that language; read with a wrong one, it is a rare character, a symbol or nothing at all.
 */

const SAMPLE_BYTES = 64 * 1024;
/** Below this share of everyday characters a reading is not believed. */
const LEAST_SHARE = 0.6;
/** How much better another encoding has to fit than the one this computer uses itself. */
const HOME_BONUS = 0.1;

type Range = [firstLead: number, lastLead: number, firstTrail: number, lastTrail: number];

interface EastAsian {
  label: string;
  /** Where the encoding keeps its everyday characters. */
  common: Range[];
  /** Characters that belong to the language besides those. */
  also?: RegExp;
  /** Has to be in the text as well, where the everyday characters alone do not tell two encodings apart. */
  proof?: (text: string) => boolean;
}

const PUNCTUATION = /[\u3000-\u301f\uff01-\uff5e\u2014\u2018-\u201d\u2026\u00b7]/;
const KANA = /[\u3041-\u30ff]/;

/** Korean syllables lie where Chinese keeps everyday characters too, but these endings make up much of any Korean text. */
const KOREAN_ENDINGS = /[이다의는은을를가에고하지로한]/g;
const isKorean = (text: string): boolean => {
  const syllables = text.match(/[\uac00-\ud7a3]/g)?.length ?? 0;
  return syllables >= 4 && (text.match(KOREAN_ENDINGS)?.length ?? 0) >= syllables * 0.1;
};

const EAST_ASIAN: EastAsian[] = [
  { label: 'gb18030', common: [[0xb0, 0xd7, 0xa1, 0xfe]] },
  { label: 'big5', common: [[0xa4, 0xc6, 0x40, 0x7e], [0xa4, 0xc5, 0xa1, 0xfe]] },
  { label: 'shift_jis', common: [[0x88, 0x97, 0x40, 0xfc]], also: KANA },
  { label: 'euc-kr', common: [[0xb0, 0xc8, 0xa1, 0xfe]], proof: isKorean },
  { label: 'euc-jp', common: [[0xb0, 0xcf, 0xa1, 0xfe]], also: KANA, proof: (text) => KANA.test(text) },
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

const commonCharacters = new Map<string, Set<string>>();

function commonOf({ label, common }: EastAsian): Set<string> {
  let characters = commonCharacters.get(label);
  if (!characters) {
    characters = new Set();
    const decoder = new TextDecoder(label);
    for (const [firstLead, lastLead, firstTrail, lastTrail] of common) {
      for (let lead = firstLead; lead <= lastLead; lead++) {
        for (let trail = firstTrail; trail <= lastTrail; trail++) {
          const text = decoder.decode(Uint8Array.of(lead, trail));
          if (text.length === 1 && text !== '\ufffd') characters.add(text);
        }
      }
    }
    commonCharacters.set(label, characters);
  }
  return characters;
}

/** The share of everyday characters among everything that is not ASCII. */
function shareOfCommon(text: string, encoding: EastAsian): number {
  const common = commonOf(encoding);
  let all = 0;
  let known = 0;
  for (const char of text) {
    if (char <= '\x7f') continue;
    all++;
    if (common.has(char) || PUNCTUATION.test(char) || encoding.also?.test(char)) known++;
  }
  return all === 0 ? 0 : known / all;
}

/** Whole words in lower case, perhaps with a capital in front, as only Cyrillic gives when read as Windows-1251. */
function looksCyrillic(sample: Uint8Array): boolean {
  const text = new TextDecoder('windows-1251').decode(sample);
  let letters = 0;
  let inWords = 0;
  for (const [word] of text.matchAll(/[A-Za-z\u0400-\u04ff]+/g)) {
    const cyrillic = word.match(/[\u0400-\u04ff]/g)?.length ?? 0;
    letters += cyrillic;
    if (/^[\u0400-\u042f\u0490]?[\u0430-\u045f\u0491]{2,}$/.test(word)) inWords += cyrillic;
  }
  const others = text.match(/[^\x00-\x7f\u0400-\u04ff\u00a0\u00ab\u00bb\u2013-\u2026\u2116\u20ac\u00a7\u00b0]/g)?.length ?? 0;
  return inWords >= 3 && inWords >= letters * 0.5 && others <= letters * 0.1;
}

/** Accented letters inside words that are otherwise plain Latin ones. */
function looksLatin(sample: Uint8Array, charset: string): boolean {
  const text = new TextDecoder(charset).decode(sample);
  const accented = (word: string): number => word.match(/[^\x00-\x7f]/g)?.length ?? 0;
  let letters = 0;
  let inWords = 0;
  for (const [word] of text.matchAll(/\p{L}+/gu)) {
    letters += accented(word);
    if (/^\p{L}\p{Ll}{2,}$/u.test(word) && /[a-z]/.test(word)) inWords += accented(word);
  }
  const others = text.match(/[^\x00-\x7f\p{L}\u00a0-\u00bf\u2013-\u2026\u20ac\u2122]/gu)?.length ?? 0;
  return inWords > 0 && inWords >= letters * 0.5 && others <= letters * 0.1;
}

/** The encoding this computer's own programs use for text that is not Unicode. */
export function homeCharset(locale = Intl.DateTimeFormat().resolvedOptions().locale): string {
  return BY_LANGUAGE.find(([language]) => language.test(locale))?.[1] ?? 'windows-1252';
}

/** The encoding of text that is neither Unicode nor ASCII, or null when nothing fits well. */
export function guessLegacyCharset(bytes: Uint8Array, home: string): string | null {
  const first = bytes.findIndex((byte) => byte > 0x7f);
  if (first < 0) return null;
  const start = Math.max(0, first - 1);
  const sample = bytes.subarray(start, start + SAMPLE_BYTES);
  // Greek, Hebrew, Arabic and Thai fill the same places as the others and only show by where the computer is
  if (home.startsWith('windows-') && home !== 'windows-1251' && !LATIN.has(home)) return home;
  if (looksCyrillic(sample)) return 'windows-1251';
  const latin = LATIN.has(home) ? home : 'windows-1252';
  if (looksLatin(sample, latin)) return latin;

  // Without a hint from the system, Chinese is the most likely one here
  const preferred = EAST_ASIAN.some(({ label }) => label === home) ? home : 'gb18030';
  let best: string | null = null;
  let bestShare = LEAST_SHARE;
  for (const encoding of EAST_ASIAN) {
    const text = new TextDecoder(encoding.label).decode(sample, { stream: true });
    if (encoding.proof && !encoding.proof(text)) continue;
    // Something that only this language has weighs more than what the system suggests
    const share = shareOfCommon(text, encoding) + (encoding.label === preferred || encoding.proof ? HOME_BONUS : 0);
    if (share > bestShare || (share === bestShare && encoding.proof)) {
      best = encoding.label;
      bestShare = share;
    }
  }
  return best;
}
