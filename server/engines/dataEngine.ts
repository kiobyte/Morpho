import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { nanoid } from 'nanoid';
import * as TOML from 'smol-toml';
import JSZip from 'jszip';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import type { ArchiveEntryInfo, ConversionOptions, FileMetadata } from '../../shared/types.js';
import { zipDate } from './archiveEngine.js';
import { renderHtmlToPdf } from './docEngine.js';
import { syntaxFailure } from './plainFailure.js';
import { mergePdfs } from './pdfToolboxEngine.js';
import { fitTable, PAPER, printLook, type PrintLook } from './printLayout.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { EXACT_YAML, isRawJSON, parseJson, toJson } from './exactNumbers.js';
import { assertExcelPackageIntegrity, inspectExcelPackage, type ExcelPackageReport, type RenderedChart } from './ooxmlCharts.js';
import { canCopyXlsx, EXCEL_LIMITS, openWorkbook, readWorkbookTables, sheetName, tableOf, uniqueName, type DataTable, type TableRow } from './spreadsheet.js';
import { htmlOpening } from './textLanguage.js';
import { countLines, readTextFile, startOf, withBom } from './textDecoding.js';
import { generateTypeScript } from './typeInference.js';
import { buildXml, parseXml, reformatXml } from './xmlText.js';

export interface DataConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
  /** Set when the result is not in the requested format: several tables become one CSV each inside a ZIP. */
  outputFormat?: string;
  archiveEntries?: ArchiveEntryInfo[];
}

/** 2024-01-01 stays 2024-01-01 instead of growing a time and a time zone. TOML dates know what they are; YAML's do not. */
function dateText(date: Date): string {
  const iso = date.toISOString();
  return (date instanceof TOML.TomlDate ? iso : iso.replace(/T00:00:00\.000Z$/, '')).replace(/\.000(?=Z|[+-]|$)/, '');
}

function mapDeep(value: unknown, leaf: (v: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => mapDeep(v, leaf));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapDeep(v, leaf)]));
  }
  return leaf(value);
}

function sortObjectDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectDeep);
  if (isRecord(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortObjectDeep(value[key])]));
  }
  return value;
}

/** Settings that are written more than once in the same section belong to a list, as in Git or systemd files. */
function addSetting(section: Record<string, unknown>, key: string, value: string | null): void {
  const earlier = section[key];
  if (earlier === undefined) section[key] = value;
  else if (Array.isArray(earlier)) earlier.push(value);
  else section[key] = [earlier, value];
}

