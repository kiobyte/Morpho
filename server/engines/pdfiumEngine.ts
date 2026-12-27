import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { installSystemFontBridge, type PdfiumModule } from './pdfiumFonts.js';

/** Thrown when a PDF cannot be opened without its user password. */
export class PdfPasswordRequiredError extends Error {
  readonly statusCode = 422;
  constructor(fileName?: string) {
    super(`${fileName ? `「${fileName}」` : '该 PDF '}设置了打开密码，无法读取内容。请先用阅读器解除密码后再转换。`);
    this.name = 'PdfPasswordRequiredError';
  }
}

export interface RenderedPdfPage {
  /** Tightly packed RGB (or single-channel grey) pixels. */
  data: Buffer;
  width: number;
  height: number;
  channels: 1 | 3;
}

const FPDF_ERR_PASSWORD = 4;
const FPDF_ERR_SECURITY = 5;
const FPDF_BITMAP_BGRX = 3;
const FPDF_PAGEOBJ_PATH = 2;
const FPDF_PAGEOBJ_IMAGE = 3;
const FPDF_PAGEOBJ_FORM = 5;
const FPDF_RENDER_ANNOTATIONS = 0x01;
const FPDF_RENDER_REVERSE_BYTE_ORDER = 0x10;

/** WASM memory never shrinks, so drop the whole instance once it is idle and has grown past this size. */
const RECYCLE_HEAP_BYTES = 384 * 1024 * 1024;

interface PdfiumInstance {
  module: PdfiumModule;
  openDocuments: number;
}

let instancePromise: Promise<PdfiumInstance> | null = null;

