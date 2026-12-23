export interface PdfPageSegment {
  label: string;
  pages: number[];
}

export interface ParsedPdfPageRange {
  pages: number[]; // 1-based unique pages in user-specified order
  zeroBasedIndices: number[]; // 0-based indices for pdf-lib
  segments: PdfPageSegment[]; // per-token segments for segmented ZIP export
}

export interface PdfRangeParseResult {
  ok: true;
  value: ParsedPdfPageRange;
}

export interface PdfRangeParseError {
  ok: false;
  error: string;
}

/**
 * Parse human-friendly 1-based PDF page range expressions such as:
 *   "" / "all" / "*"          -> all pages 1..totalPages
 *   "1-3, 5, 8-10"            -> [1, 2, 3, 5, 8, 9, 10]
 *   "5-end" / "5-"            -> 5..totalPages
 *   "-3"                      -> 1..3
 *   "odd" / "even"            -> odd or even pages
 * Supports both ASCII commas/hyphens and full-width Chinese punctuation (，；–—).
 */
export function parsePdfPageRange(
  rangeSpec: string | undefined,
  totalPages: number
): PdfRangeParseResult | PdfRangeParseError {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    return { ok: false, error: '无效的 PDF 总页数' };
  }

  const raw = (rangeSpec ?? '').trim();
  if (!raw || /^(all|\*|全部)$/i.test(raw)) {
    const allPages = Array.from({ length: totalPages }, (_, i) => i + 1);
    return {
      ok: true,
      value: {
        pages: allPages,
        zeroBasedIndices: allPages.map((p) => p - 1),
        segments: [
          {
            label: totalPages === 1 ? 'p1' : `p1-${totalPages}`,
            pages: allPages,
          },
        ],
      },
    };
  }

  const normalized = raw
    .replace(/[，、；;]/g, ',')
    .replace(/[–—~～]/g, '-');

  const tokens = normalized
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (tokens.length === 0) {
    return { ok: false, error: '请输入有效的页码范围（例如 1-3, 5, 8-10）' };
  }

  const pages: number[] = [];
  const seen = new Set<number>();
  const segments: PdfPageSegment[] = [];

  const pushPage = (p: number, segPages: number[]) => {
    segPages.push(p);
    if (!seen.has(p)) {
      seen.add(p);
      pages.push(p);
    }
  };

  for (const token of tokens) {
    const lower = token.toLowerCase();

    if (lower === 'odd' || token === '奇数' || token === '奇数页') {
      const segPages: number[] = [];
      for (let p = 1; p <= totalPages; p += 2) {
        pushPage(p, segPages);
      }
      if (segPages.length === 0) {
        return { ok: false, error: '当前文档不存在匹配的奇数页' };
      }
      segments.push({ label: 'odd', pages: segPages });
      continue;
    }

    if (lower === 'even' || token === '偶数' || token === '偶数页') {
      const segPages: number[] = [];
      for (let p = 2; p <= totalPages; p += 2) {
        pushPage(p, segPages);
      }
      if (segPages.length === 0) {
        return { ok: false, error: '文档仅 1 页，不存在偶数页' };
      }
      segments.push({ label: 'even', pages: segPages });
      continue;
    }

    if (token.includes('-')) {
      const parts = token.split('-').map((s) => s.trim());
      if (parts.length !== 2 || (parts[0] === '' && parts[1] === '')) {
        return { ok: false, error: `页码范围格式错误: "${token}"` };
      }

      const startRaw = parts[0] === '' ? '1' : parts[0];
      const endRaw = parts[1] === '' || /^(end|last|末页)$/i.test(parts[1]) ? String(totalPages) : parts[1];

      if (!/^\d+$/.test(startRaw) || !/^\d+$/.test(endRaw)) {
        return { ok: false, error: `页码必须为正整数: "${token}"` };
      }

      const start = Number.parseInt(startRaw, 10);
      const end = Number.parseInt(endRaw, 10);

      if (start < 1 || end < 1) {
        return { ok: false, error: `页码不能小于 1: "${token}"` };
      }
      if (start > totalPages || end > totalPages) {
        return { ok: false, error: `页码 "${token}" 超出文档总页数 (${totalPages})` };
      }
      if (start > end) {
        return { ok: false, error: `起始页 ${start} 不能大于结束页 ${end}` };
      }

      const segPages: number[] = [];
      for (let p = start; p <= end; p++) {
        pushPage(p, segPages);
      }
      segments.push({
        label: start === end ? `p${start}` : `p${start}-${end}`,
        pages: segPages,
      });
      continue;
    }

    if (!/^\d+$/.test(token)) {
      return { ok: false, error: `无法识别的页码表达式: "${token}"` };
    }

    const single = Number.parseInt(token, 10);
    if (single < 1) {
      return { ok: false, error: `页码不能小于 1: "${token}"` };
    }
    if (single > totalPages) {
      return { ok: false, error: `页码 ${single} 超出文档总页数 (${totalPages})` };
    }

    const segPages: number[] = [];
    pushPage(single, segPages);
    segments.push({ label: `p${single}`, pages: segPages });
  }

  if (pages.length === 0) {
    return { ok: false, error: '未选中任何有效页码' };
  }

  return {
    ok: true,
    value: {
      pages,
      zeroBasedIndices: pages.map((p) => p - 1),
      segments,
    },
  };
}