const unquote = (text: string) => (/^(["']).*\1$/s.test(text) && text.length > 1 ? text.slice(1, -1) : text);

// Only opt in to escapes on files we wrote that way. Ordinary quoted INI
// values such as "C:\new\test" must keep their literal backslashes.
const INI_ESCAPES = '; Mutabo: double-quoted values use JSON escapes';

function parseIni(text: string): Record<string, unknown> {
  const escaped = text.startsWith(INI_ESCAPES + '\n') || text.startsWith(INI_ESCAPES + '\r\n');
  // Without a prototype, so that a section called "constructor" is nothing special
  const newSection = () => Object.create(null) as Record<string, unknown>;
  const result = newSection();
  let section = result;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const heading = line.match(/^\[(.+)\]$/)?.[1].trim();
    if (heading !== undefined) {
      const known = result[heading];
      const name = known === undefined || isRecord(known) ? heading : `[${heading}]`; // a setting has that name already
      section = (result[name] ??= newSection()) as Record<string, unknown>;
      continue;
    }
    const [, key, value] = line.match(/^(.*?)\s*(?:=|:(?=\s|$))\s*(.*)$/s) ?? [];
    if (key) addSetting(section, key, escaped && value.startsWith('"') ? JSON.parse(value) : unquote(value));
    else if (key === undefined) addSetting(section, line, null); // a switch such as "skip-networking"
  }
  return result;
}

function stringifyIni(data: unknown): string {
  const obj = isRecord(data) ? data : { items: data };
  let escaped = false;
  const checkKey = (key: string, section = false) => {
    if (/[\r\n\u2028\u2029]/.test(key)) throw new Error('INI 的键名和分区名不能包含换行符');
    // A comment, section header or separator would change which setting gets read.
    if (!key || key.trim() !== key || /[\x00-\x1f]/.test(key) || (!section && /^(?:[;#]|\[)|=|:(?=\s|$)/.test(key))) {
      throw new Error('INI 无法保留这个键名或分区名，请修改名称或使用 JSON');
    }
  };
  const formatValue = (value: unknown): string => {
    const text = typeof value === 'object' ? toJson(value) : String(value);
    if (!/[\x00-\x1f\u2028\u2029]|^[\s"']|[\s"']$/.test(text)) return text;
    escaped = true;
    return JSON.stringify(text).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  };
  const lines = (settings: Record<string, unknown>) =>
    Object.entries(settings).flatMap(([key, value]) => {
      checkKey(key);
      const values = Array.isArray(value) && value.length > 0 && !value.some((v) => v && typeof v === 'object') ? value : [value];
      return values.map((v) => (v === null || v === undefined ? key : `${key} = ${formatValue(v)}`));
    });
  const sections = Object.entries(obj).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]));
  const root = lines(Object.fromEntries(Object.entries(obj).filter(([, value]) => !isRecord(value))));
  for (const [name] of sections) checkKey(name, true);
  const body = [
    ...(root.length > 0 ? [root.join('\n')] : []),
    ...sections.map(([name, settings]) => [`[${name}]`, ...lines(settings)].join('\n')),
  ].join('\n\n');
  return escaped ? INI_ESCAPES + '\n' + body : body;
}

/** The rules of dotenv: "export" in front, comments behind, quoted values over several lines. */
function parseEnv(text: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  const line =
    /^[ \t]*(?:export[ \t]+)?([\p{L}\p{N}_.-]+)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\[\s\S])*)"[ \t]*(?:#.*)?$|'([^']*)'[ \t]*(?:#.*)?$|(.*)$)/gmu;
  const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
  for (const [, key, double, single, plain] of text.replace(/\r\n?/g, '\n').matchAll(line)) {
    result[key] = double?.replace(/\\([nrt"\\])/g, (_all, c: string) => escapes[c]) ?? single ?? plain.replace(/(^|\s+)#.*$/, '').trim();
  }
  return result;
}

/** Letters of any script stay: turning them all into "_" would let the keys overwrite each other. */
function toEnv(data: unknown, keepNames: boolean): { text: string; warnings: string[] } {
  const entries = new Map<string, string>();
  const used = new Set<string>();
  const clashes: string[] = [];
  const visit = (value: unknown, name: string): void => {
    if (value && typeof value === 'object') {
      const children = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
      for (const [key, child] of children) {
        const part = keepNames ? key : key.replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').toUpperCase();
        visit(child, name ? `${name}_${part}` : Array.isArray(value) ? `ITEM_${part}` : part);
      }
      return;
    }
    const wanted = !keepNames && /^\d/.test(name) ? `_${name}` : name || 'VALUE';
    const unique = keepNames ? wanted : uniqueName(wanted, used);
    if (unique !== wanted) clashes.push(`${wanted} → ${unique}`);
    entries.set(unique, String(value ?? ''));
  };
  visit(data, '');

  const text = [...entries].map(([k, v]) => `${k}=${/[\s"'#\\]/.test(v) ? JSON.stringify(v) : v}`).join('\n') + '\n';
  const warnings: string[] = [];
  if (clashes.length > 0) warnings.push(`有 ${clashes.length} 个变量重名，已加编号：${clashes.slice(0, 3).join('、')}`);
  if ([...entries.keys()].some((k) => !/^[\w.-]+$/.test(k))) warnings.push('部分变量名含中文等非英文字符，有些程序可能读不了');
  return { text, warnings };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date) && !isRawJSON(value);

function toCell(value: unknown): unknown {
  if (value instanceof Date) return dateText(value);
  return isRecord(value) || Array.isArray(value) ? toJson(value) : value;
}

function listToRows(list: unknown[]): TableRow[] {
  if (!list.some((v) => v && typeof v === 'object' && !isRawJSON(v))) return list.map((v, i) => ({ index: i + 1, value: toCell(v) }));
  return list.map((v) => {
    if (v === null || v === undefined) return {};
    if (typeof v !== 'object' || v instanceof Date || isRawJSON(v)) return { value: toCell(v) };
    return Object.fromEntries(Object.entries(v).map(([k, cell]) => [k, toCell(cell)]));
  });
}

const isAttribute = (key: string) => key.startsWith('@_');

/** The records in an XML file, however deep: <orders><order/><order/></orders> has a row for every order. */
function xmlTables(data: unknown): { tables: DataTable[]; leftOut: string[] } {
  let node = data;
  while (isRecord(node)) {
    const entries = Object.entries(node).filter(([key]) => !isAttribute(key) && key !== '#text');
    const lists = entries.filter((e): e is [string, unknown[]] => Array.isArray(e[1]) && (entries.length === 1 || e[1].some(isRecord)));
    if (lists.length > 0) {
      return {
        tables: lists.map(([name, list]) => ({ name: lists.length > 1 ? name : '', rows: withPlainAttributes(listToRows(list)) })),
        leftOut: entries.filter(([key]) => !lists.some(([name]) => name === key)).map(([key]) => key),
      };
    }
    if (entries.length !== 1 || !isRecord(entries[0][1])) return { tables: [{ name: '', rows: withPlainAttributes(listToRows([node])) }], leftOut: [] };
    node = entries[0][1];
  }
  return toTables(node);
}

/** The heading of a column is "id", not "@_id", unless there is an element of that name as well. */
function withPlainAttributes(rows: TableRow[]): TableRow[] {
  const names = new Set(columnNames(rows));
  const plain = (key: string) => (isAttribute(key) && !names.has(key.slice(2)) ? key.slice(2) : key);
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [plain(key), value])));
}

/** What the data looks like as a table, or as several: {"orders": [...], "customers": [...]}. */
function toTables(data: unknown): { tables: DataTable[]; leftOut: string[] } {
  if (Array.isArray(data)) return { tables: [{ name: '', rows: listToRows(data) }], leftOut: [] };
  if (!isRecord(data)) return { tables: [{ name: '', rows: [{ value: toCell(data) }] }], leftOut: [] };
  const entries = Object.entries(data);
  const lists = entries.filter((e): e is [string, unknown[]] => Array.isArray(e[1]) && e[1].some(isRecord));
  if (lists.length > 0 && (lists.length === entries.length || entries.length <= 4)) {
    return {
      tables: lists.map(([name, list]) => ({ name: lists.length > 1 ? name : '', rows: listToRows(list) })),
      leftOut: entries.filter(([k]) => !lists.some(([name]) => name === k)).map(([k]) => k),
    };
  }
  return { tables: [{ name: '', rows: entries.map(([key, value]) => ({ key, value: toCell(value) })) }], leftOut: [] };
}

function generateSql(source: DataTable, tableName: string): string {
  const { rows } = source;
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
  if (rows.length === 0) return `-- No rows found for table ${tableName}\n`;
  // The whole column decides: one text among numbers makes it TEXT, or the INSERT would fail
  const columns = columnsOf(source).map((name) => {
    const values = rows.map((r) => r[name]).filter((v) => v !== null && v !== undefined);
    const all = (...types: string[]) => values.length > 0 && values.every((v) => types.includes(typeof v));
    return { name, type: all('number', 'bigint') ? 'NUMERIC' : all('boolean') ? 'BOOLEAN' : 'TEXT' };
  });
  const literal = (value: unknown, type: string): string => {
    if (value === null || value === undefined) return 'NULL';
    if (type === 'NUMERIC') return typeof value === 'bigint' || Number.isFinite(value) ? String(value) : 'NULL';
    if (type === 'BOOLEAN') return value ? 'TRUE' : 'FALSE';
    return `'${String(value).replace(/'/g, "''")}'`;
  };
  const table = quote(tableName);
  const names = columns.map((c) => quote(c.name)).join(', ');
  return [
    `CREATE TABLE IF NOT EXISTS ${table} (\n${columns.map((c) => `  ${quote(c.name)} ${c.type}`).join(',\n')}\n);`,
    '',
    ...rows.map((r) => `INSERT INTO ${table} (${names}) VALUES (${columns.map((c) => literal(r[c.name], c.type)).join(', ')});`),
    '',
  ].join('\n');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Figures line up best in the plain font of the system. */
function tableLook(theme: ConversionOptions['pdfTheme']): PrintLook {
  const look = printLook(theme);
  return theme === 'classic' || theme === 'mono' ? look : { ...look, font: '"Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif' };
}

/** In one piece, a long table takes a browser several GB: a page holds this many cells at most, and lays them out in small tables. */
const CELLS_PER_PRINT = 16_000;
const ROWS_PER_TABLE = 100;
const PRINT_MARGIN = 53; // 14 mm in px

function renderChartFigures(charts: RenderedChart[] | undefined): string {
  if (!charts || charts.length === 0) return '';
  return charts.map((chart) => `<figure class="chart">${chart.svg}</figure>`).join('\n');
}

async function printTables(
  tables: DataTable[],
  title: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  warnings: string[],
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal,
  chartsBySheet?: Map<string, RenderedChart[]>,
  sheetNames?: string[]
): Promise<void> {
  const paper = options.pageSize === 'Letter' ? 'Letter' : 'A4';
  const look = tableLook(options.pdfTheme);
  const { width, height } = PAPER[paper];
  const room = { portrait: width - 2 * PRINT_MARGIN, landscape: height - 2 * PRINT_MARGIN };

  const usedChartSheets = new Set<string>();
  const prints: Array<{ landscape: boolean; cells: number; body: string[] }> = [];
  for (const [tableIndex, table] of tables.entries()) {
    const { name, rows } = table;
    const sheetKey = name || sheetNames?.[tableIndex] || '';
    const sheetCharts = sheetKey ? chartsBySheet?.get(sheetKey) : undefined;
    if (sheetCharts && sheetKey) usedChartSheets.add(sheetKey);

    const cols = columnsOf(table);
    const headings = headingsOf(table);
    const texts = rows.map((r) => cols.map((c) => String(r[c] ?? '')));
    if (cols.length > 0) {
      const { landscape, scale, widths } = fitTable([headings, ...texts], cols.length, room, 13, 24, options.pdfTheme === 'mono');
      const columns = `<colgroup>${widths.map((w) => `<col style="width: ${w.toFixed(3)}%">`).join('')}</colgroup>`;
      const rowsPerPrint = Math.max(1, Math.floor(CELLS_PER_PRINT / Math.max(1, cols.length)));
      for (let from = 0; from === 0 || from < texts.length; from += rowsPerPrint) {
        const part = texts.slice(from, from + rowsPerPrint);
        const cells = part.length * cols.length;
        let print = prints.at(-1);
        if (!print || print.landscape !== landscape || print.cells + cells > CELLS_PER_PRINT) prints.push((print = { landscape, cells: 0, body: [] }));
        print.cells += cells;
        const blocks: string[] = [];
        for (let i = 0; i < part.length; i += ROWS_PER_TABLE) {
          // A row stays on one page unless it may be longer than that
          const lines = part.slice(i, i + ROWS_PER_TABLE).map((r) => `<tr${r.some((text) => text.length > 300) ? '' : ' class="whole"'}>${r.map((text) => `<td>${escapeHtml(text)}</td>`).join('')}</tr>`);
          blocks.push(`<table>${columns}<tbody>${lines.join('\n')}</tbody></table>`);
        }
        const isLastPart = from + rowsPerPrint >= texts.length;
        // The browser repeats the head of the outer table on every page
        print.body.push(
          `${name && from === 0 ? `<h2>${escapeHtml(name)}</h2>` : ''}${from === 0 ? titlesAsHtml(table) : ''}<table style="--fit: ${scale.toFixed(3)}">${columns}` +
            `<thead><tr>${headings.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>` +
            `<tbody><tr><td class="rows" colspan="${Math.max(1, cols.length)}">${blocks.join('\n')}</td></tr></tbody></table>` +
            `${isLastPart ? renderChartFigures(sheetCharts) : ''}`
        );
      }
    } else if (sheetCharts && sheetCharts.length > 0) {
      let print = prints.at(-1);
      if (!print || print.landscape) prints.push((print = { landscape: false, cells: 0, body: [] }));
      print.body.push(`${sheetKey ? `<h2>${escapeHtml(sheetKey)}</h2>` : ''}${renderChartFigures(sheetCharts)}`);
    }
  }
  if (chartsBySheet) {
    for (const [sheetKey, charts] of chartsBySheet) {
      if (usedChartSheets.has(sheetKey) || charts.length === 0) continue;
      let print = prints.at(-1);
      if (!print || print.landscape) prints.push((print = { landscape: false, cells: 0, body: [] }));
      print.body.push(`${sheetKey ? `<h2>${escapeHtml(sheetKey)}</h2>` : ''}${renderChartFigures(charts)}`);
    }
  }
  if (prints.length === 0) prints.push({ landscape: false, cells: 0, body: [] });

  const files: string[] = [];
  try {
    for (const [i, { landscape, cells, body }] of prints.entries()) {
      if (signal?.aborted) throw new ConversionCancelledError();
      const html = `<!doctype html>
${htmlOpening(body.join(''))}
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: ${paper}${landscape ? ' landscape' : ''}; margin: 14mm; }
  body { margin: 0; font-family: ${look.font}; color: ${look.fg}; }
  h1 { font-size: 20px; margin: 0 0 16px; padding-bottom: 8px; border-bottom: 2px solid ${look.accent}; }
  h2 { font-size: 16px; margin: 28px 0 12px; break-after: avoid; }
  .title { font-size: 14px; font-weight: 600; margin: 0 0 10px; break-after: avoid; }
  table { border-collapse: collapse; table-layout: fixed; width: 100%; font-size: calc(13px * var(--fit)); }
  th, td { padding: calc(8px * var(--fit)) calc(12px * var(--fit)); text-align: left; overflow-wrap: anywhere; }
  th { background: ${look.codeBg}; border-bottom: 2px solid ${look.fg}; font-weight: 600; vertical-align: bottom; }
  td { border-bottom: 1px solid #e2e6ec; vertical-align: top; white-space: pre-wrap; }
  tr:nth-child(even) td { background: #fafbfc; }
  .whole { break-inside: avoid; }
  td.rows { padding: 0; border: 0; white-space: normal; }
  figure.chart { margin: 18px 0; break-inside: avoid; text-align: center; }
  figure.chart svg { max-width: 100%; height: auto; }
</style>
</head>
<body>
${i === 0 ? `<h1>${escapeHtml(title)}</h1>` : ''}
${body.join('\n')}
</body>
</html>`;
      const file = prints.length === 1 ? outputPath : path.join(tempDir, `table-${Date.now()}-${nanoid(6)}.pdf`);
      if (prints.length > 1) files.push(file);
      await renderHtmlToPdf(html, file, options, tempDir, signal, { tagged: prints.length === 1 && cells < CELLS_PER_PRINT / 4, warnings });
      onProgress?.(60 + Math.round((30 * (i + 1)) / prints.length), `已排好 ${i + 1}/${prints.length} 部分`);
    }
    if (files.length > 0) {
      await mergePdfs(files.map((filePath) => ({ filePath, originalName: path.basename(filePath) })), outputPath, undefined, signal);
    }
  } finally {
    await Promise.all(files.map((file) => fs.unlink(file).catch(() => {})));
  }
}

function generateHtmlTables(
  tables: DataTable[],
  title: string,
  theme: ConversionOptions['pdfTheme'],
  chartsBySheet?: Map<string, RenderedChart[]>,
  sheetNames?: string[]
): string {
  const look = tableLook(theme);
  const usedChartSheets = new Set<string>();
  const parts = tables.map((table, tableIndex) => {
    const { name, rows } = table;
    const sheetKey = name || sheetNames?.[tableIndex] || '';
    const sheetCharts = sheetKey ? chartsBySheet?.get(sheetKey) : undefined;
    if (sheetCharts && sheetKey) usedChartSheets.add(sheetKey);
    const cols = columnsOf(table);
    const head = headingsOf(table).map((c) => `<th>${escapeHtml(c)}</th>`).join('');
    const lines = rows.map((r) => `<tr>${cols.map((c) => `<td>${escapeHtml(String(r[c] ?? ''))}</td>`).join('')}</tr>`);
    const tableMarkup = cols.length > 0
      ? `<table><thead><tr>${head}</tr></thead><tbody>${lines.join('\n')}</tbody></table>`
      : '';
    return `${name ? `<h2>${escapeHtml(name)}</h2>\n  ` : ''}${titlesAsHtml(table)}${tableMarkup}${renderChartFigures(sheetCharts)}`;
  });
  if (chartsBySheet) {
    for (const [sheetKey, charts] of chartsBySheet) {
      if (usedChartSheets.has(sheetKey) || charts.length === 0) continue;
      parts.push(`${sheetKey ? `<h2>${escapeHtml(sheetKey)}</h2>\n  ` : ''}${renderChartFigures(charts)}`);
    }
  }
  const body = parts.join('\n  ');

  return `<!doctype html>
${htmlOpening(body)}
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: ${look.font}; margin: 36px; color: ${look.fg}; background: #fff; }
  h1 { font-size: 20px; margin: 0 0 16px; letter-spacing: -0.02em; }
  h2 { font-size: 16px; margin: 28px 0 12px; }
  .title { font-size: 14px; font-weight: 600; margin: 0 0 10px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th { text-align: left; background: ${look.codeBg}; border-bottom: 2px solid ${look.fg}; padding: 10px 12px; font-weight: 600; }
  td { border-bottom: 1px solid #e2e6ec; padding: 8px 12px; vertical-align: top; }
  tr:nth-child(even) td { background: #fafbfc; }
  figure.chart { margin: 18px 0; text-align: center; }
  figure.chart svg { max-width: 100%; height: auto; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  ${body}
</body>
</html>`;
}

const titleTexts = ({ titles = [] }: DataTable) => titles.map((line) => line.filter((text) => text.trim()).join(' ')).filter(Boolean);
const titlesAsHtml = (table: DataTable) => titleTexts(table).map((text) => `<p class="title">${escapeHtml(text)}</p>\n  `).join('');

function generateMarkdownTable(table: DataTable): string {
  const { rows } = table;
  const cell = (value: unknown) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const cols = columnsOf(table);
  if (cols.length === 0) return '';
  const line = (values: unknown[]) => `| ${values.map(cell).join(' | ')} |`;
  return [...titleTexts(table).map((text) => `${text}\n`), line(headingsOf(table)), line(cols.map(() => '---')), ...rows.map((r) => line(cols.map((c) => r[c])))].join('\n') + '\n';
}

function generateMarkdownTables(tables: DataTable[]): string {
  return tables.map((table) => `${table.name ? `## ${table.name}\n\n` : ''}${generateMarkdownTable(table)}`).join('\n');
}

/** A number only when it prints back exactly as written: 00123, 1.10, +86… and 18-digit IDs stay text. */
function toLosslessNumber(text: string): number | null {
  const n = Number(text);
  return Number.isFinite(n) && String(n) === text ? n : null;
}

/** Reads a table without interpreting any cell. */
function parseDelimited(raw: string, sourceFormat: string): DataTable {
  const text = raw.replace(/^[\r\n]+|[\r\n]+$/g, '');
  const { data, errors } = Papa.parse<string[]>(text, {
    skipEmptyLines: true,
    delimiter: sourceFormat === 'tsv' ? '\t' : undefined,
  });
  // A single column may have no detectable delimiter. Broken quotes, however, can swallow entire rows.
  const quote = errors.find((error) => error.type === 'Quotes');
  if (quote) {
    const line = quote.index === undefined ? undefined : raw.slice(0, raw.indexOf(text) + quote.index).split(/\r\n?|\n/).length;
    throw syntaxFailure(sourceFormat.toUpperCase(), raw, line);
  }
  return tableOf(data);
}

/** Spreadsheet programs run a CSV cell as a formula when it starts like one; signed numbers are harmless. */
function startsLikeFormula(value: unknown): value is string {
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) && !/^[+-]?(\d[\d,]*(\.\d*)?|\.\d+)(e[+-]?\d+)?%?$/i.test(value);
}

/** `formulas` counts the cells that start like a formula. */
function toDelimited(
  table: DataTable,
  format: 'csv' | 'tsv',
  options: ConversionOptions
): { text: string; formulas: number } {
  let formulas = 0;
  const cell = (value: unknown) => {
    if (!startsLikeFormula(value)) return value;
    formulas++;
    return options.csvBlockFormulas ? `'${value}` : value;
  };
  const names = columnsOf(table);
  const text = Papa.unparse(
    [...(table.titles ?? []), headingsOf(table), ...table.rows.map((row) => names.map((name) => row[name]))].map((line) => line.map(cell)),
    { delimiter: format === 'tsv' ? '\t' : options.csvDelimiter || ',' }
  );
  return { text, formulas };
}

function formulaNotice(formulas: number, options: ConversionOptions): string[] {
  if (formulas === 0) return [];
  return [
    options.csvBlockFormulas
      ? `已在 ${formulas} 个单元格前加上单引号，防止 Excel 当成公式运行`
      : `有 ${formulas} 个单元格以 =、+、- 或 @ 开头，用 Excel 打开时会当成公式运行；内容来自他人时，建议开启“防止公式运行”`,
  ];
}

function columnNames(rows: TableRow[]): string[] {
  return Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
}

const columnsOf = (table: DataTable): string[] => table.columns ?? columnNames(table.rows);
const headingsOf = (table: DataTable): string[] => columnsOf(table).map((name) => (table.unnamed?.has(name) ? '' : name));

/** Types whole columns, so that one column never mixes numbers with text; empty cells become null. */
function inferColumnTypes(rows: TableRow[]): TableRow[] {
  const converters = new Map<string, (text: string) => unknown>();
  for (const col of columnNames(rows)) {
    const texts = rows.map((r) => r[col]).filter((v): v is string => typeof v === 'string' && v !== '');
    if (texts.length === 0) continue;
    if (texts.every((t) => toLosslessNumber(t) !== null)) converters.set(col, Number);
    else if (texts.every((t) => /^(true|false)$/i.test(t))) converters.set(col, (t) => t.toLowerCase() === 'true');
  }
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([col, v]) => {
        if (v === '') return [col, null];
        const convert = converters.get(col);
        return [col, convert && typeof v === 'string' ? convert(v) : v];
      })
    )
  );
}

