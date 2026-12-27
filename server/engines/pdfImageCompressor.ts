import { constants, deflateSync, inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';
import sharp, { type Sharp } from 'sharp';

const N = (name: string): PDFName => PDFName.of(name);

type Matrix = [number, number, number, number, number, number];

interface Size {
  width: number;
  height: number;
}

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

const isSpace = (c: number): boolean => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelimiter = (c: number): boolean => '()<>[]{}/%'.includes(String.fromCharCode(c));

/** Yields the operators of a content stream with their number and name operands; everything else is skipped. */
function* readOperators(data: Uint8Array): Generator<{ op: string; args: Array<number | string> }> {
  let args: Array<number | string> = [];
  let i = 0;
  while (i < data.length) {
    const c = data[i];
    if (isSpace(c)) i++;
    else if (c === 0x25) while (i < data.length && data[i] !== 10 && data[i] !== 13) i++; // % comment
    else if (c === 0x28) {
      // ( string )
      let depth = 0;
      do {
        if (data[i] === 0x5c) i++;
        else if (data[i] === 0x28) depth++;
        else if (data[i] === 0x29) depth--;
        i++;
      } while (i < data.length && depth > 0);
    } else if (c === 0x3c && data[i + 1] !== 0x3c) while (i < data.length && data[i++] !== 0x3e); // <hex>
    else if (c === 0x2f) {
      const start = ++i;
      while (i < data.length && !isSpace(data[i]) && !isDelimiter(data[i])) i++;
      args.push(PDFName.of(Buffer.from(data.subarray(start, i)).toString('latin1')).asString());
    } else if (isDelimiter(c)) i++;
    else {
      const start = i;
      while (i < data.length && !isSpace(data[i]) && !isDelimiter(data[i])) i++;
      const token = Buffer.from(data.subarray(start, i)).toString('latin1');
      const value = Number(token);
      if (Number.isFinite(value)) {
        args.push(value);
        continue;
      }
      if (token === 'ID') {
        // Inline image data: binary, ends at a free-standing "EI"
        i++;
        while (
          i < data.length &&
          !(data[i] === 0x45 && data[i + 1] === 0x49 && isSpace(data[i - 1]) && (i + 2 >= data.length || isSpace(data[i + 2])))
        ) {
          i++;
        }
        i += 2;
      } else {
        yield { op: token, args };
      }
      args = [];
    }
  }
}

function streamBytes(stream: PDFObject | undefined): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  return stream instanceof PDFStream ? stream.getContents() : new Uint8Array();
}

