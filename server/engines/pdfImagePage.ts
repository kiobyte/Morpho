import { degrees, type PDFDocument } from 'pdf-lib';
import sharp from 'sharp';

/** Clockwise page rotation that shows a JPEG upright. Mirrored orientations have to be re-encoded instead. */
const PAGE_ROTATION: Record<number, number> = { 1: 0, 3: 180, 6: 90, 8: 270 };

function isSrgbProfile(icc: Buffer): boolean {
  return icc.includes('sRGB') || icc.includes(Buffer.from('sRGB', 'utf16le').swap16());
}

/**
 * Page rotation with which the JPEG can go into a PDF untouched, or null when its pixels have to be converted first:
 * CMYK and wide-gamut pictures would show wrong colours, because the PDF image carries no colour profile.
 */
async function originalJpegRotation(jpeg: Buffer): Promise<number | null> {
  const meta = await sharp(jpeg).metadata();
  if (meta.format !== 'jpeg' || (meta.channels !== 3 && meta.channels !== 1)) return null;
  if (meta.space !== 'srgb' && meta.space !== 'b-w') return null;
  if (meta.icc && !isSrgbProfile(meta.icc)) return null;
  return PAGE_ROTATION[meta.orientation ?? 1] ?? null;
}

/** Adds a page showing the JPEG exactly as it is stored, without a new round of compression. */
export async function addOriginalJpegPage(doc: PDFDocument, jpeg: Buffer): Promise<{ width: number; height: number } | null> {
  const rotation = await originalJpegRotation(jpeg);
  if (rotation === null) return null;
  const image = await doc.embedJpg(jpeg);
  const page = doc.addPage([image.width, image.height]);
  page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  page.setRotation(degrees(rotation));
  return rotation % 180 === 0
    ? { width: image.width, height: image.height }
    : { width: image.height, height: image.width };
}
