import fs from 'node:fs/promises';
import yaml from 'js-yaml';
import * as TOML from 'smol-toml';
import JSZip from 'jszip';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import type { ArchiveEntryInfo, ConversionOptions, FileMetadata } from '../../shared/types.js';
import { zipDate } from './archiveEngine.js';
import { renderHtmlToPdf } from './docEngine.js';
import { openWorkbook, readWorkbookTables, sheetName, uniqueName, type DataTable, type TableRow } from './spreadsheet.js';
import { readTextFile, withBom } from './textDecoding.js';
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
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapDeep(v, leaf)]));
  }
  return leaf(value);
}

function sortObjectDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectDeep);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = sortObjectDeep((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

function parseIni(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let currentSection: Record<string, unknown> = result;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const secMatch = line.match(/^\[(.+)\]$/);
    if (secMatch) {
      const name = secMatch[1].trim();
      result[name] = {};
      currentSection = result[name] as Record<string, unknown>;
      continue;
    }
    const idx = line.indexOf('=');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      currentSection[key] = val;
    }
  }
  return result;
}

function stringifyIni(data: unknown): string {
  const obj = typeof data === 'object' && data && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : { items: data };

  const rootLines: string[] = [];
  const sectionBlocks: string[] = [];

  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const subLines = [`[${k}]`];
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        subLines.push(`${sk} = ${typeof sv === 'object' ? JSON.stringify(sv) : String(sv ?? '')}`);
      }
      sectionBlocks.push(subLines.join('\n'));
    } else {
      rootLines.push(`${k} = ${typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')}`);
    }
  }

  return [...rootLines, ...(rootLines.length && sectionBlocks.length ? [''] : []), ...sectionBlocks].join('\n');
}

function parseEnv(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      result[key] = val;
    }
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
        const part = keepNames && /^[A-Za-z_]\w*$/.test(key) ? key : key.replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').toUpperCase();
        visit(child, name ? `${name}_${part}` : Array.isArray(value) ? `ITEM_${part}` : part);
      }
      return;
    }
    const wanted = /^\d/.test(name) ? `_${name}` : name || 'VALUE';
    const unique = keepNames ? wanted : uniqueName(wanted, used);
    if (unique !== wanted) clashes.push(`${wanted} → ${unique}`);
    entries.set(unique, String(value ?? ''));
  };
  visit(data, '');

  const text = [...entries].map(([k, v]) => `${k}=${/[\s"'#]/.test(v) ? JSON.stringify(v) : v}`).join('\n') + '\n';
  const warnings: string[] = [];
  if (clashes.length > 0) warnings.push(`有 ${clashes.length} 个变量重名，已加编号：${clashes.slice(0, 3).join('、')}`);
  if ([...entries.keys()].some((k) => !/^\w+$/.test(k))) warnings.push('部分变量名含中文等非英文字符，有些程序可能读不了');
  return { text, warnings };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

function toCell(value: unknown): unknown {
  if (value instanceof Date) return dateText(value);
  return value && typeof value === 'object' ? JSON.stringify(value) : value;
}

function listToRows(list: unknown[]): TableRow[] {
  if (!list.some((v) => v && typeof v === 'object')) return list.map((v, i) => ({ index: i + 1, value: toCell(v) }));
  return list.map((v) => {
    if (v === null || v === undefined) return {};
    if (typeof v !== 'object' || v instanceof Date) return { value: toCell(v) };
    return Object.fromEntries(Object.entries(v).map(([k, cell]) => [k, toCell(cell)]));
  });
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

function inferTsType(val: unknown, name: string, interfaces: Map<string, string>): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'string') return 'string';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'boolean') return 'boolean';
  if (Array.isArray(val)) {
    if (val.length === 0) return 'unknown[]';
    const itemName = name.endsWith('s') ? name.slice(0, -1) : `${name}Item`;
    const firstType = inferTsType(val[0], itemName, interfaces);
    return `${firstType}[]`;
  }
  if (typeof val === 'object') {
    const ifaceName = name.replace(/[^a-zA-Z0-9]/g, '').replace(/^./, (c) => c.toUpperCase()) || 'MorphoRecord';
    const props = Object.entries(val as Record<string, unknown>).map(([k, v]) => {
      const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
      const childType = inferTsType(v, k, interfaces);
      return `  ${safeKey}: ${childType};`;
    });
    interfaces.set(ifaceName, `export interface ${ifaceName} {\n${props.join('\n')}\n}`);
    return ifaceName;
  }
  return 'unknown';
}