/** Excel keeps 15 significant digits, and shows long integers in scientific notation unless told otherwise. */
const MAX_EXCEL_DIGITS = 15;

/**
 * Makes numeric columns of a text table real Excel numbers while still showing exactly what the source said:
 * 19.90 becomes 19.9 with the format 0.00. Columns with codes such as 00123 or long IDs stay text.
 */
function applyExcelNumbers(ws: XLSX.WorkSheet, table: DataTable): void {
  const { rows, titles = [] } = table;
  columnsOf(table).forEach((col, c) => {
    const texts = rows.map((r) => r[col]).filter((v) => v !== '' && v !== undefined && v !== null);
    const isNumeric =
      texts.length > 0 &&
      texts.every(
        (t) =>
          typeof t === 'string' &&
          /^-?(0|[1-9]\d*)(\.\d+)?$/.test(t) &&
          t !== '-0' &&
          t.replace(/\D/g, '').length <= MAX_EXCEL_DIGITS
      );
    if (!isNumeric) return;
    rows.forEach((row, r) => {
      const text = row[col];
      const cell = ws['!data']?.[titles.length + 1 + r]?.[c];
      if (!cell || typeof text !== 'string' || text === '') return;
      const decimals = text.split('.')[1]?.length ?? 0;
      cell.t = 'n';
      cell.v = Number(text);
      if (decimals > 0) cell.z = `0.${'0'.repeat(decimals)}`;
      else if (Math.abs(cell.v) >= 1e11) cell.z = '0';
    });
  });
}

