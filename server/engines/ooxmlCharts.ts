import { XMLParser, XMLValidator } from 'fast-xml-parser';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { DAMAGED_FILE } from './plainFailure.js';
import { assertSoundZip } from './zipCheck.js';

export interface RenderedChart {
  sheetName: string;
  title: string;
  chartType: string;
  svg: string;
}

export interface ExcelPackageReport {
  /** Rendered inline SVG charts, keyed by visible sheet name (including standalone chart sheets). */
  chartsBySheet: Map<string, RenderedChart[]>;
  /** Standalone visible chart sheets in workbook order (sheets that have no cell grid). */
  chartSheets: string[];
  /** Total number of visible charts found across the workbook (rendered + unrendered). */
  totalCharts: number;
  /** Number of visible charts that could not be rendered as SVG (unsupported type, missing data, or legacy format). */
  unrenderedCharts: number;
  /** Number of embedded drawings/pictures on visible sheets that are not charts. */
  embeddedPictures: number;
  /** Formula cells in .xlsx worksheets that lack a cached result. */
  uncalculatedFormulas: number;
}

type SeriesKind = 'col' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter';

interface SeriesData {
  name: string;
  kind: SeriesKind;
  categories: string[];
  values: Array<number | null>;
  xValues?: Array<number | null>;
}

interface ParsedChart {
  title: string;
  kind: SeriesKind;
  stacked: boolean;
  percentStacked: boolean;
  colStacked: boolean;
  colPercentStacked: boolean;
  lineStacked: boolean;
  linePercentStacked: boolean;
  series: SeriesData[];
}

const PALETTE = ['#2563eb', '#e84514', '#0f766e', '#d97706', '#7c3aed', '#db2777', '#0284c7', '#65a30d'];
const MAX_XML_VALIDATE_BYTES = 8 * 1024 * 1024;
const MAX_CHART_POINTS = 10_000;
const MAX_AXIS_TICKS = 20;
const WIDE_CHAR = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\ud83c-\ud87e][\udc00-\udfff]/;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
});

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Approximate display width in narrow-character units (CJK/fullwidth = 2, ASCII = 1). */
function displayUnits(text: string): number {
  let units = 0;
  for (const ch of text) units += WIDE_CHAR.test(ch) ? 2 : 1;
  return units;
}

function truncateDisplay(text: string, maxUnits: number): string {
  if (displayUnits(text) <= maxUnits) return text;
  let out = '';
  let used = 0;
  const limit = Math.max(2, maxUnits - 1.5);
  for (const ch of text) {
    const w = WIDE_CHAR.test(ch) ? 2 : 1;
    if (used + w > limit) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}

function collectTextNodes(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectTextNodes).join('');
  if (typeof node === 'object') {
    const rec = node as Record<string, unknown>;
    if (typeof rec['#text'] === 'string' || typeof rec['#text'] === 'number') return String(rec['#text']);
    const parts: string[] = [];
    for (const [key, val] of Object.entries(rec)) {
      if (key.startsWith('@_')) continue;
      if (key === 't' || key === 'v') {
        const text = collectTextNodes(val);
        if (text) parts.push(text);
      } else if (key === 'p') {
        const para = asArray(val).map(collectTextNodes).filter(Boolean).join(' ');
        if (para) parts.push(para);
      } else {
        const nested = collectTextNodes(val);
        if (nested) parts.push(nested);
      }
    }
    return parts.join('');
  }
  return '';
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function formatExcelDateSerial(serial: number, date1904: boolean): string | null {
  const d = XLSX.SSF.parse_date_code(serial, { date1904 }) as
    | { y: number; m: number; d: number; H: number; M: number; S: number }
    | null;
  if (!d) return null;
  const date = `${String(d.y).padStart(4, '0')}-${pad2(d.m)}-${pad2(d.d)}`;
  const time = `${pad2(d.H)}:${pad2(d.M)}:${pad2(Math.floor(d.S))}`;
  return d.H || d.M || Math.floor(d.S) ? `${date} ${time}` : date;
}

function formatWorkbookCellString(cell: XLSX.CellObject, date1904: boolean): string {
  if (cell.v === undefined || cell.v === null) return '';
  if (cell.t === 'n' && typeof cell.v === 'number') {
    const z = typeof cell.z === 'string' ? cell.z : '';
    if (z && XLSX.SSF.is_date(z)) {
      const formatted = formatExcelDateSerial(cell.v, date1904);
      if (formatted) return formatted;
    }
    return XLSX.utils.format_cell(cell);
  }
  return XLSX.utils.format_cell(cell);
}

function readRangeFromWorkbook(
  formula: string | undefined,
  workbook: XLSX.WorkBook | undefined,
  asString = false
): Array<string | number | null> | undefined {
  if (!formula || !workbook) return undefined;
  const cleanFormula = formula.trim().replace(/^=+/, '');
  const bang = cleanFormula.lastIndexOf('!');
  if (bang < 0) return undefined;
  const rawSheet = cleanFormula.slice(0, bang).trim();
  const sheetName = rawSheet.startsWith("'") && rawSheet.endsWith("'")
    ? rawSheet.slice(1, -1).replace(/''/g, "'")
    : rawSheet;
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return undefined;
  const ref = cleanFormula.slice(bang + 1).replace(/\$/g, '').trim();
  if (!/^[A-Z]+\d+(?::[A-Z]+\d+)?$/i.test(ref)) return undefined;
  const date1904 = Boolean((workbook.Workbook?.WBProps as { date1904?: boolean } | undefined)?.date1904);
  try {
    const range = XLSX.utils.decode_range(ref.includes(':') ? ref : `${ref}:${ref}`);
    const out: Array<string | number | null> = [];
    outer: for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        if (out.length >= MAX_CHART_POINTS) break outer;
        const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
        if (!cell || cell.v === undefined || cell.v === null) out.push(null);
        else if (asString) out.push(formatWorkbookCellString(cell, date1904));
        else if (typeof cell.v === 'number') out.push(cell.v);
        else out.push(XLSX.utils.format_cell(cell));
      }
    }
    return out;
  } catch {
    return undefined;
  }
}

/**
 * Materializes indexed OOXML `<c:pt idx="...">` entries safely: dense up to MAX_CHART_POINTS,
 * and compacted in ascending index order if sparse indices exceed MAX_CHART_POINTS (preventing OOM / stack overflow).
 */