function generateTypeScript(data: unknown, rootName: string): string {
  const interfaces = new Map<string, string>();
  const rootType = inferTsType(data, rootName, interfaces);
  const blocks = Array.from(interfaces.values());
  if (!interfaces.has(rootName)) {
    blocks.push(`export type ${rootName} = ${rootType};`);
  }
  return `// Auto-generated by Morpho Type Inference Engine\n\n${blocks.join('\n\n')}\n`;
}

function generateSql(rows: TableRow[], tableName: string): string {
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
  if (rows.length === 0) return `-- No rows found for table ${tableName}\n`;
  // The whole column decides: one text among numbers makes it TEXT, or the INSERT would fail
  const columns = columnNames(rows).map((name) => {
    const values = rows.map((r) => r[name]).filter((v) => v !== null && v !== undefined);
    const all = (type: string) => values.length > 0 && values.every((v) => typeof v === type);
    return { name, type: all('number') ? 'NUMERIC' : all('boolean') ? 'BOOLEAN' : 'TEXT' };
  });
  const literal = (value: unknown, type: string): string => {
    if (value === null || value === undefined) return 'NULL';
    if (type === 'NUMERIC') return Number.isFinite(value) ? String(value) : 'NULL';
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

function generateHtmlTables(tables: DataTable[], title: string): string {
  const body = tables
    .map(({ name, rows }) => {
      const cols = columnNames(rows);
      const head = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
      const lines = rows.map((r) => `<tr>${cols.map((c) => `<td>${escapeHtml(String(r[c] ?? ''))}</td>`).join('')}</tr>`);
      return `${name ? `<h2>${escapeHtml(name)}</h2>\n  ` : ''}<table><thead><tr>${head}</tr></thead><tbody>${lines.join('\n')}</tbody></table>`;
    })
    .join('\n  ');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; margin: 36px; color: #14171c; background: #fff; }
  h1 { font-size: 20px; margin: 0 0 16px; letter-spacing: -0.02em; }
  h2 { font-size: 16px; margin: 28px 0 12px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th { text-align: left; background: #f2f4f7; border-bottom: 2px solid #14171c; padding: 10px 12px; font-weight: 600; }
  td { border-bottom: 1px solid #e2e6ec; padding: 8px 12px; vertical-align: top; }
  tr:nth-child(even) td { background: #fafbfc; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  ${body}
</body>
</html>`;
}

function generateMarkdownTable(rows: TableRow[]): string {
  if (rows.length === 0) return '_Empty dataset_\n';
  const cell = (value: unknown) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const cols = columnNames(rows);
  const line = (values: unknown[]) => `| ${values.map(cell).join(' | ')} |`;
  return [line(cols), line(cols.map(() => '---')), ...rows.map((r) => line(cols.map((c) => r[c])))].join('\n') + '\n';
}

function generateMarkdownTables(tables: DataTable[]): string {
  return tables.map(({ name, rows }) => `${name ? `## ${name}\n\n` : ''}${generateMarkdownTable(rows)}`).join('\n');
}

/** A number only when it prints back exactly as written: 00123, 1.10, +86… and 18-digit IDs stay text. */
function toLosslessNumber(text: string): number | null {
  const n = Number(text);
  return Number.isFinite(n) && String(n) === text ? n : null;
}

/** Reads a table without interpreting any cell. */
function parseDelimited(raw: string, sourceFormat: string): TableRow[] {
  return Papa.parse<TableRow>(raw.replace(/^[\r\n]+|[\r\n]+$/g, ''), {
    header: true,
    skipEmptyLines: true,
    delimiter: sourceFormat === 'tsv' ? '\t' : undefined,
  }).data;
}

/** Spreadsheet programs run a CSV cell as a formula when it starts like one; signed numbers are harmless. */
function startsLikeFormula(value: unknown): value is string {
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) && !/^[+-]?(\d[\d,]*(\.\d*)?|\.\d+)(e[+-]?\d+)?%?$/i.test(value);
}

/** `formulas` counts the cells that start like a formula. */
function toDelimited(
  rows: TableRow[],
  format: 'csv' | 'tsv',
  options: ConversionOptions
): { text: string; formulas: number } {
  let formulas = 0;
  const cell = (value: unknown) => {
    if (!startsLikeFormula(value)) return value;
    formulas++;
    return options.csvBlockFormulas ? `'${value}` : value;
  };
  // Without explicit columns only those of the first row would be written
  const names = columnNames(rows);
  const text = Papa.unparse(
    { fields: names.map((name) => String(cell(name))), data: rows.map((row) => names.map((name) => cell(row[name]))) },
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
function applyExcelNumbers(ws: XLSX.WorkSheet, rows: TableRow[]): void {
  columnNames(rows).forEach((col, c) => {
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
      const cell = ws[XLSX.utils.encode_cell({ r: r + 1, c })] as XLSX.CellObject | undefined;
      if (!cell || typeof text !== 'string' || text === '') return;
      const decimals = text.split('.')[1]?.length ?? 0;
      cell.t = 'n';
      cell.v = Number(text);
      if (decimals > 0) cell.z = `0.${'0'.repeat(decimals)}`;
      else if (Math.abs(cell.v) >= 1e11) cell.z = '0';
    });
  });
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

/** @param inferTypes turn numeric and true/false columns of CSV/TSV into typed values where nothing is lost */
async function parseStructuredData(inputPath: string, sourceFormat: string, inferTypes: boolean): Promise<unknown> {
  const raw = await readTextFile(inputPath);

  switch (sourceFormat) {
    case 'json':
      return JSON.parse(raw);
    case 'yaml':
      return yaml.load(raw);
    case 'toml':
      return TOML.parse(raw);
    case 'xml':
      return typeXmlValues(parseXml(raw));
    case 'csv':
    case 'tsv': {
      const table = parseDelimited(raw, sourceFormat);
      return inferTypes ? inferColumnTypes(table) : table;
    }
    case 'ndjson':
      return raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    case 'ini':
      return parseIni(raw);
    case 'env':
      return parseEnv(raw);
    default:
      return JSON.parse(raw);
  }
}

export async function convertData(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void
): Promise<DataConvertResult> {
  onProgress?.(20, `解析 ${sourceFormat.toUpperCase()} 结构化语法树`);
  const pretty = options.pretty ?? true;
  const indent = options.indent ?? 2;
  const warnings: string[] = [];

  let data: unknown;
  let workbook: XLSX.WorkBook | undefined;
  if (sourceFormat === 'xlsx') {
    workbook = openWorkbook(await fs.readFile(inputPath));
    if (targetFormat !== 'xlsx') {
      const { tables: sheets, hidden } = readWorkbookTables(workbook);
      data = sheets.length === 1 ? sheets[0].rows : sheets.length === 0 ? [] : Object.fromEntries(sheets.map((t) => [t.name, t.rows]));
      if (hidden.length > 0) warnings.push(`工作簿里有隐藏的工作表，未导出：${hidden.join('、')}`);
    }
  } else {
    // Table targets show the cells as they were written; only formats with real types get typed values
    const inferTypes = !['csv', 'tsv', 'xlsx', 'html', 'md', 'pdf'].includes(targetFormat);
    data = await parseStructuredData(inputPath, sourceFormat, inferTypes);
  }
  // YAML and TOML have a date type of their own; everywhere else a date is text
  const keepsDates = targetFormat === 'yaml' || targetFormat === 'toml';
  data = mapDeep(data, (v) => (v instanceof Date ? (keepsDates ? new TOML.TomlDate(dateText(v)) : dateText(v)) : v));
  if (options.sortKeys) {
    data = sortObjectDeep(data);
  }

  const { tables, leftOut } = toTables(data);
  const recordCount = tables.reduce((sum, t) => sum + t.rows.length, 0);
  if (leftOut.length > 0 && ['xlsx', 'csv', 'tsv', 'html', 'md', 'pdf', 'sql'].includes(targetFormat)) {
    warnings.push(`表格只包含列表里的记录，这些内容未导出：${leftOut.join('、')}`);
  }

  onProgress?.(60, `序列化目标格式 ${targetFormat.toUpperCase()}`);

  if (targetFormat === 'xlsx') {
    let wb = workbook; // .xls and .ods keep their sheets, formulas and number formats
    if (!wb) {
      wb = XLSX.utils.book_new();
      const used = new Set<string>();
      for (const { name, rows } of tables) {
        const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ data: JSON.stringify(data) }]);
        if (sourceFormat === 'csv' || sourceFormat === 'tsv') applyExcelNumbers(ws, rows);
        XLSX.utils.book_append_sheet(wb, ws, sheetName(name || 'MorphoData', used));
      }
    }
    await fs.writeFile(outputPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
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
    for (const { name, rows } of tables) {
      const { text, formulas } = toDelimited(rows, targetFormat, options);
      formulaCount += formulas;
      const content = Buffer.from(withBom(text), 'utf-8');
      const entry = `${uniqueName(name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_'), used)}.${targetFormat}`;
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
    const html = generateHtmlTables(tables, `Data Export (${sourceFormat.toUpperCase()})`);
    await renderHtmlToPdf(html, outputPath, options, tempDir);
    onProgress?.(100, 'PDF 数据报表生成完成');
    return {
      outputPath,
      engineUsed: 'Morpho Data -> PDF',
      metadata: { records: recordCount, format: 'PDF' },
      warnings,
      commandSummary: `data-table -> pdf (${recordCount} rows)`,
    };
  }

  let outputText = '';
  let engineUsed = 'Morpho Data AST';

  switch (targetFormat) {
    case 'json':
      outputText = pretty ? JSON.stringify(data, null, indent) : JSON.stringify(data);
      break;
    case 'yaml':
      outputText = yaml.dump(data, { indent, noRefs: true, lineWidth: 120 });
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
        const xml = buildXml(data, pretty ? indent : null);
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
      const { text, formulas } = toDelimited(tables[0].rows, targetFormat, options);
      outputText = text;
      warnings.push(...formulaNotice(formulas, options));
      engineUsed = 'PapaParse';
      break;
    }
    case 'ndjson': {
      const records = Array.isArray(data)
        ? data
        : tables.length > 1
          ? tables.flatMap((t) => t.rows.map((r) => ({ _table: t.name, ...r })))
          : tables[0].rows;
      outputText = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
      break;
    }
    case 'ini':
      outputText = stringifyIni(data);
      engineUsed = 'Morpho INI Engine';
      break;
    case 'env': {
      const env = toEnv(data, sourceFormat === 'env');
      outputText = env.text;
      warnings.push(...env.warnings);
      engineUsed = 'Morpho ENV Engine';
      break;
    }
    case 'html':
      outputText = generateHtmlTables(tables, `Morpho Table (${sourceFormat.toUpperCase()})`);
      break;
    case 'md':
      outputText = generateMarkdownTables(tables);
      break;
    case 'sql': {
      const used = new Set<string>();
      const tableName = (name: string) => uniqueName(name.replace(/[^\p{L}\p{N}_]/gu, '_') || 'morpho_data', used);
      const single = options.sqlTableName || 'morpho_records';
      outputText = `-- Generated by Morpho SQL Builder\n${tables.map((t) => generateSql(t.rows, tableName(t.name || single))).join('\n')}`;
      engineUsed = 'Morpho SQL Builder';
      break;
    }
    case 'ts':
      outputText = generateTypeScript(data, options.tsInterfaceName || 'MorphoRoot');
      engineUsed = 'Morpho Type Infer';
      break;
    case 'txt':
      outputText = JSON.stringify(data, null, 2);
      break;
    default:
      outputText = JSON.stringify(data, null, indent);
  }

  const needsBom = targetFormat === 'csv' || targetFormat === 'tsv';
  await fs.writeFile(outputPath, needsBom ? withBom(outputText) : outputText, 'utf-8');
  const lineCount = outputText.split(/\r?\n/).length;
  onProgress?.(100, `转换完成 (${lineCount} 行)`);

  return {
    outputPath,
    engineUsed,
    metadata: { lines: lineCount, chars: outputText.length, records: recordCount, format: targetFormat.toUpperCase() },
    textPreview: outputText.slice(0, 12000),
    warnings,
    commandSummary: `${sourceFormat} -> ${targetFormat}${pretty ? ` indent=${indent}` : ' minified'}`,
  };
}