async function createInstance(): Promise<PdfiumInstance> {
  const { init } = await import('@embedpdf/pdfium');
  const wasm = await fs.readFile(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'));
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;
  const module = (await init({ wasmBinary })) as PdfiumModule;
  module.PDFiumExt_Init();
  installSystemFontBridge(module);
  return { module, openDocuments: 0 };
}

function getInstance(): Promise<PdfiumInstance> {
  if (!instancePromise) {
    const pending = createInstance();
    instancePromise = pending;
    pending.catch(() => {
      if (instancePromise === pending) instancePromise = null;
    });
  }
  return instancePromise;
}

export class PdfiumDocument {
  private closed = false;
  private formHandle = 0;
  private formInfo = 0;

  private constructor(
    private readonly instance: PdfiumInstance,
    private readonly bufferPtr: number,
    private readonly handle: number,
    readonly pageCount: number,
    readonly isEncrypted: boolean
  ) {
    const m = instance.module;
    this.formInfo = m.PDFiumExt_OpenFormFillInfo();
    this.formHandle = m.PDFiumExt_InitFormFillEnvironment(handle, this.formInfo);
    if (this.formHandle) m.FPDF_SetFormFieldHighlightAlpha(this.formHandle, 0);
  }

  static async open(bytes: Uint8Array): Promise<PdfiumDocument> {
    const instance = await getInstance();
    const m = instance.module;
    return guard(() => {
      const ptr = m.pdfium.wasmExports.malloc(Math.max(1, bytes.length));
      if (!ptr) throw new Error('PDF 文件过大，内存不足');
      m.pdfium.HEAPU8.set(bytes, ptr);
      const handle = m.FPDF_LoadMemDocument(ptr, bytes.length, '');
      if (!handle) {
        const code = m.FPDF_GetLastError();
        m.pdfium.wasmExports.free(ptr);
        if (code === FPDF_ERR_PASSWORD) throw new PdfPasswordRequiredError();
        if (code === FPDF_ERR_SECURITY) throw new Error('该 PDF 使用了不受支持的加密方式');
        throw new Error('PDF 文件已损坏或不是有效的 PDF');
      }
      instance.openDocuments++;
      return new PdfiumDocument(instance, ptr, handle, m.FPDF_GetPageCount(handle), Boolean(m.EPDF_IsEncrypted(handle)));
    });
  }

  private withPage<T>(index: number, fn: (page: number) => T): T {
    const m = this.instance.module;
    return guard(() => {
      const page = m.FPDF_LoadPage(this.handle, index);
      if (!page) throw new Error(`PDF 第 ${index + 1} 页无法读取`);
      try {
        return fn(page);
      } finally {
        m.FPDF_ClosePage(page);
      }
    });
  }

  /** Page size in points, with /Rotate already applied. */
  getPageSize(index: number): { width: number; height: number } {
    const m = this.instance.module;
    return this.withPage(index, (page) => ({
      width: m.FPDF_GetPageWidthF(page),
      height: m.FPDF_GetPageHeightF(page),
    }));
  }

  /** Renders a page on a white background. `scale` 1 equals 72 DPI. */
  renderPage(index: number, scale: number, options: { grayscale?: boolean } = {}): RenderedPdfPage {
    const m = this.instance.module;
    return this.withPage(index, (page) => {
      const width = Math.max(1, Math.round(m.FPDF_GetPageWidthF(page) * scale));
      const height = Math.max(1, Math.round(m.FPDF_GetPageHeightF(page) * scale));
      const bitmap = m.FPDFBitmap_CreateEx(width, height, FPDF_BITMAP_BGRX, 0, 0);
      if (!bitmap) throw new Error(`PDF 第 ${index + 1} 页尺寸过大，无法渲染 (${width}×${height})`);
      try {
        const flags = FPDF_RENDER_ANNOTATIONS | FPDF_RENDER_REVERSE_BYTE_ORDER;
        m.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
        m.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, flags);
        if (this.formHandle) m.FPDF_FFLDraw(this.formHandle, bitmap, page, 0, 0, width, height, 0, flags);

        const stride = m.FPDFBitmap_GetStride(bitmap);
        const start = m.FPDFBitmap_GetBuffer(bitmap);
        const src = m.pdfium.HEAPU8.subarray(start, start + stride * height);
        return packPixels(src, width, height, stride, Boolean(options.grayscale));
      } finally {
        m.FPDFBitmap_Destroy(bitmap);
      }
    });
  }

  async renderPagePng(index: number, scale: number): Promise<{ png: Buffer; width: number; height: number }> {
    const { data, width, height, channels } = this.renderPage(index, scale);
    const png = await sharp(data, { raw: { width, height, channels } }).png({ compressionLevel: 6 }).toBuffer();
    return { png, width, height };
  }

  /**
   * What is on the page besides text: the share of it that pictures cover, from 0 to 1, and how many shapes are drawn.
   * Scanners save a page as one big picture or in strips, and programs that stamp pages wrap it into another object.
   */
  pictureContent(index: number): { pictures: number; shapes: number } {
    const m = this.instance.module;
    const rt = m.pdfium;
    return this.withPage(index, (page) => {
      const pageArea = m.FPDF_GetPageWidthF(page) * m.FPDF_GetPageHeightF(page);
      const memory = rt.wasmExports.malloc(24);
      const numbers = (count: number) => Array.from({ length: count }, (_, i) => rt.getValue(memory + i * 4, 'float'));
      let shapes = 0;
      /** The area of the pictures within an object, in the units of what contains it. */
      const areaOf = (object: number, depth: number): number => {
        const type = m.FPDFPageObj_GetType(object);
        if (type === FPDF_PAGEOBJ_PATH) shapes++;
        if (type === FPDF_PAGEOBJ_IMAGE && m.FPDFPageObj_GetBounds(object, memory, memory + 4, memory + 8, memory + 12)) {
          const [left, bottom, right, top] = numbers(4);
          return (right - left) * (top - bottom);
        }
        if (type !== FPDF_PAGEOBJ_FORM || depth > 5) return 0;
        let area = 0;
        for (let i = m.FPDFFormObj_CountObjects(object) - 1; i >= 0; i--) area += areaOf(m.FPDFFormObj_GetObject(object, i), depth + 1);
        if (area === 0 || !m.FPDFPageObj_GetMatrix(object, memory)) return area;
        const [a, b, c, d] = numbers(4);
        return area * Math.abs(a * d - b * c);
      };
      try {
        let area = 0;
        for (let i = m.FPDFPage_CountObjects(page) - 1; i >= 0; i--) area += areaOf(m.FPDFPage_GetObject(page, i), 0);
        return { pictures: Math.min(1, area / pageArea), shapes };
      } finally {
        rt.wasmExports.free(memory);
      }
    });
  }

  /** Extracts text in reading order; paragraphs are separated by a blank line. */
  getPageText(index: number): string {
    const m = this.instance.module;
    const rt = m.pdfium;
    return this.withPage(index, (page) => {
      const textPage = m.FPDFText_LoadPage(page);
      if (!textPage) return '';
      const box = rt.wasmExports.malloc(32);
      /** The room a character takes in its line, which is the same height for a dot and a letter. Null if it is turned. */
      const roomOf = (i: number): TextRoom | null => {
        if (Math.cos(m.FPDFText_GetCharAngle(textPage, i)) < 0.99 || !m.FPDFText_GetLooseCharBox(textPage, i, box)) return null;
        const [left, top, right, bottom] = [0, 4, 8, 12].map((at) => rt.getValue(box + at, 'float'));
        return { left, top, right, bottom };
      };
      try {
        const lines: TextLine[] = [];
        let line = newLine();
        let last = -1; // the character before this one that can be seen
        let between = '';
        const total = m.FPDFText_CountChars(textPage);
        for (let i = 0; i < total; i++) {
          const code = m.FPDFText_GetUnicode(textPage, i);
          if (code === 0x0a || code === 0x0d) {
            if (line.text) between = '\n';
            continue;
          }
          if (code === 0 || code === 0xfffe || code === 0xffff) continue;
          if (code === 0x20 && !between && line.text && m.FPDFText_IsGenerated(textPage, i) === 1) {
            between = ' ';
            continue;
          }
          if (between && code > 0x20) {
            between = betweenRooms(last < 0 ? null : roomOf(last), roomOf(i), between);
            if (between === '\n') {
              lines.push(line);
              line = newLine();
            } else if (!line.text.endsWith(' ')) line.text += between;
            between = '';
          }
          // PDFium marks a hyphen it inserted at a line break as U+0002
          line.text += code === 0x02 ? '-' : String.fromCodePoint(code);
          if (code > 0x20) {
            last = i;
            if (!m.FPDFText_GetCharBox(textPage, i, box, box + 8, box + 16, box + 24)) continue;
            line.bottom = Math.min(line.bottom, rt.getValue(box + 16, 'double'));
            line.top = Math.max(line.top, rt.getValue(box + 24, 'double'));
            line.fontSize = Math.max(line.fontSize, m.FPDFText_GetFontSize(textPage, i));
          }
        }
        if (line.text) lines.push(line);
        return joinLines(lines);
      } finally {
        rt.wasmExports.free(box);
        m.FPDFText_ClosePage(textPage);
      }
    });
  }

  /** Serialises the document again without any encryption, repairing broken xref tables along the way. */
  saveDecrypted(): Buffer {
    const m = this.instance.module;
    return guard(() => {
      if (this.isEncrypted) m.EPDF_RemoveEncryption(this.handle);
      const writer = m.PDFiumExt_OpenFileWriter();
      try {
        if (!m.PDFiumExt_SaveAsCopy(this.handle, writer)) throw new Error('PDF 重新封装失败');
        const size = m.PDFiumExt_GetFileWriterSize(writer);
        const ptr = m.pdfium.wasmExports.malloc(Math.max(1, size));
        if (!ptr) throw new Error('PDF 文件过大，内存不足');
        try {
          m.PDFiumExt_GetFileWriterData(writer, ptr, size);
          return Buffer.from(m.pdfium.HEAPU8.slice(ptr, ptr + size));
        } finally {
          m.pdfium.wasmExports.free(ptr);
        }
      } finally {
        m.PDFiumExt_CloseFileWriter(writer);
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const m = this.instance.module;
    try {
      if (this.formHandle) m.PDFiumExt_ExitFormFillEnvironment(this.formHandle);
      m.PDFiumExt_CloseFormFillInfo(this.formInfo);
      m.FPDF_CloseDocument(this.handle);
      m.pdfium.wasmExports.free(this.bufferPtr);
    } catch {
      instancePromise = null;
    }
    this.instance.openDocuments--;
    if (this.instance.openDocuments === 0 && m.pdfium.HEAPU8.length > RECYCLE_HEAP_BYTES) {
      instancePromise = null;
    }
  }
}

/** A WASM trap (usually out of memory) poisons the instance, so the next document must start from a fresh one. */
function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      instancePromise = null;
      throw new Error('PDF 引擎处理该文件时内存不足或内部出错');
    }
    throw err;
  }
}