/** Excel opens no sheet with more rows than it knows, so a longer table goes on in the next one. */
function splitForExcel(table: DataTable): DataTable[] {
  const perSheet = EXCEL_LIMITS.rows - 1 - (table.titles?.length ?? 0);
  if (table.rows.length <= perSheet) return [table];
  const columns = columnsOf(table);
  return Array.from({ length: Math.ceil(table.rows.length / perSheet) }, (_, i) => ({
    ...table,
    columns,
    rows: table.rows.slice(i * perSheet, (i + 1) * perSheet),
  }));
}

function toSheet(table: DataTable, onCut: () => void): XLSX.WorkSheet {
  const names = columnsOf(table);
  if (names.length > EXCEL_LIMITS.columns) {
    throw new Error(`这个表格有 ${names.length} 列，Excel 最多只能放 ${EXCEL_LIMITS.columns} 列。可以转成 CSV`);
  }
  const cell = (value: unknown): unknown => {
    if (typeof value === 'bigint') return String(value); // Excel would round it, so it becomes text like all long IDs
    if (typeof value !== 'string' || value.length <= EXCEL_LIMITS.characters) return value;
    onCut();
    return value.slice(0, EXCEL_LIMITS.characters);
  };
  const lines = table.rows.map((row) => names.map((name) => cell(row[name])));
  const titles = (table.titles ?? []).map((line) => line.map((text) => text || null));
  // Dense: with one property per cell, JavaScript gives up at eight million of them
  return XLSX.utils.aoa_to_sheet([...titles, headingsOf(table)].concat(lines as string[][]), { dense: true });
}

