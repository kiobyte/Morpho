import { XMLParser, XMLValidator } from 'fast-xml-parser';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { DAMAGED_FILE } from './plainFailure.js';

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
  /** Total number of charts found across the workbook (rendered + unrendered). */
  totalCharts: number;
  /** Number of charts that could not be rendered as SVG (unsupported type, missing data, or legacy format). */
  unrenderedCharts: number;
  /** Number of embedded drawings/pictures that are not charts. */
  embeddedPictures: number;
  /** Formula cells in .xlsx worksheets that lack a cached result. */
  uncalculatedFormulas: number;
}

interface SeriesData {
  name: string;
  categories: string[];
  values: Array<number | null>;
  xValues?: Array<number | null>;
}

interface ParsedChart {
  title: string;
  kind: 'col' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter';
  stacked: boolean;
  percentStacked: boolean;
  series: SeriesData[];
}

const PALETTE = ['#2563eb', '#e84514', '#0f766e', '#d97706', '#7c3aed', '#db2777', '#0284c7', '#65a30d'];
const MAX_XML_VALIDATE_BYTES = 8 * 1024 * 1024;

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

function readRangeFromWorkbook(formula: string | undefined, workbook: XLSX.WorkBook | undefined): Array<string | number | null> | undefined {
  if (!formula || !workbook) return undefined;
  const bang = formula.lastIndexOf('!');
  if (bang < 0) return undefined;
  const rawSheet = formula.slice(0, bang).trim();
  const sheetName = rawSheet.startsWith("'") && rawSheet.endsWith("'")
    ? rawSheet.slice(1, -1).replace(/''/g, "'")
    : rawSheet;
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return undefined;
  const ref = formula.slice(bang + 1).replace(/\$/g, '').trim();
  if (!/^[A-Z]+\d+(?::[A-Z]+\d+)?$/i.test(ref)) return undefined;
  try {
    const range = XLSX.utils.decode_range(ref.includes(':') ? ref : `${ref}:${ref}`);
    const out: Array<string | number | null> = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
        if (!cell || cell.v === undefined || cell.v === null) out.push(null);
        else if (typeof cell.v === 'number') out.push(cell.v);
        else out.push(XLSX.utils.format_cell(cell));
      }
    }
    return out;
  } catch {
    return undefined;
  }
}

