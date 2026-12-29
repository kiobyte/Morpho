import fs from 'node:fs/promises';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import { readZipDirectory } from '../registry/containerDirectory.js';
import { toShown, BROWSERS_SHOW } from './documentPictures.js';
import { DAMAGED_FILE } from './plainFailure.js';
import { decodeText } from './textDecoding.js';
import { assertSoundZip } from './zipCheck.js';

/** An e-book as one web page: its look first, then one section for every file of it, in reading order. */
export interface Ebook {
  html: string;
  warnings: string[];
}

/** Everything is held in memory at once, pictures included. */
const MAX_UNPACKED_BYTES = 1024 ** 3;

/** Ways to make the fonts of a book useless outside of it. The text stays readable. */
const FONT_LOCKS = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];

/** Descriptions may contain ">". */
const PICTURE = /<img\b(?:"[^"]*"|'[^']*'|[^<>"'])*>|<img\b[^<>]*>/gi;
const PICTURE_IN_DRAWING = /<(?:[\w-]+:)?image\b(?:"[^"]*"|'[^']*'|[^<>"'])*>/gi;
const LINK_IN_DRAWING = /\s(?:[\w-]+:)?href\s*=\s*("[^"]*"|'[^']*')/i;

/** A page that is nothing but a drawing, which picture books have. */
function isDrawing(source: string): boolean {
  const inFront = /\s+|<\?[^>]*>|<!DOCTYPE[^[>]*(?:\[[^\]]*\]\s*)?>/iy;
  for (let at = 0; ; ) {
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at + 4);
      if (end < 0) return false;
      at = end + 3;
      continue;
    }
    inFront.lastIndex = at;
    if (!inFront.test(source)) return /^<svg\b/i.test(source.slice(at, at + 5));
    at = inFront.lastIndex;
  }
}

const VOID_ELEMENTS = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

type Attributes = Record<string, string | undefined>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (name) => ['rootfile', 'item', 'itemref', 'meta', 'EncryptedData'].includes(name),
});