function materializePoints<T>(
  pts: Array<Record<string, unknown>>,
  extract: (pt: Record<string, unknown>) => T,
  emptyValue: T
): T[] {
  const byIdx = new Map<number, T>();
  let maxIdx = -1;
  let seqIdx = 0;
  for (const pt of pts) {
    if (byIdx.size >= MAX_CHART_POINTS) break;
    const rawIdx = pt['@_idx'];
    const parsedIdx = rawIdx !== undefined ? Number(rawIdx) : seqIdx;
    const idx = Number.isInteger(parsedIdx) && parsedIdx >= 0 ? parsedIdx : seqIdx;
    seqIdx = Math.max(seqIdx + 1, idx + 1);
    byIdx.set(idx, extract(pt));
    if (idx > maxIdx) maxIdx = idx;
  }
  if (byIdx.size === 0) return [];
  if (maxIdx < MAX_CHART_POINTS) {
    return Array.from({ length: maxIdx + 1 }, (_, i) => (byIdx.has(i) ? byIdx.get(i)! : emptyValue));
  }
  return [...byIdx.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

function readStringCache(container: Record<string, unknown> | undefined, workbook?: XLSX.WorkBook): string[] {
  if (!container) return [];
  const strRef = container.strRef as Record<string, unknown> | undefined;
  const numRef = container.numRef as Record<string, unknown> | undefined;
  const multiRef = container.multiLvlStrRef as Record<string, unknown> | undefined;
  const strCache = (strRef?.strCache ?? container.strLit) as Record<string, unknown> | undefined;
  const numCache = (numRef?.numCache ?? container.numLit) as Record<string, unknown> | undefined;
  const cache = strCache ?? numCache;
  const isNumCache = !strCache && Boolean(numCache);
  const date1904 = Boolean((workbook?.Workbook?.WBProps as { date1904?: boolean } | undefined)?.date1904);

  if (cache) {
    const formatCode = isNumCache ? collectTextNodes(cache.formatCode).trim() : '';
    const isDateFormat = Boolean(formatCode && XLSX.SSF.is_date(formatCode));
    if (isNumCache && !isDateFormat && numRef?.f && workbook && (!formatCode || /^(?:General|@)?$/i.test(formatCode))) {
      const fromWorkbook = readRangeFromWorkbook(String(numRef.f), workbook, true);
      if (fromWorkbook && fromWorkbook.some((v) => v !== null && String(v).trim() !== '')) {
        return fromWorkbook.map((v) => (v === null ? '' : String(v)));
      }
    }
    const pts = asArray(cache.pt as Record<string, unknown> | Array<Record<string, unknown>>);
    const values = materializePoints(
      pts,
      (pt) => {
        const raw = pt.v === undefined || pt.v === null ? '' : String(typeof pt.v === 'object' ? collectTextNodes(pt.v) : pt.v);
        if (isDateFormat && raw.trim() !== '') {
          const serial = Number(raw);
          if (Number.isFinite(serial)) {
            const formatted = formatExcelDateSerial(serial, date1904);
            if (formatted) return formatted;
          }
        }
        return raw;
      },
      ''
    );
    if (values.length > 0) return values;
  }
  if (multiRef?.multiLvlStrCache) {
    const levels = asArray((multiRef.multiLvlStrCache as Record<string, unknown>).lvl as Record<string, unknown> | Array<Record<string, unknown>>);
    if (levels.length > 0) {
      const pts = asArray(levels[0].pt as Record<string, unknown> | Array<Record<string, unknown>>);
      const values = materializePoints(
        pts,
        (pt) => (pt.v === undefined || pt.v === null ? '' : String(typeof pt.v === 'object' ? collectTextNodes(pt.v) : pt.v)),
        ''
      );
      if (values.length > 0) return values;
    }
  }
  const formula = String(strRef?.f ?? numRef?.f ?? multiRef?.f ?? '');
  const cells = readRangeFromWorkbook(formula, workbook, true);
  if (cells) return cells.map((v) => (v === null ? '' : String(v)));
  if (container.v !== undefined) return [String(container.v)];
  return [];
}

function readNumCache(container: Record<string, unknown> | undefined, workbook?: XLSX.WorkBook): Array<number | null> {
  if (!container) return [];
  const numRef = container.numRef as Record<string, unknown> | undefined;
  const cache = (numRef?.numCache ?? container.numLit) as Record<string, unknown> | undefined;
  if (cache) {
    const pts = asArray(cache.pt as Record<string, unknown> | Array<Record<string, unknown>>);
    const dense = materializePoints<number | null>(
      pts,
      (pt) => {
        const raw = pt.v === undefined || pt.v === null ? '' : String(typeof pt.v === 'object' ? collectTextNodes(pt.v) : pt.v);
        const n = raw.trim() === '' ? null : Number(raw);
        return n !== null && Number.isFinite(n) ? n : null;
      },
      null
    );
    if (dense.some((v) => v !== null)) return dense;
  }
  const formula = String(numRef?.f ?? '');
  const cells = readRangeFromWorkbook(formula, workbook, false);
  if (cells) {
    return cells.map((v) => {
      if (v === null) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    });
  }
  return [];
}

function parseChartXml(xml: string, workbook?: XLSX.WorkBook): ParsedChart | null {
  let root: Record<string, unknown>;
  try {
    root = xmlParser.parse(xml) as Record<string, unknown>;
  } catch {
    return null;
  }
  const space = root.chartSpace as Record<string, unknown> | undefined;
  const chart = space?.chart as Record<string, unknown> | undefined;
  const plotArea = chart?.plotArea as Record<string, unknown> | undefined;
  if (!plotArea) return null;

  const titleNode = chart?.title as Record<string, unknown> | undefined;
  const titleText = titleNode?.tx ? collectTextNodes(titleNode.tx).trim() : '';

  const chartKinds: Array<[string, SeriesKind]> = [
    ['barChart', 'col'],
    ['bar3DChart', 'col'],
    ['lineChart', 'line'],
    ['line3DChart', 'line'],
    ['areaChart', 'area'],
    ['area3DChart', 'area'],
    ['pieChart', 'pie'],
    ['pie3DChart', 'pie'],
    ['ofPieChart', 'pie'],
    ['doughnutChart', 'doughnut'],
    ['scatterChart', 'scatter'],
    ['bubbleChart', 'scatter'],
  ];

  let chosenKind: SeriesKind | undefined;
  let stacked = false;
  let percentStacked = false;
  let colStacked = false;
  let colPercentStacked = false;
  let lineStacked = false;
  let linePercentStacked = false;
  const series: SeriesData[] = [];

  for (const [key, defaultKind] of chartKinds) {
    const blocks = asArray(plotArea[key] as Record<string, unknown> | Array<Record<string, unknown>>);
    for (const block of blocks) {
      let kind: SeriesKind = defaultKind;
      if (key === 'barChart' || key === 'bar3DChart') {
        const dir = String((block.barDir as Record<string, unknown> | undefined)?.['@_val'] ?? 'col').toLowerCase();
        if (dir === 'bar') kind = 'bar';
      }
      const grouping = String((block.grouping as Record<string, unknown> | undefined)?.['@_val'] ?? '').toLowerCase();
      const blockStacked = grouping === 'stacked' || grouping === 'percentstacked';
      const blockPercent = grouping === 'percentstacked';
      if (blockStacked) stacked = true;
      if (blockPercent) percentStacked = true;
      if (kind === 'col' || kind === 'bar') {
        if (blockStacked) colStacked = true;
        if (blockPercent) colPercentStacked = true;
      } else if (kind === 'line' || kind === 'area') {
        if (blockStacked) lineStacked = true;
        if (blockPercent) linePercentStacked = true;
      }
      if (!chosenKind) chosenKind = kind;
      for (const ser of asArray(block.ser as Record<string, unknown> | Array<Record<string, unknown>>)) {
        const tx = ser.tx as Record<string, unknown> | undefined;
        const name = (readStringCache(tx, workbook)[0] ?? '').trim() || `Series ${series.length + 1}`;
        if (kind === 'scatter') {
          const xValues = readNumCache(ser.xVal as Record<string, unknown> | undefined, workbook);
          const yValues = readNumCache(ser.yVal as Record<string, unknown> | undefined, workbook);
          if (yValues.some((v) => v !== null)) {
            series.push({
              name,
              kind,
              categories: xValues.map((x, idx) => (x === null ? String(idx + 1) : formatNumber(x))),
              values: yValues,
              xValues,
            });
          }
        } else {
          const categories = readStringCache(ser.cat as Record<string, unknown> | undefined, workbook);
          const values = readNumCache(ser.val as Record<string, unknown> | undefined, workbook);
          if (values.some((v) => v !== null)) {
            series.push({ name, kind, categories, values });
          }
        }
      }
    }
  }

  if (!chosenKind || series.length === 0) return null;
  const fallbackTitle = series.length === 1 ? series[0].name : '';
  return {
    title: titleText || fallbackTitle,
    kind: chosenKind,
    stacked,
    percentStacked,
    colStacked,
    colPercentStacked,
    lineStacked,
    linePercentStacked,
    series,
  };
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  if (abs >= 1e9) return n.toExponential(1).replace(/\.0e/, 'e');
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  if (Number.isInteger(n)) return String(n);
  return Number(n.toFixed(2)).toString();
}

function niceStep(range: number, ticks: number): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const rough = range / Math.max(1, ticks);
  const exp = 10 ** Math.floor(Math.log10(rough));
  const frac = rough / exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * exp;
}

function normalizeAxis(v: number, axisMin: number, axisMax: number): number {
  const span = axisMax - axisMin;
  if (Number.isFinite(span) && span > 0) return (v - axisMin) / span;
  // Overflow-safe scaling when axisMax - axisMin overflows float64 (e.g. [-1e308, 1e308])
  const halfSpan = axisMax / 2 - axisMin / 2;
  if (Number.isFinite(halfSpan) && halfSpan > 0) return (v / 2 - axisMin / 2) / halfSpan;
  return 0.5;
}

function computeAxisBounds(minVal: number, maxVal: number): { axisMin: number; axisMax: number; step: number; ticks: number[] } {
  let lo = Number.isFinite(minVal) ? minVal : 0;
  let hi = Number.isFinite(maxVal) ? maxVal : 1;
  if (lo > hi) [lo, hi] = [hi, lo];
  if (hi === lo) {
    const delta = Math.max(1, Math.abs(lo) * 0.1);
    const nextLo = lo - delta;
    const nextHi = hi + delta;
    if (Number.isFinite(nextLo) && Number.isFinite(nextHi) && nextHi > nextLo) {
      lo = nextLo;
      hi = nextHi;
    } else {
      return { axisMin: lo, axisMax: hi, step: 1, ticks: [lo] };
    }
  }

  const rawSpan = hi - lo;
  let step: number;
  let axisMin: number;
  let axisMax: number;
  if (!Number.isFinite(rawSpan) || rawSpan <= 0) {
    const halfSpan = hi / 2 - lo / 2;
    step = niceStep(halfSpan, 2.5) * 2;
    axisMin = lo;
    axisMax = hi;
    if (!Number.isFinite(step) || step <= 0) {
      return { axisMin, axisMax, step: 1, ticks: [lo, (lo / 2) + (hi / 2), hi] };
    }
  } else {
    step = niceStep(rawSpan, 5);
    axisMin = Math.floor(lo / step) * step;
    axisMax = Math.ceil(hi / step) * step;
    if (!Number.isFinite(axisMin)) axisMin = lo;
    if (!Number.isFinite(axisMax)) axisMax = hi;
    // Guard against IEEE-754 precision loss where axisMin + step === axisMin (e.g. 1e17 + 1 === 1e17)
    if (!(step > 0 && Number.isFinite(step) && axisMin + step > axisMin && axisMax - step < axisMax)) {
      const minStep = Math.max(Math.abs(axisMin), Math.abs(axisMax)) * 1e-12;
      step = niceStep(Math.max(rawSpan, minStep * 5), 5);
    }
  }

  const ticks: number[] = [];
  if (Number.isFinite(step) && step > 0 && axisMin + step > axisMin) {
    const limit = Number.isFinite(axisMax + step * 0.01) ? axisMax + step * 0.01 : axisMax;
    let v = axisMin;
    for (let i = 0; i < MAX_AXIS_TICKS && v <= limit; i++) {
      ticks.push(v);
      const next = axisMin + (i + 1) * step;
      if (!Number.isFinite(next) || next <= v) break;
      v = next;
    }
  }
  if (ticks.length === 0) ticks.push(axisMin, axisMax);
  return { axisMin, axisMax, step, ticks };
}

function layoutLegend(names: string[], width: number): { rows: number; perRow: number; itemWidth: number; maxUnits: number } {
  if (names.length <= 1) return { rows: 0, perRow: 1, itemWidth: width, maxUnits: 0 };
  const availW = Math.max(160, width - 48);
  let longestName = 8;
  for (const name of names) {
    const u = displayUnits(name);
    if (u > longestName) longestName = u;
  }
  const maxNameUnits = Math.min(24, longestName);
  const itemWidth = Math.min(availW, Math.max(96, Math.round(maxNameUnits * 6.4 + 28)));
  const perRow = Math.max(1, Math.floor(availW / itemWidth));
  const actualItemW = availW / perRow;
  const maxUnits = Math.max(8, Math.floor((actualItemW - 24) / 6.4));
  return { rows: Math.ceil(names.length / perRow), perRow, itemWidth: actualItemW, maxUnits };
}

function renderLegend(names: string[], width: number, y: number): string {
  const layout = layoutLegend(names, width);
  if (layout.rows === 0) return '';
  const parts: string[] = [];
  names.forEach((name, idx) => {
    const row = Math.floor(idx / layout.perRow);
    const col = idx % layout.perRow;
    const x = 24 + col * layout.itemWidth;
    const cy = y + row * 19;
    const color = PALETTE[idx % PALETTE.length];
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${(cy - 9).toFixed(1)}" width="10" height="10" rx="2" fill="${color}"/>` +
      `<text x="${(x + 15).toFixed(1)}" y="${cy.toFixed(1)}" font-size="11" fill="#334155">${escapeXml(truncateDisplay(name, layout.maxUnits))}</text>`
    );
  });
  return parts.join('');
}

