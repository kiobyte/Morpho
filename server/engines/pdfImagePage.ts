import { degrees, type PDFDocument, type PDFImage, type PDFPage } from 'pdf-lib';
import sharp from 'sharp';

/** Clockwise rotation that shows a JPEG upright. Mirrored orientations have to be re-encoded instead. */
const PAGE_ROTATION: Record<number, number> = { 1: 0, 3: 180, 6: 90, 8: 270 };

function isSrgbProfile(icc: Buffer): boolean {
  return icc.includes('sRGB') || icc.includes(Buffer.from('sRGB', 'utf16le').swap16());
}

/**
 * Rotation with which the JPEG can go into a PDF untouched, or null when its pixels have to be converted first:
 * CMYK and wide-gamut pictures would show wrong colours, because the PDF image carries no colour profile.
 */
async function originalJpegRotation(jpeg: Buffer): Promise<number | null> {
  const meta = await sharp(jpeg).metadata();
  if (meta.format !== 'jpeg' || (meta.channels !== 3 && meta.channels !== 1)) return null;
  if (meta.space !== 'srgb' && meta.space !== 'b-w') return null;
  if (meta.icc && !isSrgbProfile(meta.icc)) return null;
  return PAGE_ROTATION[meta.orientation ?? 1] ?? null;
}

const PORTRAIT_A4 = { short: 595.28, long: 841.89 };

/**
 * Page size in points for a picture. Scans and exports carry a real resolution, which gives the size they were made for.
 * Cameras and phones only write a meaningless 72 dpi; one pixel per point would make their pages metres wide, so such
 * pictures are shown at screen size, but not larger than an A4 sheet. No pixels are lost either way.
 */
export function pictureSizeInPoints(width: number, height: number, density?: number): { width: number; height: number } {
  const measured = density !== undefined && density > 96 && density <= 4800;
  let scale = 72 / (measured ? density : 96);
  const [short, long] = [Math.min(width, height), Math.max(width, height)];
  if (!measured) {
    scale = Math.min(scale, PORTRAIT_A4.short / short);
    if (long / short <= 2.5) scale = Math.min(scale, PORTRAIT_A4.long / long); // long screenshots and panoramas may go on
  }
  scale = Math.min(scale, 14400 / long); // the most a PDF page may measure
  const round = (n: number): number => Math.max(1, Math.round(n * scale * 100) / 100);
  return { width: round(width), height: round(height) };
}

/** Removes EXIF, XMP, IPTC and comments without touching the pixels. Colour information stays. */
function withoutJpegMetadata(jpeg: Buffer): Buffer {
  const kept: Buffer[] = [jpeg.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= jpeg.length && jpeg[offset] === 0xff) {
    const marker = jpeg[offset + 1];
    if (marker === 0xda) break; // image data follows
    const end = offset + 2 + jpeg.readUInt16BE(offset + 2);
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) kept.push(jpeg.subarray(offset, end));
    offset = end;
  }
  return Buffer.concat([...kept, jpeg.subarray(offset)]);
}

/** pdf-lib reads the memory behind a Buffer from its start, but Node keeps several small Buffers in one block. */
export function embedJpeg(doc: PDFDocument, jpeg: Buffer): Promise<PDFImage> {
  return doc.embedJpg(new Uint8Array(jpeg));
}

/** A JPEG in a PDF exactly as it is stored, without a new round of compression. */
export interface OriginalJpeg {
  /** Size in pixels as it is meant to be seen, turned upright. */
  width: number;
  height: number;
  density?: number;
  draw(page: PDFPage, box: { x: number; y: number; width: number; height: number }): void;
}

/** Null when the picture cannot be shown without converting its pixels first. */
export async function embedOriginalJpeg(
  doc: PDFDocument,
  jpeg: Buffer,
  options: { stripMetadata?: boolean } = {}
): Promise<OriginalJpeg | null> {
  const rotation = await originalJpegRotation(jpeg);
  if (rotation === null) return null;
  const { density } = await sharp(jpeg).metadata();
  // pdf-lib does not know every way in which the parts of a JPEG may be put together
  const image = await embedJpeg(doc, options.stripMetadata ? withoutJpegMetadata(jpeg) : jpeg).catch(() => null);
  if (!image) return null;
  const isTurned = rotation % 180 !== 0;
  return {
    width: isTurned ? image.height : image.width,
    height: isTurned ? image.width : image.height,
    density,
    draw(page, { x, y, width, height }) {
      // It turns around its lower left corner, which has to go to where that corner ends up
      const right = rotation === 180 || rotation === 270;
      const up = rotation === 90 || rotation === 180;
      page.drawImage(image, {
        x: right ? x + width : x,
        y: up ? y + height : y,
        width: isTurned ? height : width,
        height: isTurned ? width : height,
        rotate: degrees(-rotation),
      });
    },
  };
}

/** Adds a page of the size of the JPEG. */
export async function addOriginalJpegPage(
  doc: PDFDocument,
  jpeg: Buffer,
  options: { stripMetadata?: boolean } = {}
): Promise<{ width: number; height: number } | null> {
  const picture = await embedOriginalJpeg(doc, jpeg, options);
  if (!picture) return null;
  const size = pictureSizeInPoints(picture.width, picture.height, picture.density);
  picture.draw(doc.addPage([size.width, size.height]), { x: 0, y: 0, ...size });
  return size;
}