/** Largest size, in points, at which each image XObject is drawn on any page. */
function measureImages(doc: PDFDocument): Map<PDFObject, Size> {
  const sizes = new Map<PDFObject, Size>();
  const { context } = doc;

  const scan = (data: Uint8Array, resources: PDFDict | undefined, base: Matrix, depth: number): void => {
    const xObjects = resources?.lookup(N('XObject'));
    let ctm = base;
    const stack: Matrix[] = [];
    for (const { op, args } of readOperators(data)) {
      if (op === 'q') stack.push(ctm);
      else if (op === 'Q') ctm = stack.pop() ?? ctm;
      else if (op === 'cm' && args.length >= 6) ctm = multiply(args.slice(-6) as Matrix, ctm);
      else if (op === 'Do' && xObjects instanceof PDFDict) {
        const ref = xObjects.get(PDFName.of(String(args.at(-1)).replace(/^\//, '')));
        const target = context.lookup(ref);
        if (!ref || !(target instanceof PDFStream)) continue;
        const subtype = target.dict.lookup(N('Subtype'));
        if (subtype === N('Image')) {
          const known = sizes.get(ref);
          sizes.set(ref, {
            width: Math.max(known?.width ?? 0, Math.hypot(ctm[0], ctm[1])),
            height: Math.max(known?.height ?? 0, Math.hypot(ctm[2], ctm[3])),
          });
        } else if (subtype === N('Form') && depth < 8) {
          const matrix = target.dict.lookup(N('Matrix'));
          const values = matrix instanceof PDFArray ? matrix.asArray().map((_, k) => matrix.lookup(k, PDFNumber).asNumber()) : [];
          const own = target.dict.lookup(N('Resources'));
          scan(
            streamBytes(target),
            own instanceof PDFDict ? own : resources,
            values.length === 6 ? multiply(values as Matrix, ctm) : ctm,
            depth + 1
          );
        }
      }
    }
  };

  for (const page of doc.getPages()) {
    try {
      const contents = page.node.lookup(N('Contents'));
      const parts = contents instanceof PDFArray ? contents.asArray().map((ref) => context.lookup(ref)) : [contents];
      const data = Buffer.concat(parts.flatMap((part) => [streamBytes(part), Buffer.from('\n')]));
      scan(data, page.node.Resources(), [1, 0, 0, 1, 0, 0], 0);
    } catch {
      // Images of this page are then only recompressed, not scaled down
    }
  }
  return sizes;
}

function filterNames(dict: PDFDict): string[] {
  const filter = dict.lookup(N('Filter'));
  if (filter instanceof PDFName) return [filter.asString().slice(1)];
  return filter instanceof PDFArray ? filter.asArray().map((_, i) => filter.lookup(i, PDFName).asString().slice(1)) : [];
}

function numberOf(dict: PDFDict | undefined, key: string, fallback: number): number {
  const value = dict?.lookup(N(key));
  return value instanceof PDFNumber ? value.asNumber() : fallback;
}

/** Number of colour components, for the colour spaces whose samples can be stored as JPEG unchanged. */
function componentsOf(context: PDFContext, colorSpace: PDFObject | undefined): number {
  const resolved = context.lookup(colorSpace);
  if (resolved === N('DeviceRGB')) return 3;
  if (resolved === N('DeviceGray')) return 1;
  if (!(resolved instanceof PDFArray)) return 0;
  const family = resolved.lookup(0);
  if (family === N('CalRGB')) return 3;
  if (family === N('CalGray')) return 1;
  const profile = family === N('ICCBased') ? resolved.lookup(1) : undefined;
  const components = profile instanceof PDFStream ? numberOf(profile.dict, 'N', 0) : 0;
  return components === 1 || components === 3 ? components : 0;
}

/** Reverses the PNG and TIFF predictors that usually accompany FlateDecode. */
function undoPredictor(data: Buffer, parms: PDFDict | undefined, columns: number, channels: number): Buffer | null {
  const predictor = numberOf(parms, 'Predictor', 1);
  if (predictor === 1) return data;
  if (
    numberOf(parms, 'Colors', 1) !== channels ||
    numberOf(parms, 'Columns', 1) !== columns ||
    numberOf(parms, 'BitsPerComponent', 8) !== 8
  ) {
    return null;
  }
  const stride = columns * channels;
  if (predictor === 2) {
    for (let row = 0; row + stride <= data.length; row += stride) {
      for (let x = channels; x < stride; x++) data[row + x] = (data[row + x] + data[row + x - channels]) & 255;
    }
    return data;
  }
  const rows = Math.floor(data.length / (stride + 1));
  const out = Buffer.alloc(rows * stride);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const raw = data[y * (stride + 1) + 1 + x];
      const at = y * stride + x;
      const left = x >= channels ? out[at - channels] : 0;
      const up = y > 0 ? out[at - stride] : 0;
      let base = 0;
      if (type === 1) base = left;
      else if (type === 2) base = up;
      else if (type === 3) base = (left + up) >> 1;
      else if (type === 4) {
        const upLeft = x >= channels && y > 0 ? out[at - stride - channels] : 0;
        const p = left + up - upLeft;
        const [dl, du, dc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        base = dl <= du && dl <= dc ? left : du <= dc ? up : upLeft;
      }
      out[at] = (raw + base) & 255;
    }
  }
  return out;
}

interface Decoded extends Size {
  pixels: Sharp;
  channels: number;
}

/** Null for everything that has to stay as it is (1-bit scans, CMYK, palettes, JPEG 2000, colour keys...). */
async function decodeImage(stream: PDFRawStream, context: PDFContext): Promise<Decoded | null> {
  const { dict } = stream;
  if (dict.lookup(N('Decode')) || dict.lookup(N('Mask')) instanceof PDFArray) return null;
  if (numberOf(dict, 'BitsPerComponent', 8) !== 8) return null;
  const channels = componentsOf(context, dict.get(N('ColorSpace')));
  const width = numberOf(dict, 'Width', 0);
  const height = numberOf(dict, 'Height', 0);
  if (!channels || width < 1 || height < 1) return null;

  const filters = filterNames(dict);
  const parmsEntry = dict.lookup(N('DecodeParms'));
  const parms = parmsEntry instanceof PDFArray ? parmsEntry.lookup(0) : parmsEntry;
  let data = Buffer.from(stream.contents);
  if (filters[0] === 'FlateDecode') {
    data = Buffer.from(inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH }));
    filters.shift();
  }
  if (filters.length === 0) {
    const samples = undoPredictor(data, parms instanceof PDFDict ? parms : undefined, width, channels);
    if (!samples || samples.length < width * height * channels) return null;
    const raw = { width, height, channels: channels as 1 | 3 };
    return { width, height, channels, pixels: sharp(samples.subarray(0, width * height * channels), { raw }) };
  }
  if (filters.length !== 1 || filters[0] !== 'DCTDecode') return null;
  // The PDF's own colour space applies, not a profile inside the JPEG
  const pixels = sharp(data, { ignoreIcc: true, failOn: 'none' });
  const meta = await pixels.metadata();
  return meta.channels === channels && meta.width === width && meta.height === height ? { width, height, channels, pixels } : null;
}

