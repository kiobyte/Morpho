import type { OcrMode } from './types.js';

/** Shared by the chooser, the CLI and the engines that actually write these files. */
export function conversionNote(source: string, target: string, ocrMode?: OcrMode): string | undefined {
  if (target === 'svg' && source !== 'svg') return 'SVG 内嵌 PNG 位图，放大后会模糊，无法编辑矢量路径';
  if (source === 'pdf' && target === 'docx') {
    return ocrMode === 'force'
      ? 'Word 仅包含 OCR 识别的文字，可能有错字，无法还原版式、图片和表格结构'
      : 'Word 仅包含提取的文字，无法还原版式、图片和表格结构';
  }
  return undefined;
}