function packPixels(src: Uint8Array, width: number, height: number, stride: number, grayscale: boolean): RenderedPdfPage {
  const channels = grayscale ? 1 : 3;
  const out = Buffer.allocUnsafe(width * height * channels);
  let o = 0;
  for (let y = 0; y < height; y++) {
    let p = y * stride;
    for (let x = 0; x < width; x++, p += 4) {
      if (grayscale) {
        out[o++] = (src[p] * 299 + src[p + 1] * 587 + src[p + 2] * 114 + 500) / 1000;
      } else {
        out[o++] = src[p];
        out[o++] = src[p + 1];
        out[o++] = src[p + 2];
      }
    }
  }
  return { data: out, width, height, channels };
}

interface TextLine {
  text: string;
  top: number;
  bottom: number;
  fontSize: number;
}

interface TextRoom {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * What stands between two characters. On pages with little text PDFium can take the columns of a table for vertical
 * writing. It then breaks lines between neighbours, and runs lines together.
 */
function betweenRooms(before: TextRoom | null, after: TextRoom | null, found: string): string {
  if (!before || !after) return found;
  const height = Math.min(before.top - before.bottom, after.top - after.bottom);
  const shared = Math.min(before.top, after.top) - Math.max(before.bottom, after.bottom);
  const gap = after.left - before.right;
  if (found === '\n') return shared > height * 0.6 && gap > -height * 0.1 ? (gap < height * 0.15 ? '' : ' ') : found;
  return shared <= 0 && after.top < before.top && after.left < before.right ? '\n' : found;
}

const newLine = (): TextLine => ({ text: '', top: -Infinity, bottom: Infinity, fontSize: 0 });

/** PDF has no paragraph concept: infer one from an enlarged line gap, a jump to a new column or a font size change. */
function joinLines(lines: TextLine[]): string {
  let out = '';
  let prev: TextLine | null = null;
  for (const line of lines) {
    const text = line.text.replace(/\s+$/, '');
    if (!text) continue;
    if (prev) {
      const size = Math.max(1, Math.min(prev.fontSize, line.fontSize) || 10);
      const gap = prev.bottom - line.top;
      const sizeChanged = Math.abs(prev.fontSize - line.fontSize) > size * 0.15;
      const isNewBlock = gap > size * 0.95 || gap < -size * 2 || (sizeChanged && gap > 0);
      out += isNewBlock ? '\n\n' : '\n';
    }
    out += text;
    prev = line;
  }
  return out;
}

/** Opens a PDF, runs `fn`, and always releases the native document. */
export async function withPdfDocument<T>(bytes: Uint8Array, fn: (doc: PdfiumDocument) => T | Promise<T>): Promise<T> {
  const doc = await PdfiumDocument.open(bytes);
  try {
    return await fn(doc);
  } finally {
    doc.close();
  }
}