export interface ImageCompressionOptions {
  dpi: number;
  quality: number;
  grayscale: boolean;
}

export interface ImageCompressionReport {
  /** Pictures that became smaller. */
  changed: number;
  /** Pictures in print colours or in formats that cannot be written again without harm. */
  untouched: number;
  untouchedBytes: number;
}

/**
 * Recompresses the pictures inside a document and scales them down to the resolution they are shown at. Text, links,
 * forms and vector graphics are not touched.
 */
export async function compressImagesInPlace(
  doc: PDFDocument,
  { dpi, quality, grayscale }: ImageCompressionOptions,
  onProgress?: (done: number, total: number) => void,
  assertActive?: () => void
): Promise<ImageCompressionReport> {
  const { context } = doc;
  const sizes = measureImages(doc);
  const images = context
    .enumerateIndirectObjects()
    .filter(
      (entry): entry is [PDFRef, PDFRawStream] =>
        entry[1] instanceof PDFRawStream && entry[1].dict.lookup(N('Subtype')) === N('Image')
    );

  const softMasks = new Map<PDFObject, Size | undefined>();
  const lockedSizes = new Set<PDFObject>(); // a matte ties picture and mask to the same dimensions
  for (const [ref, image] of images) {
    const mask = image.dict.get(N('SMask'));
    if (!(mask instanceof PDFRef)) continue;
    softMasks.set(mask, sizes.get(ref));
    const maskStream = context.lookup(mask);
    if (maskStream instanceof PDFStream && maskStream.dict.has(N('Matte'))) lockedSizes.add(mask).add(ref);
  }

  const report: ImageCompressionReport = { changed: 0, untouched: 0, untouchedBytes: 0 };
  for (const [index, [ref, image]] of images.entries()) {
    assertActive?.();
    onProgress?.(index, images.length);
    if (image.contents.length < 2048) continue;
    const decoded = await decodeImage(image, context).catch(() => null);
    const isMask = softMasks.has(ref);
    if (!decoded) {
      if (!isMask && !image.dict.has(N('ImageMask')) && numberOf(image.dict, 'BitsPerComponent', 8) > 1) {
        report.untouched++;
        report.untouchedBytes += image.contents.length;
      }
      continue;
    }

    const shown = isMask ? softMasks.get(ref) : sizes.get(ref);
    let { width, height } = decoded;
    if (shown && !lockedSizes.has(ref)) {
      const scale = Math.max((shown.width / 72) * dpi / width, (shown.height / 72) * dpi / height);
      if (scale < 0.85) {
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }
    }
    const resized = width !== decoded.width;
    const pixels = resized ? decoded.pixels.resize(width, height, { fit: 'fill' }) : decoded.pixels;
    const dict = image.dict.clone(context);
    let contents: Buffer;
    if (isMask) {
      if (!resized || decoded.channels !== 1) continue;
      contents = deflateSync(await pixels.toColourspace('b-w').raw().toBuffer(), { level: 9 });
      dict.set(N('Filter'), N('FlateDecode'));
    } else {
      const gray = grayscale || decoded.channels === 1;
      contents = await (gray ? pixels.greyscale().toColourspace('b-w') : pixels).jpeg({ quality, mozjpeg: true }).toBuffer();
      dict.set(N('Filter'), N('DCTDecode'));
      if (gray && decoded.channels !== 1) dict.set(N('ColorSpace'), N('DeviceGray'));
    }
    const mustChange = grayscale && !isMask && decoded.channels === 3;
    if (!mustChange && contents.length > image.contents.length * 0.9) continue; // not worth another lossy generation
    dict.delete(N('DecodeParms'));
    dict.set(N('Width'), PDFNumber.of(width));
    dict.set(N('Height'), PDFNumber.of(height));
    dict.set(N('BitsPerComponent'), PDFNumber.of(8));
    context.assign(ref, PDFRawStream.of(dict, contents));
    report.changed++;
  }
  return report;
}