const unescape = (s: string): string =>
  s.replace(/&(?:quot|#34);/g, '"').replace(/&(?:apos|#39);/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The value of an attribute, with either kind of quotes. */
const valueOf = (quoted: string): string => unescape(quoted.slice(1, -1));

/** Finds the files of a book the way its pages name them: relative, with "%20" and now and then in the wrong case. */
class BookFiles {
  private readonly byLowerCase = new Map<string, string>();

  constructor(private readonly zip: JSZip) {
    for (const name of Object.keys(zip.files)) if (!zip.files[name].dir) this.byLowerCase.set(name.toLowerCase(), name);
  }

  /** The full name of a file that another one refers to; undefined for addresses on the web and for files that are not there. */
  resolve(reference: string, from: string): string | undefined {
    if (/^[a-z][a-z\d+.-]*:/i.test(reference)) return undefined;
    const target = reference.split(/[?#]/)[0];
    for (const spelled of new Set([safeDecode(target), target])) {
      const full = spelled.startsWith('/') ? spelled.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(from), spelled));
      const name = this.byLowerCase.get(full.toLowerCase());
      if (name) return name;
    }
    return undefined;
  }

  async bytes(name: string): Promise<Buffer | undefined> {
    return this.zip.file(this.byLowerCase.get(name.toLowerCase()) ?? name)?.async('nodebuffer');
  }

  async text(name: string): Promise<string | undefined> {
    const data = await this.bytes(name);
    return data && decodeText(data);
  }
}

function safeDecode(reference: string): string {
  try {
    return decodeURIComponent(reference);
  } catch {
    return reference;
  }
}

async function assertNotLocked(files: BookFiles): Promise<void> {
  const list = await files.text('META-INF/encryption.xml');
  if (!list) return;
  const entries = (parser.parse(list) as { encryption?: { EncryptedData?: Array<{ EncryptionMethod?: Attributes }> } }).encryption?.EncryptedData ?? [];
  if (entries.some(({ EncryptionMethod }) => !FONT_LOCKS.includes(EncryptionMethod?.Algorithm ?? ''))) {
    throw new Error('这本电子书有版权保护（DRM），只能在购买它的软件里看，没法转换');
  }
}

interface Item extends Attributes {
  id?: string;
  href?: string;
  properties?: string;
}

interface Contents {
  /** Files with text, in reading order. */
  chapters: string[];
  cover?: string;
  /** Every page is laid out to the pixel, as in picture books. */
  isFixed: boolean;
}

async function readContents(files: BookFiles): Promise<Contents> {
  const container = parser.parse((await files.text('META-INF/container.xml')) ?? '') as {
    container?: { rootfiles?: { rootfile?: Array<{ 'full-path'?: string }> } };
  };
  const listName = container.container?.rootfiles?.rootfile?.[0]?.['full-path'];
  const list = listName && (await files.text(listName));
  if (!list) throw new Error(DAMAGED_FILE);
  const book = (
    parser.parse(list) as {
      package?: {
        manifest?: { item?: Item[] };
        spine?: { itemref?: Array<{ idref?: string }> };
        metadata?: { meta?: Array<Attributes & { '#text'?: string }> };
      };
    }
  ).package;
  const items = new Map((book?.manifest?.item ?? []).map((item) => [item.id, item]));
  const fileOf = (item: Item | undefined): string | undefined => (item?.href ? files.resolve(unescape(item.href), listName) : undefined);
  const chapters = (book?.spine?.itemref ?? []).flatMap(({ idref }) => fileOf(items.get(idref)) ?? []);
  if (chapters.length === 0) throw new Error(DAMAGED_FILE);
  const facts = book?.metadata?.meta ?? [];
  const coverId = facts.find((meta) => meta.name === 'cover')?.content;
  const cover = [...items.values()].find((item) => item.properties?.split(/\s+/).includes('cover-image')) ?? items.get(coverId);
  return {
    chapters: [...new Set(chapters)],
    cover: /^image\//.test(cover?.['media-type'] ?? '') ? fileOf(cover) : undefined,
    isFixed: facts.some((meta) => meta.property === 'rendition:layout' && meta['#text']?.trim() === 'pre-paginated'),
  };
}

/** Rules for the whole page go to the sections of the book. Fonts and pictures of the style sheet are not taken along. */
function bookStyle(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--|-->/g, '')
    .replace(/@(?:charset|import|namespace)[^;{}]*;/gi, '')
    .replace(/@(?:font-face|page)[^{}]*\{[^{}]*\}/gi, '')
    .replace(/(^|[},;\s])(?:html\s+)?(?:html|body)(?=[\s,{.:#[>+~])/gi, '$1.book-part')
    .replace(/(^|[{;\s])font-family\s*:[^;}]*;?/gi, '$1')
    .replace(/(^|[{;\s])[a-z-]+\s*:[^;{}]*url\([^)]*\)[^;}]*;?/gi, '$1')
    .replace(/<\/style/gi, '');
}

export async function readEbook(inputPath: string): Promise<Ebook> {
  const unpacked = (await readZipDirectory(inputPath)).reduce((sum, entry) => sum + entry.size, 0);
  if (unpacked > MAX_UNPACKED_BYTES) throw new Error('这本电子书解开后超过 1 GB，太大，没法转换');
  const data = await fs.readFile(inputPath);
  assertSoundZip(data);
  const files = new BookFiles(await JSZip.loadAsync(data));
  await assertNotLocked(files);
  const { chapters, cover, isFixed } = await readContents(files);

  const styles = new Map<string, string>();
  const pictures = new Map<string, string | undefined>();
  let missing = 0;
  const pictureAs = async (name: string | undefined, depth = 0): Promise<string | undefined> => {
    if (!name) return undefined;
    if (!pictures.has(name)) {
      const drawing = /\.svg$/i.test(name) ? await files.text(name) : undefined;
      const content = drawing === undefined ? await files.bytes(name) : await wholeDrawing(drawing, name, depth);
      const picture = content && (await toShown(content, BROWSERS_SHOW, drawing !== undefined));
      pictures.set(name, picture && `data:image/${picture.type};base64,${picture.data.toString('base64')}`);
    }
    return pictures.get(name);
  };
  /** A drawing becomes a picture, and those cannot refer to other files, so what it shows of them has to be inside. */
  const wholeDrawing = async (source: string, name: string, depth: number): Promise<Buffer> => {
    let whole = '';
    let at = 0;
    for (const { 0: tag, index } of source.matchAll(PICTURE_IN_DRAWING)) {
      const link = tag.match(LINK_IN_DRAWING)?.[1];
      if (!link || /^.(data:|#)/i.test(link)) continue;
      const inside = depth < 3 ? await pictureAs(files.resolve(valueOf(link), name), depth + 1) : undefined;
      if (!inside) missing++;
      else whole += source.slice(at, index) + tag.replace(link, () => `"${inside}"`);
      if (inside) at = index + tag.length;
    }
    // From here on it is UTF-8, whatever it says
    return Buffer.from((whole + source.slice(at)).replace(/^(\s*<\?xml\b[^>]*?)\s+encoding\s*=\s*("[^"]*"|'[^']*')/i, '$1'));
  };

  const partOf = new Map(chapters.map((name, i) => [name, `part${i + 1}`]));
  const sections: string[] = [];
  for (const name of chapters) {
    const source = await files.text(name);
    if (source === undefined) continue;
    const part = partOf.get(name)!;
    const start = () => (sections.length > 0 ? ' style="break-before: page"' : '');
    if (isDrawing(source)) {
      const content = await toShown(await wholeDrawing(source, name, 0), BROWSERS_SHOW, true);
      const drawing = content && `data:image/${content.type};base64,${content.data.toString('base64')}`;
      if (drawing) sections.push(`<section class="book-part" id="${part}"${start()}><p><img src="${drawing}" alt="" /></p></section>`);
      else missing++;
      continue;
    }

    if (!isFixed) {
      for (const [link] of source.matchAll(/<link\b[^>]*>/gi)) {
        const href = link.match(/\shref\s*=\s*("[^"]*"|'[^']*')/i)?.[1];
        const sheet = href && /stylesheet/i.test(link) && !/alternate/i.test(link) ? files.resolve(valueOf(href), name) : undefined;
        if (sheet && !styles.has(sheet)) styles.set(sheet, bookStyle((await files.text(sheet)) ?? ''));
      }
      for (const [, css] of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) styles.set(css, bookStyle(css.replace(/<!\[CDATA\[|\]\]>/g, '')));
    }

    let body = (source.match(/<body\b[^>]*>([\s\S]*)<\/body\s*>/i)?.[1] ?? '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|audio|video|iframe|object)\b(?:[^>]*\/>|[\s\S]*?<\/\1\s*>)/gi, '')
      // A cover often is a drawing around a single picture
      .replace(/<svg\b(?:(?!<\/svg)[\s\S])*?<image\b[^>]*?\s(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*')(?:(?!<\/svg)[\s\S])*<\/svg\s*>/gi, '<img src=$1 alt=""/>')
      // XML may close any element at once, but in a web page <a id="x"/> would go on to the end
      .replace(/<([a-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^<>"'])*?)\s*\/>/gi, (all, tag: string, rest: string) =>
        VOID_ELEMENTS.has(tag.toLowerCase()) ? all : `<${tag}${rest}></${tag}>`
      )
      // Names count for one file of the book, and all of them become one page now
      .replace(/(<[a-z][^<>]*?\s)id\s*=\s*("[^"]*"|'[^']*')/gi, (_all, start: string, id: string) => `${start}id="${part}-${id.slice(1, -1)}"`)
      .replace(/(<a\b[^<>]*?\s)href\s*=\s*("[^"]*"|'[^']*')/gi, (_all, start: string, quoted: string) => {
        const href = valueOf(quoted);
        if (/^(https?|mailto|tel):/i.test(href)) return `${start}href=${quoted}`;
        const [file, place] = href.split('#');
        const target = file ? partOf.get(files.resolve(file, name) ?? '') : part;
        if (!target) return start;
        return `${start}href="#${target}${place ? `-${place.replace(/"/g, '&quot;')}` : ''}"`;
      });

    const found = new Map<string, string | undefined>();
    for (const [tag] of body.matchAll(PICTURE)) {
      const src = tag.match(/\ssrc\s*=\s*("[^"]*"|'[^']*')/i)?.[1];
      const picture = src && !/^.data:/i.test(src) ? await pictureAs(files.resolve(valueOf(src), name)) : src?.slice(1, -1);
      if (!picture) missing++;
      found.set(tag, picture && tag.replace(src!, () => `"${picture}"`));
    }
    body = body.replace(PICTURE, (tag) => found.get(tag) ?? '');

    if (sections.length === 0 && cover && !/<img\b/i.test(body)) {
      const picture = await pictureAs(cover);
      if (picture) sections.push(`<section class="book-part"><p style="text-align: center"><img src="${picture}" alt="" /></p></section>`);
    }
    if (/<(?:img|svg)\b/i.test(body) || body.replace(/<[^>]*>|&nbsp;|&#160;/g, '').trim()) sections.push(`<section class="book-part" id="${part}"${start()}>${body}</section>`);
  }
  if (sections.length === 0) throw new Error('这本电子书里没有文字，也没有图片');
  const look = [...styles.values()].filter((css) => css.trim()).join('\n');
  return {
    html: `${look ? `<style>${look}</style>\n` : ''}${sections.join('\n')}`,
    warnings: missing > 0 ? [`书里有 ${missing} 张图片打不开，没有放进去`] : [],
  };
}
