import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { FORMAT_BY_ID } from '../registry/formats.js';
import { normalizeInputForSharp } from './imageEngine.js';
import { runFfmpeg } from './mediaEngine.js';
import { withPdfDocument } from './pdfiumEngine.js';
import { renameWhenFree } from './safeFiles.js';

/** Longest side in pixels: next to a name, filling the window, and to look at every detail. */
const SIZES = { small: 1024, wide: 2048, full: 6000 } as const;
export type PictureSize = keyof typeof SIZES;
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
  private readonly session = nanoid(12);
  private readonly files = new Set<string>();
  private closed = false;

  constructor(private readonly dir: string) {}

  async dispose(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.making.values());
    await Promise.all([...this.files].map(async (file) => {
      await fs.rm(file, { force: true, recursive: true, maxRetries: 3 });
      this.files.delete(file);
    }));
  }

  async pictureOf(id: string, filePath: string, format: string, size: PictureSize = 'small', limitInputPixels?: number): Promise<string> {
    if (this.closed) throw new Error('Picture store closed');
    const target = path.join(this.dir, `${this.session}-${path.basename(id)}-${size}.${size === 'full' ? 'png' : 'webp'}`);
    if (existsSync(target)) return target;
    let made = this.making.get(target);
    if (!made) {
      made = this.make(filePath, format, target, size, limitInputPixels).finally(() => this.making.delete(target));
      this.making.set(target, made);
    }
    return made;
  }

  private async make(filePath: string, format: string, target: string, size: PictureSize, limitInputPixels?: number): Promise<string> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(this.dir)).isDirectory()) throw new Error('Invalid picture directory');
    const part = path.join(this.dir, `making-${nanoid(8)}`);
    const frame = `${part}.png`;
    let decoded: string | undefined;
    const full = size === 'full';
    const most = SIZES[size];
    const drawn = Math.min(most, SIZES.wide); // films and pages have no more to show
    try {
      let source: string | Buffer = filePath;
      if (format === 'pdf') {
        source = await withPdfDocument(await fs.readFile(filePath), async (doc) => {
          const { width, height } = doc.getPageSize(0);
          return (await doc.renderPagePng(0, drawn / Math.max(width, height))).png;
        });
      } else if (FORMAT_BY_ID[format]?.category === 'video') {
        const still = ['-frames:v', '1', '-vf', `scale=${drawn}:${drawn}:force_original_aspect_ratio=decrease`, frame];
        // The very first frame is often black, but a clip may also be shorter than a second
        await runFfmpeg(['-y', '-ss', '1', '-i', filePath, ...still]).catch(() => {});
        if (!existsSync(frame)) await runFfmpeg(['-y', '-i', filePath, ...still]);
        source = frame;
      } else {
        const readable = await normalizeInputForSharp(filePath, format, this.dir, undefined, limitInputPixels);
        decoded = readable.cleanup;
        source = readable.path;
      }
      const picture = sharp(source, { limitInputPixels }).rotate().resize(most, most, { fit: 'inside', withoutEnlargement: true }).toColourspace('srgb');
      await (full ? picture.png({ compressionLevel: 3 }) : picture.webp({ quality: 86, effort: 2 })).toFile(part);
      await renameWhenFree(part, target);
      this.files.add(target);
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

/** One page as an image. In the source preview the longest side fits the window, just like the first page. */
export async function drawPdfPage(filePath: string, index: number, width: number | 'wide'): Promise<Buffer | null> {
  return withPdfDocument(await fs.readFile(filePath), async (doc) => {
    if (!Number.isInteger(index) || index < 0 || index >= doc.pageCount) return null;
    const size = doc.getPageSize(index);
    // A page may be very long, so its area counts too
    const fit = width === 'wide'
      ? SIZES.wide / Math.max(size.width, size.height)
      : Math.min(PAGE_WIDTH.max, Math.max(PAGE_WIDTH.min, Math.round(width) || 1000)) / size.width;
    const scale = Math.min(fit, Math.sqrt(16_000_000 / (size.width * size.height)));
    const page = doc.renderPage(index, scale);
    return sharp(page.data, { raw: { width: page.width, height: page.height, channels: page.channels } }).webp({ quality: 90, effort: 2 }).toBuffer();
  });
}