/** Applies the lossless number rule to the text nodes of a parsed XML tree; attributes stay text. */
function typeXmlValues(node: unknown, key = ''): unknown {
  if (Array.isArray(node)) return node.map((n) => typeXmlValues(n, key));
  if (node && typeof node === 'object') {
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, typeXmlValues(v, k)]));
  }
  if (typeof node !== 'string' || key.startsWith('@_')) return node;
  if (node === 'true' || node === 'false') return node === 'true';
  return toLosslessNumber(node) ?? node;
}

/** Says where the mistake is; what these parsers say is in English and for programmers. */
function withLine<T>(format: string, raw: string, parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    const { line, mark } = err as { line?: number; mark?: { line?: number } };
    const at = line ?? (mark?.line === undefined ? undefined : mark.line + 1);
    throw at === undefined ? err : syntaxFailure(format, raw, at);
  }
}

/** Everything a file says itself counts less than this or the length of the file. */
const MAX_REPEATED_VALUES = 2_000_000;

/** How many values there are once everything that is repeated by reference is written out. */
function sizeWithRepeats(value: unknown, known = new Map<object, number>()): number {
  if (!value || typeof value !== 'object') return 1;
  const counted = known.get(value);
  if (counted !== undefined) return counted;
  known.set(value, Infinity); // a list that contains itself never ends
  let size = 1;
  for (const child of Object.values(value)) size += sizeWithRepeats(child, known);
  known.set(value, size);
  return size;
}

