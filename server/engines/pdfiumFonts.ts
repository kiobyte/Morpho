import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WrappedPdfiumModule } from '@embedpdf/pdfium';

/** The package's typings omit the heap view that Emscripten exposes at runtime. */
export type PdfiumModule = WrappedPdfiumModule & { pdfium: { readonly HEAPU8: Uint8Array } };

/**
 * PDFium only ships Latin base-14 substitutes. PDFs that reference CJK (or Cyrillic, Thai...) fonts without
 * embedding them would render as blank pages, so we hand PDFium the operating system's own fonts on demand
 * through its FPDF_SYSFONTINFO callback interface.
 */

const CHARSET_SHIFTJIS = 128;
const CHARSET_HANGUL = 129;
const CHARSET_GB2312 = 134;
const CHARSET_BIG5 = 136;

/** Charsets whose glyphs exist in ordinary Western system fonts but not in PDFium's built-in substitutes. */
const EXTENDED_LATIN_CHARSETS = new Set([161, 162, 163, 177, 178, 186, 204, 222, 238]);

const TABLE_TTCF = 0x74746366;

type FontStyle = 'sans' | 'serif' | 'kai' | 'fangsong';

function windowsFont(name: string): string {
  return path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'Fonts', name);
}

function userWindowsFont(name: string): string {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts', name);
}

function windowsFonts(...names: string[]): string[] {
  return names.flatMap((n) => [windowsFont(n), userWindowsFont(n)]);
}

const FALLBACK_CJK = [
  ...windowsFonts('NotoSansCJK-Regular.ttc'),
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
  '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
];

const MAC_CJK = [
  '/System/Library/Fonts/STHeiti Medium.ttc',
  '/System/Library/Fonts/STHeiti Light.ttc',
  '/System/Library/Fonts/Supplemental/Songti.ttc',
  '/System/Library/Fonts/Hiragino Sans GB.ttc',
  '/Library/Fonts/Arial Unicode.ttf',
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
];

const SIMPLIFIED: Record<FontStyle, string[]> = {
  sans: windowsFonts('msyh.ttc', 'simhei.ttf', 'Deng.ttf', 'simsun.ttc'),
  serif: windowsFonts('simsun.ttc', 'msyh.ttc', 'simhei.ttf'),
  kai: windowsFonts('simkai.ttf', 'simsun.ttc', 'msyh.ttc'),
  fangsong: windowsFonts('simfang.ttf', 'simsun.ttc', 'msyh.ttc'),
};

function candidatesFor(charset: number, style: FontStyle): string[] {
  const simplified = SIMPLIFIED[style];
  switch (charset) {
    case CHARSET_GB2312:
      return [...simplified, ...(style === 'serif' ? ['/System/Library/Fonts/Supplemental/Songti.ttc'] : []), ...MAC_CJK, ...FALLBACK_CJK];
    case CHARSET_BIG5:
      return [...windowsFonts('msjh.ttc', 'mingliu.ttc'), ...simplified, ...MAC_CJK, ...FALLBACK_CJK];
    case CHARSET_SHIFTJIS:
      return [
        ...(style === 'serif' ? windowsFonts('msmincho.ttc', 'yumin.ttf') : []),
        ...windowsFonts('msgothic.ttc', 'YuGothR.ttc', 'meiryo.ttc'),
        ...simplified,
        '/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc',
        ...MAC_CJK,
        '/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf',
        ...FALLBACK_CJK,
      ];
    case CHARSET_HANGUL:
      return [
        ...windowsFonts('malgun.ttf', 'batang.ttc', 'gulim.ttc'),
        '/System/Library/Fonts/AppleSDGothicNeo.ttc',
        ...MAC_CJK,
        ...FALLBACK_CJK,
      ];
    default:
      return [
        ...windowsFonts(style === 'serif' ? 'times.ttf' : 'arial.ttf', 'segoeui.ttf', 'tahoma.ttf', 'LeelawUI.ttf'),
        '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
        '/Library/Fonts/Arial Unicode.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
      ];
  }
}

const CJK_FACE_HINTS: Array<{ pattern: RegExp; charset: number; style: FontStyle }> = [
  { pattern: /kaiti|simkai|stkai|楷/i, charset: CHARSET_GB2312, style: 'kai' },
  { pattern: /fangsong|simfang|stfang|仿宋/i, charset: CHARSET_GB2312, style: 'fangsong' },
  { pattern: /simsun|nsimsun|stsong|songti|sun-?exta|宋/i, charset: CHARSET_GB2312, style: 'serif' },
  { pattern: /simhei|yahei|dengxian|stheiti|heiti|pingfang|sourcehans?anssc|notosanscjk ?sc|黑|等线/i, charset: CHARSET_GB2312, style: 'sans' },
  { pattern: /mingliu|jhenghei|msung|mhei|細明|微軟正黑/i, charset: CHARSET_BIG5, style: 'serif' },
  { pattern: /mincho|gothic|meiryo|kozmin|kozgo|heiseimin|heiseikaku/i, charset: CHARSET_SHIFTJIS, style: 'sans' },
  { pattern: /malgun|batang|gulim|dotum|hysmyeongjo|hygothic/i, charset: CHARSET_HANGUL, style: 'sans' },
];

