import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { FORMAT_BY_ID } from '../registry/formats.js';
import { normalizeInputForSharp } from './imageEngine.js';
import { runFfmpeg } from './mediaEngine.js';
import { withPdfDocument } from './pdfiumEngine.js';

const THUMBNAIL = 1024;
const FULL = 6000;
const PAGE_WIDTH = { min: 80, max: 2400 };

/** Whether a file has something to look at: the picture itself, a frame of the film, the first page. */
export const hasPicture = (format: string): boolean =>
  format === 'pdf' || ['image', 'video'].includes(FORMAT_BY_ID[format]?.category ?? '');

/**
 * Draws files the way they look, also those a browser cannot show by itself (HEIC, TIFF, films, PDF).
 * Every picture is made once and kept until the temporary files are cleared.
 */
export class PictureStore {
  private readonly making = new Map<string, Promise<string>>();

  constructor(private readonly dir: string) {}

  /** `full` keeps the resolution, to compare a picture with what it was turned into. */
  async pictureOf(id: string, filePath: string, format: string, full = false): Promise<string> {
    const target = path.join(this.dir, `${path.basename(id)}${full ? '-full.png' : '.webp'}`);
    if (existsSync(target)) return target;
    let made = this.making.get(target);
    if (!made) {
      made = this.make(filePath, format, target, full).finally(() => this.making.delete(target));
      this.making.set(target, made);
    }
    return made;
  }

  private async make(filePath: string, format: string, target: string, full: boolean): Promise<string> {
    await fs.mkdir(this.dir, { recursive: true });
    const part = path.join(this.dir, `making-${nanoid(8)}`);
    const frame = `${part}.png`;
    let decoded: string | undefined;
    try {
      let source: string | Buffer = filePath;
      if (format === 'pdf') {
        source = await withPdfDocument(await fs.readFile(filePath), async (doc) => {
          const { width, height } = doc.getPageSize(0);
          return (await doc.renderPagePng(0, THUMBNAIL / Math.max(width, height))).png;
        });
      } else if (FORMAT_BY_ID[format]?.category === 'video') {
        const still = ['-frames:v', '1', '-vf', `scale=${THUMBNAIL}:${THUMBNAIL}:force_original_aspect_ratio=decrease`, frame];
        // The very first frame is often black, but a clip may also be shorter than a second
        await runFfmpeg(['-y', '-ss', '1', '-i', filePath, ...still]).catch(() => {});
        if (!existsSync(frame)) await runFfmpeg(['-y', '-i', filePath, ...still]);
        source = frame;
      } else {
        const readable = await normalizeInputForSharp(filePath, format, this.dir);
        decoded = readable.cleanup;
        source = readable.path;
      }
      const size = full ? FULL : THUMBNAIL;
      const picture = sharp(source).rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true }).toColourspace('srgb');
      await (full ? picture.png({ compressionLevel: 3 }) : picture.webp({ quality: 86, effort: 2 })).toFile(part);
      await fs.rename(part, target);
      return target;
    } finally {
      for (const leftover of [part, frame, decoded]) if (leftover) await fs.rm(leftover, { force: true });
    }
  }
}

/** The sizes of all pages in points. */
export async function pdfPageSizes(filePath: string): Promise<Array<{ width: number; height: number }>> {
  return withPdfDocument(await fs.readFile(filePath), (doc) => Array.from({ length: doc.pageCount }, (_, i) => doc.getPageSize(i)));
}

/** One page as an image; null if there is no such page. */
export async function drawPdfPage(filePath: string, index: number, width: number): Promise<Buffer | null> {
  const wanted = Math.min(PAGE_WIDTH.max, Math.max(PAGE_WIDTH.min, Math.round(width) || 1000));
  return withPdfDocument(await fs.readFile(filePath), async (doc) => {
    if (!Number.isInteger(index) || index < 0 || index >= doc.pageCount) return null;
    const size = doc.getPageSize(index);
    // A page may be very long, so its area counts too
    const scale = Math.min(wanted / size.width, Math.sqrt(16_000_000 / (size.width * size.height)));
    const page = doc.renderPage(index, scale);
    return sharp(page.data, { raw: { width: page.width, height: page.height, channels: page.channels } }).webp({ quality: 90, effort: 2 }).toBuffer();
  });
}