/** Several YAML documents in one file, as used by Kubernetes; they are written back the same way. */
class YamlDocuments extends Array<unknown> {}

/**
 * @param sheets gets the table of a CSV or TSV file, with what an object cannot tell about it
 * @param inferTypes turn numeric and true/false columns of CSV/TSV into typed values where nothing is lost
 */
async function parseStructuredData(
  inputPath: string,
  sourceFormat: string,
  inferTypes: boolean,
  onRounded: (() => void) | undefined,
  sheets: DataTable[]
): Promise<unknown> {
  const raw = await readTextFile(inputPath);

  switch (sourceFormat) {
    case 'json':
      return parseJson(raw, onRounded);
    case 'yaml': {
      const read = () => yaml.loadAll(raw, undefined, { schema: EXACT_YAML }) as unknown[];
      const documents = withLine('YAML', raw, read).filter((d) => d !== null && d !== undefined);
      if (sizeWithRepeats(documents) > Math.max(MAX_REPEATED_VALUES, raw.length)) {
        throw new Error('这个 YAML 文件用引用（& 和 *）把内容重复了太多次，全部写出来会大得打不开，没有转换');
      }
      return documents.length > 1 ? YamlDocuments.from(documents) : documents[0] ?? null;
    }
    case 'toml':
      return withLine('TOML', raw, () => TOML.parse(raw, { integersAsBigInt: 'asNeeded' }));
    case 'xml':
      return typeXmlValues(parseXml(raw));
    case 'csv':
    case 'tsv': {
      const table = parseDelimited(raw, sourceFormat);
      sheets.push(table);
      return inferTypes ? inferColumnTypes(table.rows) : table.rows;
    }
    case 'ndjson':
      return raw
        .split(/\r?\n/)
        .flatMap((l, i) => (l.trim() ? [parseJson(l.trim(), onRounded, i + 1)] : []));
    case 'ini':
      return parseIni(raw);
    case 'env':
      return parseEnv(raw);
    default:
      return parseJson(raw, onRounded);
  }
}

const TABLE_TARGETS = ['xlsx', 'csv', 'tsv', 'html', 'md', 'pdf'];