interface LoadedFont {
  data: Uint8Array;
  isCollection: boolean;
  firstFaceOffset: number;
  faceName: string;
  charset: number;
}

const readUint32BE = (data: Uint8Array, offset: number): number =>
  ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;

function loadFontFile(filePath: string, charset: number): LoadedFont | null {
  try {
    const data = new Uint8Array(readFileSync(filePath));
    if (data.length < 16) return null;
    const isCollection = readUint32BE(data, 0) === TABLE_TTCF;
    return {
      data,
      isCollection,
      firstFaceOffset: isCollection ? readUint32BE(data, 12) : 0,
      faceName: path.basename(filePath).replace(/\.[^.]+$/, ''),
      charset,
    };
  } catch {
    return null;
  }
}

/** Copies one sfnt table (or the whole font for tag 0) the way PDFium's GetFontData contract expects. */
function readFontTable(font: LoadedFont, tag: number): Uint8Array | null {
  if (tag === TABLE_TTCF) return font.isCollection ? font.data : null;
  // PDFium derives the face index inside a collection from (collection size - size of this answer)
  if (tag === 0) return font.isCollection ? font.data.subarray(font.firstFaceOffset) : font.data;

  const base = font.firstFaceOffset;
  const tableCount = (font.data[base + 4] << 8) | font.data[base + 5];
  for (let i = 0; i < tableCount; i++) {
    const record = base + 12 + i * 16;
    if (record + 16 > font.data.length) return null;
    if (readUint32BE(font.data, record) === tag) {
      const offset = readUint32BE(font.data, record + 8);
      const length = readUint32BE(font.data, record + 12);
      return font.data.subarray(offset, offset + length);
    }
  }
  return null;
}

/** Registers the system font bridge. Must run right after the PDFium library is initialised. */
export function installSystemFontBridge(module: PdfiumModule): void {
  const rt = module.pdfium;
  const fontsByPath = new Map<string, number>();
  const fontsByHandle = new Map<number, LoadedFont>();
  let nextHandle = 1;

  const mapFont = (charset: number, face: string): number => {
    const hint = CJK_FACE_HINTS.find((h) => h.pattern.test(face));
    const isCjkCharset = [CHARSET_GB2312, CHARSET_BIG5, CHARSET_SHIFTJIS, CHARSET_HANGUL].includes(charset);
    if (!hint && !isCjkCharset && !EXTENDED_LATIN_CHARSETS.has(charset)) return 0; // built-in substitutes are fine

    const wantedCharset = isCjkCharset ? charset : (hint?.charset ?? charset);
    const style = hint?.style ?? (/times|serif|roman|song|ming/i.test(face) ? 'serif' : 'sans');
    for (const candidate of candidatesFor(wantedCharset, style)) {
      const known = fontsByPath.get(candidate);
      if (known) return known;
      if (!existsSync(candidate)) continue;
      const font = loadFontFile(candidate, wantedCharset);
      if (!font) continue;
      const handle = nextHandle++;
      fontsByPath.set(candidate, handle);
      fontsByHandle.set(handle, font);
      return handle;
    }
    return 0;
  };

  const noop = rt.addFunction(() => {}, 'vi');
  const enumFonts = rt.addFunction(() => {}, 'vii');
  const mapFontPtr = rt.addFunction(
    (_self: number, _weight: number, _italic: number, charset: number, _pitch: number, facePtr: number) =>
      mapFont(charset, facePtr ? rt.UTF8ToString(facePtr) : ''),
    'iiiiiiii'
  );
  const getFont = rt.addFunction((_self: number, facePtr: number) => mapFont(-1, facePtr ? rt.UTF8ToString(facePtr) : ''), 'iii');
  const getFontData = rt.addFunction((_self: number, handle: number, tag: number, buffer: number, size: number) => {
    const font = fontsByHandle.get(handle);
    const table = font ? readFontTable(font, tag >>> 0) : null;
    if (!table) return 0;
    if (buffer && size >= table.length) rt.HEAPU8.set(table, buffer);
    else if (buffer && tag >>> 0 === TABLE_TTCF) rt.HEAPU8.set(table.subarray(0, size), buffer); // checksum probe
    return table.length;
  }, 'iiiiii');
  const getFaceName = rt.addFunction((_self: number, handle: number, buffer: number, size: number) => {
    const name = fontsByHandle.get(handle)?.faceName;
    if (!name) return 0;
    const bytes = Buffer.from(`${name}\0`, 'utf-8');
    if (buffer && size >= bytes.length) rt.HEAPU8.set(bytes, buffer);
    return bytes.length;
  }, 'iiiii');
  const getCharset = rt.addFunction((_self: number, handle: number) => fontsByHandle.get(handle)?.charset ?? 1, 'iii');
  const deleteFont = rt.addFunction(() => {}, 'vii');

  // struct FPDF_SYSFONTINFO { int version; + 8 function pointers }
  const struct = rt.wasmExports.malloc(9 * 4);
  [1, noop, enumFonts, mapFontPtr, getFont, getFontData, getFaceName, getCharset, deleteFont].forEach((value, i) =>
    rt.setValue(struct + i * 4, value, 'i32')
  );
  module.FPDF_SetSystemFontInfo(struct);
}