function readStringCache(container: Record<string, unknown> | undefined, workbook?: XLSX.WorkBook): string[] {
  if (!container) return [];
  const strRef = container.strRef as Record<string, unknown> | undefined;
  const numRef = container.numRef as Record<string, unknown> | undefined;
  const multiRef = container.multiLvlStrRef as Record<string, unknown> | undefined;
  const cache = (
    strRef?.strCache ??
    container.strLit ??
    numRef?.numCache ??
    container.numLit
  ) as Record<string, unknown> | undefined;
  if (cache) {
    const pts = asArray(cache.pt as Record<string, unknown> | Array<Record<string, unknown>>);
    const ordered: string[] = [];
    for (const pt of pts) {
      const idx = Number(pt['@_idx']);
      const value = pt.v === undefined || pt.v === null ? '' : String(typeof pt.v === 'object' ? collectTextNodes(pt.v) : pt.v);
      if (Number.isInteger(idx) && idx >= 0) ordered[idx] = value;
      else ordered.push(value);
    }
    if (ordered.length > 0) return ordered.map((v) => v ?? '');
  }
  if (multiRef?.multiLvlStrCache) {
    const levels = asArray((multiRef.multiLvlStrCache as Record<string, unknown>).lvl as Record<string, unknown> | Array<Record<string, unknown>>);
    if (levels.length > 0) {
      const pts = asArray(levels[0].pt as Record<string, unknown> | Array<Record<string, unknown>>);
      const ordered: string[] = [];
      for (const pt of pts) {
        const idx = Number(pt['@_idx']);
        const value = pt.v === undefined || pt.v === null ? '' : String(typeof pt.v === 'object' ? collectTextNodes(pt.v) : pt.v);
        if (Number.isInteger(idx) && idx >= 0) ordered[idx] = value;
        else ordered.push(value);
      }
      if (ordered.length > 0) return ordered.map((v) => v ?? '');
    }
  }
  const formula = String(strRef?.f ?? numRef?.f ?? multiRef?.f ?? '');
  const cells = readRangeFromWorkbook(formula, workbook);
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
    const ordered: Array<number | null> = [];
    for (const pt of pts) {
      const idx = Number(pt['@_idx']);
      const raw = pt.v === undefined || pt.v === null ? '' : String(typeof pt.v === 'object' ? collectTextNodes(pt.v) : pt.v);
      const n = raw.trim() === '' ? null : Number(raw);
      const val = n !== null && Number.isFinite(n) ? n : null;
      if (Number.isInteger(idx) && idx >= 0) ordered[idx] = val;
      else ordered.push(val);
    }
    if (ordered.some((v) => v !== null)) return ordered.map((v) => (v === undefined ? null : v));
  }
  const formula = String(numRef?.f ?? '');
  const cells = readRangeFromWorkbook(formula, workbook);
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

  const chartKinds: Array<[string, ParsedChart['kind']]> = [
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

  let chosenKind: ParsedChart['kind'] | undefined;
  let stacked = false;
  let percentStacked = false;
  const series: SeriesData[] = [];

  for (const [key, defaultKind] of chartKinds) {
    const blocks = asArray(plotArea[key] as Record<string, unknown> | Array<Record<string, unknown>>);
    for (const block of blocks) {
      let kind = defaultKind;
      if (key === 'barChart' || key === 'bar3DChart') {
        const dir = String((block.barDir as Record<string, unknown> | undefined)?.['@_val'] ?? 'col').toLowerCase();
        if (dir === 'bar') kind = 'bar';
      }
      const grouping = String((block.grouping as Record<string, unknown> | undefined)?.['@_val'] ?? '').toLowerCase();
      if (grouping === 'stacked') stacked = true;
      if (grouping === 'percentstacked') {
        stacked = true;
        percentStacked = true;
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
              categories: xValues.map((x, idx) => (x === null ? String(idx + 1) : formatNumber(x))),
              values: yValues,
              xValues,
            });
          }
        } else {
          const categories = readStringCache(ser.cat as Record<string, unknown> | undefined, workbook);
          const values = readNumCache(ser.val as Record<string, unknown> | undefined, workbook);
          if (values.some((v) => v !== null)) {
            series.push({ name, categories, values });
          }
        }
      }
    }
  }

  if (!chosenKind || series.length === 0) return null;
  const fallbackTitle = series.length === 1 ? series[0].name : '';
  return { title: titleText || fallbackTitle, kind: chosenKind, stacked, percentStacked, series };
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  if (Number.isInteger(n)) return String(n);
  return Number(n.toFixed(2)).toString();
}

function niceStep(range: number, ticks: number): number {
  if (range <= 0) return 1;
  const rough = range / Math.max(1, ticks);
  const exp = 10 ** Math.floor(Math.log10(rough));
  const frac = rough / exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * exp;
}