export async function convertData(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal,
  documentName = path.basename(inputPath)
): Promise<DataConvertResult> {
  const title = documentName.replace(/\.[^.]+$/, '');
  onProgress?.(20, `正在读取 ${sourceFormat.toUpperCase()}`);
  const pretty = options.pretty ?? true;
  const indent = options.indent ?? 2;
  const warnings: string[] = [];

  let data: unknown;
  let workbook: XLSX.WorkBook | undefined;
  let sheets: DataTable[] = [];
  let excelReport: ExcelPackageReport | undefined;
  if (sourceFormat === 'xlsx') {
    const bytes = await fs.readFile(inputPath);
    await assertExcelPackageIntegrity(bytes);
    const opened = openWorkbook(bytes, targetFormat === 'xlsx');
    workbook = opened.workbook;
    const isVisualTarget = targetFormat === 'pdf' || targetFormat === 'html';
    if (targetFormat === 'xlsx') {
      if (!options.stripMetadata && !options.sortKeys && opened.moved.length === 0 && (await canCopyXlsx(bytes))) {
        await fs.writeFile(outputPath, bytes);
        onProgress?.(100, `Excel 工作簿已原样保存 (${workbook.SheetNames.length} 个工作表)`);
        return {
          outputPath,
          engineUsed: 'XLSX (original)',
          metadata: { format: 'XLSX' },
          warnings,
          commandSummary: `xlsx copy sheets=${workbook.SheetNames.length}`,
        };
      }
      excelReport = await inspectExcelPackage(bytes, workbook, { renderCharts: false, checkIntegrity: false });
      if (opened.moved.length > 0) warnings.push(`有些单元格离得太远，中间的空行和空列已去掉，公式换成了算好的结果：${opened.moved.join('、')}`);
      if (excelReport.totalCharts > 0) {
        warnings.push(`工作簿包含 ${excelReport.totalCharts} 个图表，重新保存为 Excel 时仅保留单元格数据和公式，图表未保留`);
      }
      if (excelReport.embeddedPictures > 0) {
        warnings.push(`工作簿包含 ${excelReport.embeddedPictures} 张嵌入图片，重新保存为 Excel 时仅保留单元格数据和公式，图片未保留`);
      }
    } else {
      excelReport = await inspectExcelPackage(bytes, workbook, { renderCharts: isVisualTarget, checkIntegrity: false });
      const { tables: visible, hidden } = readWorkbookTables(workbook, ['html', 'md', 'pdf'].includes(targetFormat));
      sheets = visible;
      data = sheets.length === 1 ? sheets[0].rows : sheets.length === 0 ? [] : Object.fromEntries(sheets.map((t) => [t.name, t.rows]));
      if (hidden.length > 0) warnings.push(`工作簿里有隐藏的工作表，未导出：${hidden.join('、')}`);
      if (excelReport.uncalculatedFormulas > 0) {
        warnings.push(`有 ${excelReport.uncalculatedFormulas} 个公式没有保存结果，那些格子是空的。用 Excel 打开再保存一次就有了`);
      }
      if (isVisualTarget) {
        if (excelReport.unrenderedCharts > 0) {
          warnings.push(`有 ${excelReport.unrenderedCharts} 个图表无法直接渲染（如旧版 XLS、ODS 或扩展图表类型），未放入结果`);
        }
        if (excelReport.embeddedPictures > 0) {
          warnings.push(`工作簿包含 ${excelReport.embeddedPictures} 张嵌入图片，当前仅保留数据和图表，未导出图片`);
        }
      } else if (excelReport.totalCharts > 0) {
        warnings.push(`工作簿包含 ${excelReport.totalCharts} 个图表，${targetFormat.toUpperCase()} 格式仅保留数据，未导出图表`);
      }
    }
  } else {
    // Table targets show the cells as they were written; only formats with real types get typed values
    const inferTypes = !['csv', 'tsv', 'xlsx', 'html', 'md', 'pdf'].includes(targetFormat);
    let rounded = 0;
    const onRounded = targetFormat === 'json' || targetFormat === 'ndjson' ? undefined : () => rounded++;
    data = await parseStructuredData(inputPath, sourceFormat, inferTypes, onRounded, sheets);
    if (rounded > 0) warnings.push(`有 ${rounded} 个数字无法精确表示，转换时可能丢失精度`);
  }
  const documents = data instanceof YamlDocuments ? data.length : 0;
  if (documents > 0 && targetFormat !== 'yaml') warnings.push(`文件里有 ${documents} 个 YAML 文档，已合并成一个列表`);
  // YAML and TOML have a date type of their own; everywhere else a date is text
  const keepsDates = targetFormat === 'yaml' || targetFormat === 'toml';
  data = mapDeep(data, (v) => (v instanceof Date ? (keepsDates ? new TOML.TomlDate(dateText(v)) : dateText(v)) : v));
  if (options.sortKeys) {
    data = sortObjectDeep(data);
  }

  let tables: DataTable[];
  let leftOut: string[];
  if (sourceFormat === 'xlsx' && sheets.length > 0) {
    tables = sheets.map((sheet) => ({
      ...sheet,
      name: sheets.length > 1 ? sheet.name : '',
      columns: options.sortKeys && sheet.columns ? [...sheet.columns].sort() : sheet.columns,
      rows: options.sortKeys ? (sortObjectDeep(sheet.rows) as TableRow[]) : sheet.rows,
    }));
    leftOut = [];
  } else {
    ({ tables, leftOut } = sourceFormat === 'xml' ? xmlTables(data) : toTables(data));
    const place = (table: DataTable) => (sheets.length > 1 ? sheets.findIndex((sheet) => sheet.name === table.name) : 0);
    if (sheets.length > 0) tables.sort((a, b) => place(a) - place(b));
    for (const table of tables) {
      const { columns, unnamed, titles } = sheets[place(table)] ?? {};
      Object.assign(table, { columns: options.sortKeys ? columns && [...columns].sort() : columns, unnamed, titles });
    }
  }
  const titles = tables.flatMap(titleTexts);
  if (titles.length > 0 && !TABLE_TARGETS.includes(targetFormat)) {
    warnings.push(`表头上面的 ${titles.length} 行说明文字没有放进结果：${titles.slice(0, 3).join('、')}`);
  }
  let recordCount = tables.reduce((sum, t) => sum + t.rows.length, 0);
  if (recordCount === 0 && sheets.some((sheet) => sheet.columns?.length) && !TABLE_TARGETS.includes(targetFormat)) {
    warnings.push('表格里只有一行，它被当作标题，所以结果里没有数据');
  }
  if (leftOut.length > 0 && (targetFormat === 'sql' || TABLE_TARGETS.includes(targetFormat))) {
    warnings.push(`表格只包含列表里的记录，这些内容未导出：${leftOut.join('、')}`);
  }

  onProgress?.(60, `正在写成 ${targetFormat.toUpperCase()}`);

  if (targetFormat === 'xlsx') {
    let wb = workbook; // .xls and .ods keep their sheets, formulas and number formats
    if (!wb) {
      wb = XLSX.utils.book_new();
      const used = new Set<string>();
      let cut = 0;
      for (const whole of tables) {
        const parts = splitForExcel(columnsOf(whole).length > 0 ? whole : { name: '', rows: [{ data: toJson(data) }] });
        for (const table of parts) {
          const ws = toSheet(table, () => cut++);
          if (sourceFormat === 'csv' || sourceFormat === 'tsv') applyExcelNumbers(ws, table);
          XLSX.utils.book_append_sheet(wb, ws, sheetName(table.name || title, used));
        }
        if (parts.length > 1) {
          warnings.push(`表格有 ${whole.rows.length} 行，Excel 一个工作表最多 ${EXCEL_LIMITS.rows} 行，已分到 ${parts.length} 个工作表`);
        }
      }
      if (cut > 0) warnings.push(`有 ${cut} 个单元格超过 Excel 的上限（${EXCEL_LIMITS.characters} 个字符），后面的内容没有放进去`);
    }
    await fs.writeFile(outputPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }));
    const records = workbook ? undefined : recordCount;
    onProgress?.(100, `Excel 工作簿已生成 (${wb.SheetNames.length} 个工作表)`);
    return {
      outputPath,
      engineUsed: 'SheetJS (xlsx)',
      metadata: { records, format: 'XLSX' },
      textPreview: workbook ? undefined : generateMarkdownTables(tables.map((t) => ({ ...t, rows: t.rows.slice(0, 30) }))),
      warnings,
      commandSummary: `xlsx export sheets=${wb.SheetNames.length}`,
    };
  }

  if ((targetFormat === 'csv' || targetFormat === 'tsv') && tables.length > 1) {
    // A CSV file holds one table
    const zip = new JSZip();
    const used = new Set<string>();
    const archiveEntries: ArchiveEntryInfo[] = [];
    let formulaCount = 0;
    for (const table of tables) {
      const { text, formulas } = toDelimited(table, targetFormat, options);
      formulaCount += formulas;
      const content = Buffer.from(withBom(text), 'utf-8');
      const entry = `${uniqueName(table.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_'), used)}.${targetFormat}`;
      zip.file(entry, content, { date: zipDate(), compression: 'DEFLATE' });
      archiveEntries.push({ name: entry, size: content.length, isDir: false });
    }
    await fs.writeFile(outputPath, await zip.generateAsync({ type: 'nodebuffer' }));
    onProgress?.(100, `已导出 ${tables.length} 个表`);
    return {
      outputPath,
      outputFormat: 'zip',
      archiveEntries,
      engineUsed: 'PapaParse + JSZip',
      metadata: { records: recordCount, entries: tables.length, format: 'ZIP' },
      warnings: [
        ...warnings,
        ...formulaNotice(formulaCount, options),
        `共有 ${tables.length} 个表，每个表导出为一个 ${targetFormat.toUpperCase()}，已打包成 ZIP`,
      ],
      commandSummary: `${sourceFormat} -> ${targetFormat} x${tables.length} (zip)`,
    };
  }

  if (targetFormat === 'pdf') {
    await printTables(
      tables,
      title,
      outputPath,
      options,
      tempDir,
      warnings,
      onProgress,
      signal,
      excelReport?.chartsBySheet,
      sheets.map((s) => s.name)
    );
    onProgress?.(100, 'PDF 数据报表生成完成');
    return {
      outputPath,
      engineUsed: 'Mutabo Data -> PDF',
      metadata: { records: recordCount, format: 'PDF' },
      warnings,
      commandSummary: `data-table -> pdf (${recordCount} rows)`,
    };
  }

  let outputText = '';
  let engineUsed = 'Mutabo Data AST';

  switch (targetFormat) {
    case 'json':
      outputText = toJson(data, pretty ? indent : undefined);
      break;
    case 'yaml':
      outputText = (documents > 0 ? (data as unknown[]) : [data])
        .map((doc) => yaml.dump(doc, { indent, noRefs: true, lineWidth: 120, schema: EXACT_YAML }))
        .join('---\n');
      engineUsed = 'js-yaml';
      break;
    case 'toml': {
      let nulls = 0;
      const withoutNulls = (value: unknown): unknown => {
        const keep = (v: unknown) => (v === null || v === undefined ? (nulls++, false) : true);
        if (Array.isArray(value)) return value.filter(keep).map(withoutNulls);
        if (!isRecord(value)) return value;
        return Object.fromEntries(Object.entries(value).filter(([, v]) => keep(v)).map(([k, v]) => [k, withoutNulls(v)]));
      };
      outputText = TOML.stringify(withoutNulls(isRecord(data) ? data : { items: data }));
      if (nulls > 0) warnings.push(`TOML 没有空值，已略去 ${nulls} 处空值`);
      engineUsed = 'smol-toml';
      break;
    }
    case 'xml': {
      if (sourceFormat === 'xml') {
        outputText = reformatXml(await readTextFile(inputPath), pretty ? indent : null);
      } else {
        const xml = buildXml(mapDeep(data, (v) => (typeof v === 'bigint' ? String(v) : v)), pretty ? indent : null);
        outputText = xml.text;
        if (xml.renamedKeys.length > 0) {
          warnings.push(`有 ${xml.renamedKeys.length} 个名称不能直接用作 XML 标签，已调整：${xml.renamedKeys.slice(0, 5).join('、')}`);
        }
      }
      engineUsed = 'fast-xml-parser';
      break;
    }
    case 'csv':
    case 'tsv': {
      const { text, formulas } = toDelimited(tables[0], targetFormat, options);
      outputText = text;
      warnings.push(...formulaNotice(formulas, options));
      engineUsed = 'PapaParse';
      break;
    }
    case 'ndjson': {
      if (leftOut.length && !Array.isArray(data)) {
        // Flattening would discard sibling fields, or collide with fields of the same name in a row.
        outputText = toJson(data) + '\n';
        recordCount = 1;
        warnings.push(`为保留列表外的字段，整个对象已写为一条记录：${leftOut.join('、')}`);
        break;
      }
      const records = Array.isArray(data)
        ? data
        : tables.length > 1
          ? tables.flatMap((t) => t.rows.map((r) => ({ _table: t.name, ...r })))
          : tables[0].rows;
      outputText = records.map((r) => toJson(r)).join('\n') + '\n';
      break;
    }
    case 'ini':
      outputText = stringifyIni(data);
      engineUsed = 'Mutabo INI Engine';
      break;
    case 'env': {
      const env = toEnv(data, sourceFormat === 'env');
      outputText = env.text;
      warnings.push(...env.warnings);
      engineUsed = 'Mutabo ENV Engine';
      break;
    }
    case 'html':
      outputText = generateHtmlTables(
        tables,
        title,
        options.pdfTheme,
        excelReport?.chartsBySheet,
        sheets.map((s) => s.name)
      );
      break;
    case 'md':
      outputText = generateMarkdownTables(tables);
      break;
    case 'sql': {
      const used = new Set<string>();
      const tableName = (name: string) => uniqueName(name.replace(/[^\p{L}\p{N}_]/gu, '_') || 'mutabo_data', used);
      const single = options.sqlTableName || 'mutabo_records';
      outputText = `-- Generated by Mutabo SQL Builder\n${tables.map((t) => generateSql(t, tableName(t.name || single))).join('\n')}`;
      engineUsed = 'Mutabo SQL Builder';
      break;
    }
    case 'ts':
      outputText = generateTypeScript(data, options.tsInterfaceName || 'MutaboRoot');
      engineUsed = 'Mutabo Type Infer';
      break;
    case 'txt':
      outputText = toJson(data, 2);
      break;
    default:
      outputText = toJson(data, indent);
  }

  const needsBom = targetFormat === 'csv' || targetFormat === 'tsv';
  await fs.writeFile(outputPath, needsBom ? withBom(outputText) : outputText, 'utf-8');
  const lineCount = countLines(outputText);
  onProgress?.(100, `转换完成 (${lineCount} 行)`);

  return {
    outputPath,
    engineUsed,
    metadata: { lines: lineCount, chars: outputText.length, records: recordCount, format: targetFormat.toUpperCase() },
    textPreview: startOf(outputText, 12_000),
    warnings,
    commandSummary: `${sourceFormat} -> ${targetFormat}${pretty ? ` indent=${indent}` : ' minified'}`,
  };
}
