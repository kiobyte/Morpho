import type { FileMetadata } from './types.js';

/** PDFium needs the whole file in memory. A compressed picture can also be small on disk but large when decoded. */
export const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;
export const MAX_PREVIEW_PIXELS = 60_000_000;

export function pictureTooLarge(size: number, meta?: FileMetadata): boolean {
  return size > MAX_PREVIEW_BYTES || (meta?.width ?? 0) * (meta?.height ?? 0) > MAX_PREVIEW_PIXELS;
}

/** These formats already supply the beginning of the file when it is added. */
export const hasTextSnippet = (format: string): boolean =>
  ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'ndjson', 'ini', 'env', 'md', 'html', 'txt', 'srt', 'vtt', 'ass', 'css', 'svg', 'base64', 'hex'].includes(format);