function truncateLabel(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function renderLegend(names: string[], width: number, y: number): string {
  if (names.length <= 1) return '';
  const itemWidth = Math.min(130, Math.floor((width - 40) / Math.min(names.length, 5)));
  const perRow = Math.max(1, Math.floor((width - 40) / itemWidth));
  const parts: string[] = [];
  names.forEach((name, idx) => {
    const row = Math.floor(idx / perRow);
    const col = idx % perRow;
    const x = 24 + col * itemWidth;
    const cy = y + row * 18;
    const color = PALETTE[idx % PALETTE.length];
    parts.push(
      `<rect x="${x}" y="${cy - 9}" width="10" height="10" rx="2" fill="${color}"/>` +
      `<text x="${x + 15}" y="${cy}" font-size="11" fill="#334155">${escapeXml(truncateLabel(name, 14))}</text>`
    );
  });
  return parts.join('');
}

function renderPieSvg(chart: ParsedChart): string {
  const width = 640;
  const height = 340;
  const cx = 190;
  const cy = 185;
  const outerR = 115;
  const innerR = chart.kind === 'doughnut' ? 58 : 0;
  const ser = chart.series[0];
  const entries = ser.values
    .map((v, i) => ({ label: ser.categories[i] || `#${i + 1}`, value: Math.max(0, v ?? 0) }))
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

  const legend = entries.slice(0, 12).map((entry, i) => {
    const y = 76 + i * 20;
    const pct = `${((entry.value / total) * 100).toFixed(1)}%`;
    const color = PALETTE[i % PALETTE.length];
    return (
      `<rect x="350" y="${y - 10}" width="11" height="11" rx="2" fill="${color}"/>` +
      `<text x="367" y="${y}" font-size="11.5" fill="#1e293b">${escapeXml(truncateLabel(entry.label, 18))} (${formatNumber(entry.value)}, ${pct})</text>`
    );
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" style="max-width:100%;height:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','DejaVu Sans',sans-serif">` +
    `${chart.title ? `<title>${escapeXml(chart.title)}</title><text x="${width / 2}" y="28" text-anchor="middle" font-size="14" font-weight="600" fill="#0f172a">${escapeXml(chart.title)}</text>` : ''}` +
    `${slices.join('')}${legend}</svg>`;
}

function renderScatterSvg(chart: ParsedChart): string {
  const width = 640;
  const legendRows = chart.series.length > 1 ? Math.ceil(chart.series.length / 5) : 0;
  const height = 340 + legendRows * 18;
  const left = 64;
  const right = 24;
  const top = chart.title ? 44 : 24;
  const bottom = 44 + legendRows * 18;
  const plotW = width - left - right;
  const plotH = height - top - bottom;

  const xs: number[] = [];
  const ys: number[] = [];
  for (const ser of chart.series) {
    ser.values.forEach((y, i) => {
      const x = ser.xValues?.[i] ?? i + 1;
      if (y !== null && x !== null) {
        xs.push(x);
        ys.push(y);
      }
    });
  }
  if (xs.length === 0) return '';
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(0, ...ys);
  const maxY = Math.max(0, ...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  const mapX = (x: number) => left + ((x - minX) / spanX) * plotW;
  const mapY = (y: number) => top + plotH - ((y - minY) / spanY) * plotH;

  const grid: string[] = [];
  const stepY = niceStep(spanY, 5);
  for (let v = Math.floor(minY / stepY) * stepY; v <= maxY + stepY * 0.5; v += stepY) {
    const py = mapY(v);
    if (py < top - 1 || py > top + plotH + 1) continue;
    grid.push(
      `<line x1="${left}" y1="${py.toFixed(1)}" x2="${left + plotW}" y2="${py.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>` +
      `<text x="${left - 8}" y="${(py + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#64748b">${formatNumber(v)}</text>`
    );
  }

  const dots: string[] = [];
  chart.series.forEach((ser, sIdx) => {
    const color = PALETTE[sIdx % PALETTE.length];
    ser.values.forEach((y, i) => {
      const x = ser.xValues?.[i] ?? i + 1;
      if (y === null || x === null) return;
      dots.push(`<circle cx="${mapX(x).toFixed(1)}" cy="${mapY(y).toFixed(1)}" r="4" fill="${color}" opacity="0.88"/>`);
    });
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" style="max-width:100%;height:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','DejaVu Sans',sans-serif">` +
    `${chart.title ? `<title>${escapeXml(chart.title)}</title><text x="${width / 2}" y="26" text-anchor="middle" font-size="14" font-weight="600" fill="#0f172a">${escapeXml(chart.title)}</text>` : ''}` +
    `${grid.join('')}` +
    `<line x1="${left}" y1="${top}" x2="${left}" y2="${top + plotH}" stroke="#94a3b8" stroke-width="1.2"/>` +
    `<line x1="${left}" y1="${top + plotH}" x2="${left + plotW}" y2="${top + plotH}" stroke="#94a3b8" stroke-width="1.2"/>` +
    `${dots.join('')}` +
    `${renderLegend(chart.series.map((s) => s.name), width, height - legendRows * 18 + 6)}` +
    `</svg>`;
}

function renderCartesianSvg(chart: ParsedChart): string {
  const count = Math.max(...chart.series.map((s) => Math.max(s.values.length, s.categories.length)));
  if (count === 0) return '';
  const categories = Array.from({ length: count }, (_, i) => chart.series[0].categories[i] || String(i + 1));
  const width = 640;
  const legendRows = chart.series.length > 1 ? Math.ceil(chart.series.length / 5) : 0;
  const height = (chart.kind === 'bar' ? Math.max(300, Math.min(540, 100 + count * 28)) : 340) + legendRows * 18;
  const left = chart.kind === 'bar' ? 110 : 64;
  const right = 24;
  const top = chart.title ? 44 : 24;
  const bottom = (chart.kind === 'bar' ? 38 : 54) + legendRows * 18;
  const plotW = width - left - right;
  const plotH = height - top - bottom;

  let minVal = 0;
  let maxVal = 0;
  if (chart.percentStacked) {
    maxVal = 100;
  } else if (chart.stacked) {
    for (let i = 0; i < count; i++) {
      let pos = 0;
      let neg = 0;
      for (const s of chart.series) {
        const v = s.values[i] ?? 0;
        if (v >= 0) pos += v;
        else neg += v;
      }
      maxVal = Math.max(maxVal, pos);
      minVal = Math.min(minVal, neg);
    }
  } else {
    for (const s of chart.series) {
      for (const v of s.values) {
        if (v === null) continue;
        maxVal = Math.max(maxVal, v);
        minVal = Math.min(minVal, v);
      }
    }
  }
  if (maxVal === minVal) maxVal = minVal + 1;
  const step = niceStep(maxVal - minVal, 5);
  const axisMin = Math.floor(minVal / step) * step;
  const axisMax = Math.ceil(maxVal / step) * step;
  const span = axisMax - axisMin || 1;

  const shapes: string[] = [];
  if (chart.kind === 'bar') {
    const mapX = (v: number) => left + ((v - axisMin) / span) * plotW;
    const zeroX = mapX(0);
    for (let v = axisMin; v <= axisMax + step * 0.01; v += step) {
      const px = mapX(v);
      shapes.push(
        `<line x1="${px.toFixed(1)}" y1="${top}" x2="${px.toFixed(1)}" y2="${top + plotH}" stroke="#e2e8f0" stroke-width="1"/>` +
        `<text x="${px.toFixed(1)}" y="${top + plotH + 16}" text-anchor="middle" font-size="10.5" fill="#64748b">${formatNumber(v)}${chart.percentStacked ? '%' : ''}</text>`
      );
    }
    const slotH = plotH / count;
    const barGap = 4;
    categories.forEach((cat, i) => {
      const y0 = top + i * slotH;
      shapes.push(
        `<text x="${left - 8}" y="${(y0 + slotH / 2 + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#334155">${escapeXml(truncateLabel(cat, 14))}</text>`
      );
      if (chart.stacked) {
        const totalAbs = chart.percentStacked
          ? chart.series.reduce((sum, s) => sum + Math.abs(s.values[i] ?? 0), 0) || 1
          : 1;
        let accPos = 0;
        let accNeg = 0;
        const barH = Math.max(4, slotH * 0.65);
        const by = y0 + (slotH - barH) / 2;
        chart.series.forEach((s, sIdx) => {
          const raw = s.values[i] ?? 0;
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
          if (v === null) return;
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
    const mapY = (v: number) => top + plotH - ((v - axisMin) / span) * plotH;
    const zeroY = mapY(0);
    for (let v = axisMin; v <= axisMax + step * 0.01; v += step) {
      const py = mapY(v);
      shapes.push(
        `<line x1="${left}" y1="${py.toFixed(1)}" x2="${left + plotW}" y2="${py.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>` +
        `<text x="${left - 8}" y="${(py + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#64748b">${formatNumber(v)}${chart.percentStacked ? '%' : ''}</text>`
      );
    }

    const slotW = plotW / count;
    const labelEvery = Math.max(1, Math.ceil(count / 12));
    categories.forEach((cat, i) => {
      if (i % labelEvery !== 0 && i !== count - 1) return;
      const cx = left + (i + 0.5) * slotW;
      shapes.push(
        `<text x="${cx.toFixed(1)}" y="${top + plotH + 18}" text-anchor="middle" font-size="10.5" fill="#334155">${escapeXml(truncateLabel(cat, 10))}</text>`
      );
    });

    if (chart.kind === 'col') {
      categories.forEach((_cat, i) => {
        const x0 = left + i * slotW;
        if (chart.stacked) {
          const totalAbs = chart.percentStacked
            ? chart.series.reduce((sum, s) => sum + Math.abs(s.values[i] ?? 0), 0) || 1
            : 1;
          let accPos = 0;
          let accNeg = 0;
          const barW = Math.max(4, slotW * 0.58);
          const bx = x0 + (slotW - barW) / 2;
          chart.series.forEach((s, sIdx) => {
            const raw = s.values[i] ?? 0;
            const v = chart.percentStacked ? (raw / totalAbs) * 100 : raw;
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
          const barW = Math.max(3, groupW / chart.series.length);
          const gx = x0 + (slotW - groupW) / 2;
          chart.series.forEach((s, sIdx) => {
            const v = s.values[i];
            if (v === null) return;
            const y1 = mapY(v);
            const y2 = zeroY;
            const bx = gx + sIdx * barW;
            shapes.push(
              `<rect x="${bx.toFixed(1)}" y="${Math.min(y1, y2).toFixed(1)}" width="${Math.max(2, barW - 1.5).toFixed(1)}" height="${Math.max(1, Math.abs(y2 - y1)).toFixed(1)}" rx="1.5" fill="${PALETTE[sIdx % PALETTE.length]}"/>`
            );
          });
        }
      });
    } else {
      // Line or Area chart
      chart.series.forEach((s, sIdx) => {
        const color = PALETTE[sIdx % PALETTE.length];
        const pts: Array<{ x: number; y: number }> = [];
        s.values.forEach((v, i) => {
          if (v === null) return;
          pts.push({ x: left + (i + 0.5) * slotW, y: mapY(v) });
        });
        if (pts.length === 0) return;
        const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        if (chart.kind === 'area' && pts.length > 1) {
          const areaPath = `M ${pts[0].x.toFixed(1)} ${zeroY.toFixed(1)} ` +
            pts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') +
            ` L ${pts[pts.length - 1].x.toFixed(1)} ${zeroY.toFixed(1)} Z`;
          shapes.push(`<path d="${areaPath}" fill="${color}" opacity="0.22"/>`);
        }
        if (pts.length > 1) {
          shapes.push(`<polyline points="${poly}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`);
        }
        for (const p of pts) {
          shapes.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="${color}"/>`);
        }
      });
    }

    shapes.push(`<line x1="${left}" y1="${top}" x2="${left}" y2="${top + plotH}" stroke="#94a3b8" stroke-width="1.2"/>`);
    shapes.push(`<line x1="${left}" y1="${zeroY.toFixed(1)}" x2="${left + plotW}" y2="${zeroY.toFixed(1)}" stroke="#94a3b8" stroke-width="1.2"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" style="max-width:100%;height:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','DejaVu Sans',sans-serif">` +
    `${chart.title ? `<title>${escapeXml(chart.title)}</title><text x="${width / 2}" y="26" text-anchor="middle" font-size="14" font-weight="600" fill="#0f172a">${escapeXml(chart.title)}</text>` : ''}` +
    `${shapes.join('')}` +
    `${renderLegend(chart.series.map((s) => s.name), width, height - legendRows * 18 + 6)}` +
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
 * embedded charts (and chartsheets) from Excel/ODS workbooks.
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

  const zip = await JSZip.loadAsync(bytes);

  // ODS spreadsheet (ZIP with content.xml)
  const odsContent = zip.file('content.xml');
  if (odsContent && !zip.file('xl/workbook.xml')) {
    const xml = await odsContent.async('string');
    if (checkIntegrity) validateXmlEntry(xml, /<\/office:document-content>\s*$/);
    let odsCharts = 0;
    for (const file of zip.file(/content\.xml$/)) {
      if (file.name === 'content.xml') continue;
      const subXml = await file.async('string').catch(() => '');
      if (/<chart:chart\b/.test(subXml)) odsCharts++;
    }
    report.totalCharts = odsCharts;
    report.unrenderedCharts = odsCharts;
    return report;
  }

  // OOXML .xlsx / .xlsm
  const workbookFile = zip.file('xl/workbook.xml');
  if (checkIntegrity) {
    if (!workbookFile) {
      // Only treat missing workbook.xml as damaged if this isn't an xlsb binary workbook
      if (!zip.file('xl/workbook.bin')) throw new Error(DAMAGED_FILE);
      return report;
    }
    validateXmlEntry(await workbookFile.async('string'), /<\/(?:[a-z0-9_-]+:)?workbook>\s*$/i);
    const sst = zip.file('xl/sharedStrings.xml');
    if (sst) validateXmlEntry(await sst.async('string'), /<\/(?:[a-z0-9_-]+:)?sst>\s*$/i);
  }

  const worksheetFiles = zip.file(/^xl\/worksheets\/[^/]+\.xml$/);
  for (const sheetFile of worksheetFiles) {
    const xml = await sheetFile.async('string');
    if (checkIntegrity) validateXmlEntry(xml, /<\/(?:[a-z0-9_-]+:)?worksheet>\s*$/i);
    if (/<f[\s>/]/.test(xml)) {
      for (const [, attributes, content] of xml.matchAll(/<c\b([^>]*[^/>])>([\s\S]*?)<\/c>/g)) {
        if (/<f[\s>/]/.test(content) && !/<v[^>]*>[^<]/.test(content) && !/\st="str"/.test(attributes)) {
          report.uncalculatedFormulas++;
        }
      }
    }
  }

  if (!workbookFile) return report;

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

  for (const entry of sheetEntries) {
    if (entry.hidden || !entry.target) continue;
    const sheetXml = await zip.file(entry.target)?.async('string');
    if (!sheetXml) continue;
    if (entry.isChartSheet) report.chartSheets.push(entry.name);

    const sheetDir = entry.target.slice(0, entry.target.lastIndexOf('/'));
    const sheetBase = entry.target.slice(entry.target.lastIndexOf('/') + 1);
    const sheetRels = await readRels(zip, `${sheetDir}/_rels/${sheetBase}.rels`);
    const drawingIds = [...sheetXml.matchAll(/<drawing\b[^>]*\br:id="([^"]+)"/g)].map((m) => m[1]);
    for (const dId of drawingIds) {
      const dRel = sheetRels.get(dId);
      if (!dRel) continue;
      const drawingPath = resolveZipTarget(sheetDir, dRel.target);
      const drawingXml = await zip.file(drawingPath)?.async('string');
      if (!drawingXml) continue;
      const drawingDir = drawingPath.slice(0, drawingPath.lastIndexOf('/'));
      const drawingBase = drawingPath.slice(drawingPath.lastIndexOf('/') + 1);
      const drawingRels = await readRels(zip, `${drawingDir}/_rels/${drawingBase}.rels`);

      for (const [, rId] of drawingXml.matchAll(/<c:chart\b[^>]*\br:id="([^"]+)"/g)) {
        const cRel = drawingRels.get(rId);
        if (!cRel) continue;
        const chartPath = resolveZipTarget(drawingDir, cRel.target);
        const chartXml = await zip.file(chartPath)?.async('string');
        if (chartXml) addChartToSheet(entry.name, chartPath, chartXml);
      }
      for (const [, rId] of drawingXml.matchAll(/<cx:chart\b[^>]*\br:id="([^"]+)"/g)) {
        const cRel = drawingRels.get(rId);
        if (!cRel) continue;
        seenChartPaths.add(resolveZipTarget(drawingDir, cRel.target));
        report.totalCharts++;
        report.unrenderedCharts++;
      }
      report.embeddedPictures += (drawingXml.match(/<xdr:pic\b/g) ?? []).length;
    }
  }

  // Catch any chartEx* or unlinked chart*.xml files not referenced via sheet drawings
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