function renderPieSvg(chart: ParsedChart): string {
  const width = 640;
  const height = 340;
  const cx = 180;
  const cy = 185;
  const outerR = 112;
  const innerR = chart.kind === 'doughnut' ? 56 : 0;
  const ser = chart.series[0];
  const entries = ser.values
    .map((v, i) => ({ label: ser.categories[i] || `#${i + 1}`, value: v !== null && Number.isFinite(v) ? Math.max(0, v) : 0 }))
    .filter((e) => e.value > 0);
  const total = entries.reduce((sum, e) => sum + e.value, 0);
  if (total <= 0) return '';

  const slices: string[] = [];
  let angle = -Math.PI / 2;
  entries.forEach((entry, i) => {
    const sweep = (entry.value / total) * Math.PI * 2;
    const color = PALETTE[i % PALETTE.length];
    if (entries.length === 1 || sweep >= Math.PI * 1.9999) {
      slices.push(`<circle cx="${cx}" cy="${cy}" r="${outerR}" fill="${color}"/>`);
      if (innerR > 0) slices.push(`<circle cx="${cx}" cy="${cy}" r="${innerR}" fill="#ffffff"/>`);
    } else {
      const end = angle + sweep;
      const large = sweep > Math.PI ? 1 : 0;
      const x1 = cx + outerR * Math.cos(angle);
      const y1 = cy + outerR * Math.sin(angle);
      const x2 = cx + outerR * Math.cos(end);
      const y2 = cy + outerR * Math.sin(end);
      if (innerR > 0) {
        const ix1 = cx + innerR * Math.cos(end);
        const iy1 = cy + innerR * Math.sin(end);
        const ix2 = cx + innerR * Math.cos(angle);
        const iy2 = cy + innerR * Math.sin(angle);
        slices.push(
          `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${outerR} ${outerR} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} ` +
          `L ${ix1.toFixed(1)} ${iy1.toFixed(1)} A ${innerR} ${innerR} 0 ${large} 0 ${ix2.toFixed(1)} ${iy2.toFixed(1)} Z" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>`
        );
      } else {
        slices.push(
          `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${outerR} ${outerR} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>`
        );
      }
      angle = end;
    }
  });

  const maxLegendRows = 12;
  const shown = entries.length > maxLegendRows ? entries.slice(0, maxLegendRows - 1) : entries;
  const legendItems = shown.map((entry, i) => {
    const y = 74 + i * 20;
    const pct = `${((entry.value / total) * 100).toFixed(1)}%`;
    const color = PALETTE[i % PALETTE.length];
    return (
      `<rect x="336" y="${y - 10}" width="11" height="11" rx="2" fill="${color}"/>` +
      `<text x="353" y="${y}" font-size="11" fill="#1e293b">${escapeXml(truncateDisplay(entry.label, 22))} (${formatNumber(entry.value)}, ${pct})</text>`
    );
  });
  if (entries.length > maxLegendRows) {
    const rest = entries.slice(maxLegendRows - 1);
    const restSum = rest.reduce((sum, e) => sum + e.value, 0);
    const restPct = `${((restSum / total) * 100).toFixed(1)}%`;
    const y = 74 + (maxLegendRows - 1) * 20;
    legendItems.push(
      `<rect x="336" y="${y - 10}" width="11" height="11" rx="2" fill="#94a3b8"/>` +
      `<text x="353" y="${y}" font-size="11" fill="#475569">… +${rest.length} (${formatNumber(restSum)}, ${restPct})</text>`
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" style="max-width:100%;height:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','DejaVu Sans',sans-serif">` +
    `${chart.title ? `<title>${escapeXml(chart.title)}</title><text x="${width / 2}" y="28" text-anchor="middle" font-size="14" font-weight="600" fill="#0f172a">${escapeXml(truncateDisplay(chart.title, 44))}</text>` : ''}` +
    `${slices.join('')}${legendItems.join('')}</svg>`;
}

function renderScatterSvg(chart: ParsedChart): string {
  const width = 640;
  const legendLayout = layoutLegend(chart.series.map((s) => s.name), width);
  const legendH = legendLayout.rows * 19;
  const height = 340 + legendH;
  const left = 64;
  const right = 26;
  const top = chart.title ? 44 : 24;
  const bottom = 46 + legendH;
  const plotW = width - left - right;
  const plotH = height - top - bottom;

  let hasPoints = false;
  let rawMinX = Infinity;
  let rawMaxX = -Infinity;
  let rawMinY = Infinity;
  let rawMaxY = -Infinity;
  for (const ser of chart.series) {
    ser.values.forEach((y, i) => {
      const x = ser.xValues?.[i] ?? i + 1;
      if (y !== null && x !== null && Number.isFinite(y) && Number.isFinite(x)) {
        hasPoints = true;
        if (x < rawMinX) rawMinX = x;
        if (x > rawMaxX) rawMaxX = x;
        if (y < rawMinY) rawMinY = y;
        if (y > rawMaxY) rawMaxY = y;
      }
    });
  }
  if (!hasPoints) return '';

  const paddedBounds = (lo: number, hi: number) => {
    const span = hi - lo;
    const pad = Number.isFinite(span) && span > 0 ? span * 0.08 : 0;
    const pLo = Number.isFinite(lo - pad) ? lo - pad : lo;
    const pHi = Number.isFinite(hi + pad) ? hi + pad : hi;
    return computeAxisBounds(pLo, pHi);
  };
  const xAxis = paddedBounds(rawMinX, rawMaxX);
  const yAxis = paddedBounds(rawMinY, rawMaxY);
  const mapX = (x: number) => left + normalizeAxis(x, xAxis.axisMin, xAxis.axisMax) * plotW;
  const mapY = (y: number) => top + plotH - normalizeAxis(y, yAxis.axisMin, yAxis.axisMax) * plotH;

  const grid: string[] = [];
  for (const v of yAxis.ticks) {
    const py = mapY(v);
    grid.push(
      `<line x1="${left}" y1="${py.toFixed(1)}" x2="${left + plotW}" y2="${py.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>` +
      `<text x="${left - 8}" y="${(py + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#64748b">${formatNumber(Math.abs(v) < 1e-9 ? 0 : v)}</text>`
    );
  }
  for (const v of xAxis.ticks) {
    const px = mapX(v);
    grid.push(
      `<line x1="${px.toFixed(1)}" y1="${top}" x2="${px.toFixed(1)}" y2="${top + plotH}" stroke="#f1f5f9" stroke-width="1"/>` +
      `<text x="${px.toFixed(1)}" y="${top + plotH + 17}" text-anchor="middle" font-size="10.5" fill="#64748b">${formatNumber(Math.abs(v) < 1e-9 ? 0 : v)}</text>`
    );
  }

  const zeroX = xAxis.axisMin <= 0 && xAxis.axisMax >= 0 ? mapX(0) : left;
  const zeroY = yAxis.axisMin <= 0 && yAxis.axisMax >= 0 ? mapY(0) : top + plotH;

  const dots: string[] = [];
  chart.series.forEach((ser, sIdx) => {
    const color = PALETTE[sIdx % PALETTE.length];
    ser.values.forEach((y, i) => {
      const x = ser.xValues?.[i] ?? i + 1;
      if (y === null || x === null || !Number.isFinite(y) || !Number.isFinite(x)) return;
      dots.push(`<circle cx="${mapX(x).toFixed(1)}" cy="${mapY(y).toFixed(1)}" r="4" fill="${color}" opacity="0.88"/>`);
    });
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" style="max-width:100%;height:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','DejaVu Sans',sans-serif">` +
    `${chart.title ? `<title>${escapeXml(chart.title)}</title><text x="${width / 2}" y="26" text-anchor="middle" font-size="14" font-weight="600" fill="#0f172a">${escapeXml(truncateDisplay(chart.title, 44))}</text>` : ''}` +
    `${grid.join('')}` +
    `<line x1="${zeroX.toFixed(1)}" y1="${top}" x2="${zeroX.toFixed(1)}" y2="${top + plotH}" stroke="#94a3b8" stroke-width="1.2"/>` +
    `<line x1="${left}" y1="${zeroY.toFixed(1)}" x2="${left + plotW}" y2="${zeroY.toFixed(1)}" stroke="#94a3b8" stroke-width="1.2"/>` +
    `${dots.join('')}` +
    `${renderLegend(chart.series.map((s) => s.name), width, top + plotH + 34)}` +
    `</svg>`;
}

function renderCartesianSvg(chart: ParsedChart): string {
  let count = 0;
  for (const s of chart.series) {
    const len = Math.max(s.values.length, s.categories.length);
    if (len > count) count = len;
  }
  if (count === 0) return '';
  const primaryCats = chart.series.find((s) => s.categories.length > 0)?.categories ?? [];
  const categories = Array.from({ length: count }, (_, i) => primaryCats[i] || String(i + 1));

  const width = 640;
  const legendLayout = layoutLegend(chart.series.map((s) => s.name), width);
  const legendH = legendLayout.rows * 19;

  // Detect combo charts (column bars + line/area overlay in the same plotArea)
  const colSeries = chart.series.map((s, idx) => ({ s, idx })).filter(({ s }) => s.kind === 'col');
  const lineAreaSeries = chart.series.map((s, idx) => ({ s, idx })).filter(({ s }) => s.kind === 'line' || s.kind === 'area');
  const isCombo = chart.kind !== 'bar' && colSeries.length > 0 && lineAreaSeries.length > 0;
  const stackCols = colSeries.length > 0 && chart.colStacked;
  const percentCols = colSeries.length > 0 && chart.colPercentStacked;
  const stackLines = lineAreaSeries.length > 0 && chart.lineStacked && !isCombo;
  const percentLines = lineAreaSeries.length > 0 && chart.linePercentStacked && !isCombo;

  // Dynamic left margin for horizontal bar charts so CJK labels never clip off the left edge
  let maxCatUnits = 4;
  for (const cat of categories) {
    const u = displayUnits(cat);
    if (u > maxCatUnits) maxCatUnits = u;
  }
  const barLabelMaxUnits = Math.min(24, maxCatUnits);
  const left = chart.kind === 'bar'
    ? Math.max(88, Math.min(200, Math.round(barLabelMaxUnits * 6.4) + 22))
    : 64;

  // Determine whether combo chart needs a secondary right Y-axis
  let useSecondaryAxis = false;
  let secMin = 0;
  let secMax = 0;
  if (isCombo) {
    let pAbs = 0;
    let sAbs = 0;
    if (stackCols) {
      for (let i = 0; i < count; i++) {
        let pos = 0;
        let neg = 0;
        for (const { s } of colSeries) {
          const v = s.values[i];
          if (v !== null && v !== undefined && Number.isFinite(v)) {
            if (v >= 0) pos += v;
            else neg += v;
          }
        }
        pAbs = Math.max(pAbs, Math.abs(pos), Math.abs(neg));
      }
      if (percentCols) pAbs = 100;
    } else {
      for (const { s } of colSeries) {
        for (const v of s.values) if (v !== null && Number.isFinite(v)) pAbs = Math.max(pAbs, Math.abs(v));
      }
    }
    for (const { s } of lineAreaSeries) {
      for (const v of s.values) {
        if (v !== null && Number.isFinite(v)) {
          sAbs = Math.max(sAbs, Math.abs(v));
          secMin = Math.min(secMin, v);
          secMax = Math.max(secMax, v);
        }
      }
    }
    if (pAbs > 0 && sAbs > 0 && (pAbs / sAbs >= 4 || sAbs / pAbs >= 4)) {
      useSecondaryAxis = true;
    }
  }

  const right = useSecondaryAxis ? 56 : 24;
  const top = chart.title ? 44 : 24;
  const plotW = width - left - right;

  // Check if vertical X-axis labels need rotation to prevent CJK overlap
  const slotW = plotW / count;
  const xLabelMaxUnits = Math.min(14, maxCatUnits);
  const estCatPx = xLabelMaxUnits * 6.2;
  const rotateXLabels = chart.kind !== 'bar' && estCatPx > slotW * 0.88;
  const xAxisSpace = chart.kind === 'bar' ? 30 : rotateXLabels ? 64 : 36;
  const bottom = xAxisSpace + (legendH > 0 ? legendH + 14 : 8);
  const baseHeight = chart.kind === 'bar'
    ? Math.max(300, Math.min(540, 100 + count * 28))
    : rotateXLabels ? 375 : 340;
  const height = baseHeight + legendH;
  const plotH = height - top - bottom;

  // Compute primary axis bounds (with true negative & positive bounds for stacked and 100% stacked charts, including stacked-col combo)
  const primaryPool = isCombo && useSecondaryAxis ? colSeries.map(({ s }) => s) : chart.series;
  const primaryIsPercent = chart.kind === 'bar'
    ? chart.percentStacked
    : isCombo
      ? percentCols
      : chart.percentStacked;
  let minVal = 0;
  let maxVal = 0;
  if (isCombo && stackCols) {
    if (percentCols) {
      for (let i = 0; i < count; i++) {
        let totalAbs = 0;
        let pos = 0;
        let neg = 0;
        for (const { s } of colSeries) {
          const v = s.values[i];
          if (v === null || v === undefined || !Number.isFinite(v)) continue;
          totalAbs += Math.abs(v);
          if (v >= 0) pos += v;
          else neg += v;
        }
        if (totalAbs > 0) {
          maxVal = Math.max(maxVal, (pos / totalAbs) * 100);
          minVal = Math.min(minVal, (neg / totalAbs) * 100);
        }
      }
      if (maxVal === 0 && minVal === 0) maxVal = 100;
    } else {
      for (let i = 0; i < count; i++) {
        let pos = 0;
        let neg = 0;
        for (const { s } of colSeries) {
          const v = s.values[i];
          if (v === null || v === undefined || !Number.isFinite(v)) continue;
          if (v >= 0) pos += v;
          else neg += v;
        }
        maxVal = Math.max(maxVal, pos);
        minVal = Math.min(minVal, neg);
      }
    }
    if (!useSecondaryAxis) {
      for (const { s } of lineAreaSeries) {
        for (const v of s.values) {
          if (v === null || v === undefined || !Number.isFinite(v)) continue;
          maxVal = Math.max(maxVal, v);
          minVal = Math.min(minVal, v);
        }
      }
    }
  } else if (chart.percentStacked && !isCombo) {
    for (let i = 0; i < count; i++) {
      let totalAbs = 0;
      let pos = 0;
      let neg = 0;
      for (const s of primaryPool) {
        const v = s.values[i];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        totalAbs += Math.abs(v);
        if (v >= 0) pos += v;
        else neg += v;
      }
      if (totalAbs > 0) {
        maxVal = Math.max(maxVal, (pos / totalAbs) * 100);
        minVal = Math.min(minVal, (neg / totalAbs) * 100);
      }
    }
    if (maxVal === 0 && minVal === 0) maxVal = 100;
  } else if (chart.stacked && !isCombo) {
    for (let i = 0; i < count; i++) {
      let pos = 0;
      let neg = 0;
      for (const s of primaryPool) {
        const v = s.values[i];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        if (v >= 0) pos += v;
        else neg += v;
      }
      maxVal = Math.max(maxVal, pos);
      minVal = Math.min(minVal, neg);
    }
  } else {
    for (const s of primaryPool) {
      for (const v of s.values) {
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        maxVal = Math.max(maxVal, v);
        minVal = Math.min(minVal, v);
      }
    }
  }

  const primaryAxis = computeAxisBounds(minVal, maxVal);
  const secondaryAxis = useSecondaryAxis ? computeAxisBounds(secMin, secMax) : primaryAxis;
  const shapes: string[] = [];

  if (chart.kind === 'bar') {
    const mapX = (v: number) => left + normalizeAxis(v, primaryAxis.axisMin, primaryAxis.axisMax) * plotW;
    const zeroX = mapX(0);
    for (const v of primaryAxis.ticks) {
      const px = mapX(v);
      const labelNum = Math.abs(v) < 1e-9 ? 0 : v;
      shapes.push(
        `<line x1="${px.toFixed(1)}" y1="${top}" x2="${px.toFixed(1)}" y2="${top + plotH}" stroke="#e2e8f0" stroke-width="1"/>` +
        `<text x="${px.toFixed(1)}" y="${top + plotH + 16}" text-anchor="middle" font-size="10.5" fill="#64748b">${formatNumber(labelNum)}${chart.percentStacked ? '%' : ''}</text>`
      );
    }
    const slotH = plotH / count;
    const barGap = 4;
    const fitUnits = Math.max(6, Math.floor((left - 18) / 6.4));
    categories.forEach((cat, i) => {
      const y0 = top + i * slotH;
      shapes.push(
        `<text x="${left - 8}" y="${(y0 + slotH / 2 + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#334155">${escapeXml(truncateDisplay(cat, fitUnits))}</text>`
      );
      if (chart.stacked) {
        const totalAbs = chart.percentStacked
          ? chart.series.reduce((sum, s) => sum + (s.values[i] !== null && Number.isFinite(s.values[i]!) ? Math.abs(s.values[i]!) : 0), 0) || 1
          : 1;
        let accPos = 0;
        let accNeg = 0;
        const barH = Math.max(4, slotH * 0.65);
        const by = y0 + (slotH - barH) / 2;
        chart.series.forEach((s, sIdx) => {
          const raw = s.values[i];
          if (raw === null || raw === undefined || !Number.isFinite(raw)) return;
          const v = chart.percentStacked ? (raw / totalAbs) * 100 : raw;
          const start = v >= 0 ? accPos : accNeg + v;
          const end = v >= 0 ? accPos + v : accNeg;
          if (v >= 0) accPos += v;
          else accNeg += v;
          const x1 = mapX(start);
          const x2 = mapX(end);
          shapes.push(
            `<rect x="${Math.min(x1, x2).toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(1, Math.abs(x2 - x1)).toFixed(1)}" height="${barH.toFixed(1)}" fill="${PALETTE[sIdx % PALETTE.length]}"/>`
          );
        });
      } else {
        const barH = Math.max(3, (slotH - barGap * 2) / chart.series.length);
        chart.series.forEach((s, sIdx) => {
          const v = s.values[i];
          if (v === null || v === undefined || !Number.isFinite(v)) return;
          const x1 = zeroX;
          const x2 = mapX(v);
          const by = y0 + barGap + sIdx * barH;
          shapes.push(
            `<rect x="${Math.min(x1, x2).toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(1, Math.abs(x2 - x1)).toFixed(1)}" height="${Math.max(2, barH - 1).toFixed(1)}" rx="1.5" fill="${PALETTE[sIdx % PALETTE.length]}"/>`
          );
        });
      }
    });
    shapes.push(`<line x1="${zeroX.toFixed(1)}" y1="${top}" x2="${zeroX.toFixed(1)}" y2="${top + plotH}" stroke="#94a3b8" stroke-width="1.2"/>`);
  } else {
    const mapY = (v: number) => top + plotH - normalizeAxis(v, primaryAxis.axisMin, primaryAxis.axisMax) * plotH;
    const mapSecY = (v: number) => top + plotH - normalizeAxis(v, secondaryAxis.axisMin, secondaryAxis.axisMax) * plotH;
    const zeroY = mapY(0);

    for (const v of primaryAxis.ticks) {
      const py = mapY(v);
      const labelNum = Math.abs(v) < 1e-9 ? 0 : v;
      shapes.push(
        `<line x1="${left}" y1="${py.toFixed(1)}" x2="${left + plotW}" y2="${py.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>` +
        `<text x="${left - 8}" y="${(py + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#64748b">${formatNumber(labelNum)}${primaryIsPercent ? '%' : ''}</text>`
      );
    }

    if (useSecondaryAxis) {
      for (const v of secondaryAxis.ticks) {
        const py = mapSecY(v);
        const labelNum = Math.abs(v) < 1e-9 ? 0 : v;
        shapes.push(
          `<text x="${left + plotW + 8}" y="${(py + 4).toFixed(1)}" text-anchor="start" font-size="10.5" fill="#e84514">${formatNumber(labelNum)}</text>`
        );
      }
      shapes.push(`<line x1="${left + plotW}" y1="${top}" x2="${left + plotW}" y2="${top + plotH}" stroke="#cbd5e1" stroke-width="1"/>`);
    }

    // X-axis labels sit cleanly below the plot bottom (top + plotH), rotated when dense so CJK labels never overlap
    const minSpacing = rotateXLabels ? 24 : Math.max(36, estCatPx + 8);
    const labelEvery = Math.max(1, Math.ceil(minSpacing / Math.max(1, slotW)));
    categories.forEach((cat, i) => {
      if (i % labelEvery !== 0 && i !== count - 1) return;
      const cx = left + (i + 0.5) * slotW;
      const label = escapeXml(truncateDisplay(cat, xLabelMaxUnits));
      if (rotateXLabels) {
        const ly = top + plotH + 14;
        shapes.push(
          `<text x="${cx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="end" font-size="10" fill="#334155" transform="rotate(-32 ${cx.toFixed(1)} ${ly.toFixed(1)})">${label}</text>`
        );
      } else {
        shapes.push(
          `<text x="${cx.toFixed(1)}" y="${(top + plotH + 18).toFixed(1)}" text-anchor="middle" font-size="10.5" fill="#334155">${label}</text>`
        );
      }
    });

    // 1. Render column series (either standalone col chart or bar portion of combo chart, preserving stacked columns in combos)
    if (colSeries.length > 0) {
      categories.forEach((_cat, i) => {
        const x0 = left + i * slotW;
        if (stackCols) {
          const totalAbs = percentCols
            ? colSeries.reduce((sum, { s }) => sum + (s.values[i] !== null && Number.isFinite(s.values[i]!) ? Math.abs(s.values[i]!) : 0), 0) || 1
            : 1;
          let accPos = 0;
          let accNeg = 0;
          const barW = Math.max(4, slotW * 0.58);
          const bx = x0 + (slotW - barW) / 2;
          colSeries.forEach(({ s, idx: sIdx }) => {
            const raw = s.values[i];
            if (raw === null || raw === undefined || !Number.isFinite(raw)) return;
            const v = percentCols ? (raw / totalAbs) * 100 : raw;
            const start = v >= 0 ? accPos : accNeg + v;
            const end = v >= 0 ? accPos + v : accNeg;
            if (v >= 0) accPos += v;
            else accNeg += v;
            const y1 = mapY(end);
            const y2 = mapY(start);
            shapes.push(
              `<rect x="${bx.toFixed(1)}" y="${Math.min(y1, y2).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, Math.abs(y2 - y1)).toFixed(1)}" fill="${PALETTE[sIdx % PALETTE.length]}"/>`
            );
          });
        } else {
          const groupW = slotW * 0.72;
          const barW = Math.max(3, groupW / colSeries.length);
          const gx = x0 + (slotW - groupW) / 2;
          colSeries.forEach(({ s, idx: sIdx }, localIdx) => {
            const v = s.values[i];
            if (v === null || v === undefined || !Number.isFinite(v)) return;
            const y1 = mapY(v);
            const y2 = zeroY;
            const bx = gx + localIdx * barW;
            shapes.push(
              `<rect x="${bx.toFixed(1)}" y="${Math.min(y1, y2).toFixed(1)}" width="${Math.max(2, barW - 1.5).toFixed(1)}" height="${Math.max(1, Math.abs(y2 - y1)).toFixed(1)}" rx="1.5" fill="${PALETTE[sIdx % PALETTE.length]}"/>`
            );
          });
        }
      });
    }

    // 2. Render line / area series (stacked, 100% stacked, unstacked with null-gap segmentation, or combo overlay)
    if (lineAreaSeries.length > 0) {
      const yMapper = useSecondaryAxis ? mapSecY : mapY;
      const baseZeroY = yMapper(0);
      const isStackedLineArea = stackLines;
      const accPos = Array<number>(count).fill(0);
      const accNeg = Array<number>(count).fill(0);
      const totalsAbs = percentLines && isStackedLineArea
        ? Array.from({ length: count }, (_, i) =>
            lineAreaSeries.reduce((sum, { s }) => sum + (s.values[i] !== null && Number.isFinite(s.values[i]!) ? Math.abs(s.values[i]!) : 0), 0) || 1
          )
        : [];

      lineAreaSeries.forEach(({ s, idx: sIdx }) => {
        const color = PALETTE[sIdx % PALETTE.length];
        const segments: Array<Array<{ x: number; y: number; baseY: number }>> = [];
        let currentSeg: Array<{ x: number; y: number; baseY: number }> = [];

        for (let i = 0; i < count; i++) {
          const raw = s.values[i];
          if (raw === null || raw === undefined || !Number.isFinite(raw)) {
            if (currentSeg.length > 0) {
              segments.push(currentSeg);
              currentSeg = [];
            }
            continue;
          }
          const x = left + (i + 0.5) * slotW;
          if (isStackedLineArea) {
            const val = chart.percentStacked ? (raw / totalsAbs[i]) * 100 : raw;
            const prev = val >= 0 ? accPos[i] : accNeg[i];
            const next = prev + val;
            if (val >= 0) accPos[i] = next;
            else accNeg[i] = next;
            currentSeg.push({ x, y: yMapper(next), baseY: yMapper(prev) });
          } else {
            currentSeg.push({ x, y: yMapper(raw), baseY: baseZeroY });
          }
        }
        if (currentSeg.length > 0) segments.push(currentSeg);

        for (const seg of segments) {
          if (s.kind === 'area' && seg.length > 1) {
            const topEdge = seg.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
            const botEdge = [...seg].reverse().map((p) => `L ${p.x.toFixed(1)} ${p.baseY.toFixed(1)}`).join(' ');
            const areaPath = `M ${seg[0].x.toFixed(1)} ${seg[0].baseY.toFixed(1)} ${topEdge} ${botEdge} Z`;
            shapes.push(`<path d="${areaPath}" fill="${color}" opacity="0.32"/>`);
          }
          if (seg.length > 1) {
            const poly = seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
            shapes.push(`<polyline points="${poly}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`);
          }
          for (const p of seg) {
            shapes.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="${color}"/>`);
          }
        }
      });
    }

    shapes.push(`<line x1="${left}" y1="${top}" x2="${left}" y2="${top + plotH}" stroke="#94a3b8" stroke-width="1.2"/>`);
    const axisBaselineY = primaryAxis.axisMin <= 0 && primaryAxis.axisMax >= 0 ? zeroY : top + plotH;
    shapes.push(`<line x1="${left}" y1="${axisBaselineY.toFixed(1)}" x2="${left + plotW}" y2="${axisBaselineY.toFixed(1)}" stroke="#94a3b8" stroke-width="1.2"/>`);
  }

  const legendY = top + plotH + xAxisSpace + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" style="max-width:100%;height:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','DejaVu Sans',sans-serif">` +
    `${chart.title ? `<title>${escapeXml(chart.title)}</title><text x="${width / 2}" y="26" text-anchor="middle" font-size="14" font-weight="600" fill="#0f172a">${escapeXml(truncateDisplay(chart.title, 44))}</text>` : ''}` +
    `${shapes.join('')}` +
    `${renderLegend(chart.series.map((s) => s.name), width, legendY)}` +
    `</svg>`;
}

/** Renders an OOXML DrawingML chart XML (`xl/charts/chart*.xml` or `word/charts/chart*.xml`) into a self-contained SVG. */
export function renderOoxmlChartToSvg(xml: string, workbook?: XLSX.WorkBook): { title: string; chartType: string; svg: string } | null {
  const parsed = parseChartXml(xml, workbook);
  if (!parsed) return null;
  const svg =
    parsed.kind === 'pie' || parsed.kind === 'doughnut'
      ? renderPieSvg(parsed)
      : parsed.kind === 'scatter'
        ? renderScatterSvg(parsed)
        : renderCartesianSvg(parsed);
  if (!svg) return null;
  return { title: parsed.title, chartType: parsed.kind, svg };
}

function resolveZipTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = [...baseDir.split('/').filter(Boolean), ...target.split('/')];
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '.' || !part) continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

async function readRels(zip: JSZip, relsPath: string): Promise<Map<string, { type: string; target: string }>> {
  const rels = new Map<string, { type: string; target: string }>();
  const file = zip.file(relsPath);
  if (!file) return rels;
  try {
    const parsed = xmlParser.parse(await file.async('string')) as { Relationships?: { Relationship?: Record<string, string> | Array<Record<string, string>> } };
    for (const rel of asArray(parsed.Relationships?.Relationship)) {
      if (rel['@_Id'] && rel['@_Target']) {
        rels.set(rel['@_Id'], { type: rel['@_Type'] ?? '', target: rel['@_Target'] });
      }
    }
  } catch {
    // Ignore unreadable rels
  }
  return rels;
}

function validateXmlEntry(xml: string, rootTagPattern: RegExp): void {
  if (!xml.trim()) throw new Error(DAMAGED_FILE);
  if (xml.length <= MAX_XML_VALIDATE_BYTES) {
    if (XMLValidator.validate(xml) !== true) throw new Error(DAMAGED_FILE);
    return;
  }
  // Very large worksheets: fast structural sanity check without multi-second full DOM validation
  const trimmed = xml.trimEnd();
  if (!rootTagPattern.test(trimmed)) throw new Error(DAMAGED_FILE);
}

/**
 * Validates OOXML/ODS XML integrity before SheetJS reads the package so truncated workbook.xml or worksheet XML
 * always produces a clean localized DAMAGED_FILE error instead of a raw parser error or empty sheet.
 */
export async function assertExcelPackageIntegrity(bytes: Buffer): Promise<void> {
  // Legacy OLE2 .xls (not a ZIP)
  if (bytes.length < 2 || bytes.readUInt16LE(0) !== 0x4b50) return;
  assertSoundZip(bytes);
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (cause) {
    throw new Error(DAMAGED_FILE, { cause });
  }
  const odsContent = zip.file('content.xml');
  if (odsContent && !zip.file('xl/workbook.xml')) {
    validateXmlEntry(await odsContent.async('string'), /<\/office:document-content>\s*$/);
    return;
  }
  const workbookFile = zip.file('xl/workbook.xml');
  if (!workbookFile) {
    if (!zip.file('xl/workbook.bin')) throw new Error(DAMAGED_FILE);
    return;
  }
  validateXmlEntry(await workbookFile.async('string'), /<\/(?:[a-z0-9_-]+:)?workbook>\s*$/i);
  const sst = zip.file('xl/sharedStrings.xml');
  if (sst) validateXmlEntry(await sst.async('string'), /<\/(?:[a-z0-9_-]+:)?sst>\s*$/i);
  for (const sheetFile of zip.file(/^xl\/worksheets\/[^/]+\.xml$/)) {
    validateXmlEntry(await sheetFile.async('string'), /<\/(?:[a-z0-9_-]+:)?worksheet>\s*$/i);
  }
}

/**
 * Counts legacy BIFF8 chart substreams inside an OLE2 `.xls` file.
 * In BIFF8, a chart substream begins with BOF record 0x0809, length 0x0010, version 0x0600, type 0x0020.
 */
function countLegacyXlsCharts(bytes: Buffer): number {
  let count = 0;
  for (let i = 0; i + 8 <= bytes.length; i++) {
    if (
      bytes[i] === 0x09 &&
      bytes[i + 1] === 0x08 &&
      bytes[i + 2] === 0x10 &&
      bytes[i + 3] === 0x00 &&
      bytes[i + 4] === 0x00 &&
      bytes[i + 5] === 0x06 &&
      bytes[i + 6] === 0x20 &&
      bytes[i + 7] === 0x00
    ) {
      count++;
      i += 7;
    }
  }
  return count;
}

/**
 * Validates OOXML/ODS spreadsheet XML integrity, counts uncalculated formulas, and extracts & renders
 * embedded charts (and chartsheets) from visible Excel/ODS sheets without leaking hidden-sheet charts.
 */
export async function inspectExcelPackage(
  bytes: Buffer,
  workbook?: XLSX.WorkBook,
  options: { renderCharts?: boolean; checkIntegrity?: boolean } = {}
): Promise<ExcelPackageReport> {
  const report: ExcelPackageReport = {
    chartsBySheet: new Map(),
    chartSheets: [],
    totalCharts: 0,
    unrenderedCharts: 0,
    embeddedPictures: 0,
    uncalculatedFormulas: 0,
  };
  const { renderCharts = true, checkIntegrity = true } = options;

  // Legacy OLE2 .xls (not a ZIP)
  if (bytes.length >= 2 && bytes.readUInt16LE(0) !== 0x4b50) {
    const xlsCharts = countLegacyXlsCharts(bytes);
    report.totalCharts = xlsCharts;
    report.unrenderedCharts = xlsCharts;
    return report;
  }

  if (checkIntegrity) await assertExcelPackageIntegrity(bytes);
  const zip = await JSZip.loadAsync(bytes);

  // ODS spreadsheet (ZIP with content.xml)
  const odsContent = zip.file('content.xml');
  if (odsContent && !zip.file('xl/workbook.xml')) {
    let odsCharts = 0;
    for (const file of zip.file(/content\.xml$/)) {
      if (file.name === 'content.xml') continue;
      const subXml = await file.async('string').catch(() => '');
      if (/<(?:[a-z0-9_-]+:)?chart\b/.test(subXml)) odsCharts++;
    }
    report.totalCharts = odsCharts;
    report.unrenderedCharts = odsCharts;
    return report;
  }

  // OOXML .xlsx / .xlsm
  const workbookFile = zip.file('xl/workbook.xml');
  if (!workbookFile) return report;

  for (const sheetFile of zip.file(/^xl\/worksheets\/[^/]+\.xml$/)) {
    const xml = await sheetFile.async('string');
    if (/<f[\s>/]/.test(xml)) {
      for (const [, attributes, content] of xml.matchAll(/<c\b([^>]*[^/>])>([\s\S]*?)<\/c>/g)) {
        if (/<f[\s>/]/.test(content) && !/<v[^>]*>[^<]/.test(content) && !/\st="str"/.test(attributes)) {
          report.uncalculatedFormulas++;
        }
      }
    }
  }

  // Map sheet names -> zip paths (worksheets and chartsheets)
  const wbRels = await readRels(zip, 'xl/_rels/workbook.xml.rels');
  const wbParsed = xmlParser.parse(await workbookFile.async('string')) as {
    workbook?: { sheets?: { sheet?: Record<string, string> | Array<Record<string, string>> } };
  };
  const sheetEntries = asArray(wbParsed.workbook?.sheets?.sheet).map((s) => {
    const rId = s['@_id'] ?? s['@_r:id'] ?? '';
    const rel = wbRels.get(rId);
    const target = rel ? resolveZipTarget('xl', rel.target) : '';
    const hidden = s['@_state'] === 'hidden' || s['@_state'] === 'veryHidden';
    const isChartSheet = target.includes('chartsheets/') || /chartsheet$/i.test(rel?.type ?? '');
    return { name: s['@_name'] ?? 'Sheet', target, hidden, isChartSheet };
  });

  const seenChartPaths = new Set<string>();
  const addChartToSheet = (sheetName: string, chartPath: string, xml: string) => {
    seenChartPaths.add(chartPath);
    report.totalCharts++;
    if (!renderCharts) {
      report.unrenderedCharts++;
      return;
    }
    const rendered = renderOoxmlChartToSvg(xml, workbook);
    if (!rendered) {
      report.unrenderedCharts++;
      return;
    }
    const list = report.chartsBySheet.get(sheetName) ?? [];
    list.push({ sheetName, ...rendered });
    report.chartsBySheet.set(sheetName, list);
  };

  const stripBalancedTag = (xml: string, tagName: string): string => {
    const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<(\\/?)${escaped}(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>`, 'g');
    let out = '';
    let last = 0;
    let depth = 0;
    let start = -1;
    for (const m of xml.matchAll(regex)) {
      const token = m[0];
      const isClose = m[1] === '/';
      if (!isClose && token.endsWith('/>')) {
        if (depth === 0) {
          out += xml.slice(last, m.index!);
          last = m.index! + token.length;
        }
        continue;
      }
      if (!isClose) {
        if (depth === 0) start = m.index!;
        depth++;
      } else if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          out += xml.slice(last, start);
          last = m.index! + token.length;
          start = -1;
        }
      }
    }
    return out + xml.slice(last);
  };

  const DRAWING_REF = /<(?:[a-z0-9_-]+:)?drawing\b[^>]*\b(?:[a-z0-9_-]+:)?id="([^"]+)"/g;
  const CHART_REF = /<([a-z0-9_-]+:)?chart\b[^>]*\b(?:[a-z0-9_-]+:)?id="([^"]+)"/g;
  const PIC_TAG = /<(?:[a-z0-9_-]+:)?pic\b/g;

  for (const entry of sheetEntries) {
    if (!entry.target) continue;
    const sheetXml = await zip.file(entry.target)?.async('string');
    if (!sheetXml) continue;
    if (!entry.hidden && entry.isChartSheet) report.chartSheets.push(entry.name);

    const sheetDir = entry.target.slice(0, entry.target.lastIndexOf('/'));
    const sheetBase = entry.target.slice(entry.target.lastIndexOf('/') + 1);
    const sheetRels = await readRels(zip, `${sheetDir}/_rels/${sheetBase}.rels`);
    const drawingIds = [...sheetXml.matchAll(DRAWING_REF)].map((m) => m[1]);
    for (const dId of drawingIds) {
      const dRel = sheetRels.get(dId);
      if (!dRel) continue;
      const drawingPath = resolveZipTarget(sheetDir, dRel.target);
      const rawDrawingXml = await zip.file(drawingPath)?.async('string');
      if (!rawDrawingXml) continue;
      // Exclude <mc:Fallback> blocks so Excel 2016+ chartEx fallbacks (<xdr:pic>) are not double-counted as separate pictures
      const drawingXml = stripBalancedTag(rawDrawingXml, 'mc:Fallback');
      const drawingDir = drawingPath.slice(0, drawingPath.lastIndexOf('/'));
      const drawingBase = drawingPath.slice(drawingPath.lastIndexOf('/') + 1);
      const drawingRels = await readRels(zip, `${drawingDir}/_rels/${drawingBase}.rels`);

      for (const [, prefix, rId] of drawingXml.matchAll(CHART_REF)) {
        const cRel = drawingRels.get(rId);
        if (!cRel) continue;
        const chartPath = resolveZipTarget(drawingDir, cRel.target);
        // Never leak hidden-sheet charts onto visible sheets: mark them seen and skip rendering/counting
        if (entry.hidden) {
          seenChartPaths.add(chartPath);
          continue;
        }
        const isChartEx =
          prefix?.toLowerCase() === 'cx:' ||
          /chartex/i.test(cRel.type) ||
          /\/chartEx[^/]*\.xml$/i.test(chartPath);
        if (isChartEx) {
          seenChartPaths.add(chartPath);
          report.totalCharts++;
          report.unrenderedCharts++;
          continue;
        }
        const chartXml = await zip.file(chartPath)?.async('string');
        if (chartXml) addChartToSheet(entry.name, chartPath, chartXml);
      }

      if (!entry.hidden) {
        report.embeddedPictures += (drawingXml.match(PIC_TAG) ?? []).length;
      }
    }
  }

  // Catch any truly unlinked chartEx* or chart*.xml files not referenced by any sheet (hidden sheets were already marked seen)
  for (const file of zip.file(/^xl\/charts\/chartEx[^/]*\.xml$/i)) {
    if (seenChartPaths.has(file.name)) continue;
    seenChartPaths.add(file.name);
    report.totalCharts++;
    report.unrenderedCharts++;
  }
  for (const file of zip.file(/^xl\/charts\/chart\d*\.xml$/i)) {
    if (seenChartPaths.has(file.name)) continue;
    const xml = await file.async('string');
    const fallbackSheet = sheetEntries.find((s) => !s.hidden)?.name ?? 'Charts';
    addChartToSheet(fallbackSheet, file.name, xml);
  }

  return report;
}
