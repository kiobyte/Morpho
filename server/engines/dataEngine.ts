import fs from 'node:fs/promises';
import yaml from 'js-yaml';
import * as TOML from 'smol-toml';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';
import { renderHtmlToPdf } from './docEngine.js';
import { readTextFile, withBom } from './textDecoding.js';

export interface DataConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
}

function sortObjectDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectDeep);
  if (value && typeof value === 'object') {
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

function flattenForEnv(data: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (Array.isArray(data)) {
    data.forEach((item, idx) => flattenForEnv(item, prefix ? `${prefix}_${idx}` : `ITEM_${idx}`, out));
  } else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      const cleanKey = k.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase();
      const fullKey = prefix ? `${prefix}_${cleanKey}` : cleanKey;
      flattenForEnv(v, fullKey, out);
    }
  } else if (prefix) {
    out[prefix] = String(data ?? '');
  }
  return out;
}

function normalizeToRows(data: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(data)) {
    if (data.length === 0) return [];
    if (typeof data[0] === 'object' && data[0] !== null) {
      return data.map((row) => {
        const flat: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
          flat[k] = v && typeof v === 'object' ? JSON.stringify(v) : v;
        }
        return flat;
      });
    }
    return data.map((v, idx) => ({ index: idx + 1, value: v }));
  }
  if (data && typeof data === 'object') {
    // If object has a single array property (e.g., { items: [...] }), unwrap it for table outputs!
    const entries = Object.entries(data as Record<string, unknown>);
    const arrayEntry = entries.find(([, v]) => Array.isArray(v) && v.length > 0 && typeof v[0] === 'object');
    if (arrayEntry && entries.length <= 4) {
      return normalizeToRows(arrayEntry[1]);
    }
    return entries.map(([key, value]) => ({
      key,
      value: value && typeof value === 'object' ? JSON.stringify(value) : value,
    }));
  }
  return [{ value: data }];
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

function generateSql(rows: Array<Record<string, unknown>>, tableName: string): string {
  const safeTable = tableName.replace(/[^a-zA-Z0-9_]/g, '_') || 'morpho_data';
  if (rows.length === 0) return `-- No rows found for table ${safeTable}\n`;
  const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const colDefs = cols.map((c) => {
    const sample = rows.find((r) => r[c] !== null && r[c] !== undefined)?.[c];
    const sqlType = typeof sample === 'number' ? 'NUMERIC' : typeof sample === 'boolean' ? 'BOOLEAN' : 'TEXT';
    return `  "${c}" ${sqlType}`;
  });
  const createStmt = `CREATE TABLE IF NOT EXISTS "${safeTable}" (\n${colDefs.join(',\n')}\n);`;
  const inserts = rows.map((row) => {
    const vals = cols.map((c) => {
      const v = row[c];
      if (v === null || v === undefined) return 'NULL';
      if (typeof v === 'number') return String(v);
      if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
      return `'${String(v).replace(/'/g, "''")}'`;
    });
    return `INSERT INTO "${safeTable}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${vals.join(', ')});`;
  });
  return `-- Generated by Morpho SQL Builder\n${createStmt}\n\n${inserts.join('\n')}\n`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function generateHtmlTable(rows: Array<Record<string, unknown>>, title: string): string {
  const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const head = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
  const body = rows
    .map(
      (r) =>
        `<tr>${cols.map((c) => `<td>${escapeHtml(String(r[c] ?? ''))}</td>`).join('')}</tr>`
    )
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; margin: 36px; color: #14171c; background: #fff; }
  h1 { font-size: 20px; margin: 0 0 16px; letter-spacing: -0.02em; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th { text-align: left; background: #f2f4f7; border-bottom: 2px solid #14171c; padding: 10px 12px; font-weight: 600; }
  td { border-bottom: 1px solid #e2e6ec; padding: 8px 12px; vertical-align: top; }
  tr:nth-child(even) td { background: #fafbfc; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
</body>
</html>`;
}

function generateMarkdownTable(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return '_Empty dataset_\n';
  const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const header = `| ${cols.join(' | ')} |`;
  const sep = `| ${cols.map(() => '---').join(' | ')} |`;
  const body = rows.map(
    (r) => `| ${cols.map((c) => String(r[c] ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`
  );
  return [header, sep, ...body].join('\n') + '\n';
}

type TableRow = Record<string, unknown>;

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
export async function parseStructuredData(inputPath: string, sourceFormat: string, inferTypes = true): Promise<unknown> {
  if (sourceFormat === 'xlsx') {
    const buf = await fs.readFile(inputPath);
    const wb = XLSX.read(buf, { type: 'buffer' });
    const firstSheet = wb.SheetNames[0];
    if (!firstSheet) return [];
    const sheet = wb.Sheets[firstSheet];
    return XLSX.utils.sheet_to_json(sheet, { defval: '' });
  }

  const raw = await readTextFile(inputPath);

  switch (sourceFormat) {
    case 'json':
      return JSON.parse(raw);
    case 'yaml':
      return yaml.load(raw);
    case 'toml':
      return TOML.parse(raw);
    case 'xml': {
      const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false });
      return typeXmlValues(parser.parse(raw));
    }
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
  // Table targets show the cells as they were written; only formats with real types get typed values
  const inferTypes = !['csv', 'tsv', 'xlsx', 'html', 'md', 'pdf'].includes(targetFormat);
  let data = await parseStructuredData(inputPath, sourceFormat, inferTypes);

  if (options.sortKeys) {
    data = sortObjectDeep(data);
  }

  const pretty = options.pretty ?? true;
  const indent = options.indent ?? 2;
  const rows = normalizeToRows(data);

  onProgress?.(60, `序列化目标格式 ${targetFormat.toUpperCase()}`);

  if (targetFormat === 'xlsx') {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ data: JSON.stringify(data) }]);
    if (sourceFormat === 'csv' || sourceFormat === 'tsv') applyExcelNumbers(ws, rows);
    XLSX.utils.book_append_sheet(wb, ws, 'MorphoData');
    const outBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    await fs.writeFile(outputPath, outBuf);
    onProgress?.(100, `Excel 工作簿已生成 (${rows.length} 行)`);
    return {
      outputPath,
      engineUsed: 'SheetJS (xlsx)',
      metadata: { records: rows.length, format: 'XLSX' },
      textPreview: generateMarkdownTable(rows.slice(0, 30)),
      commandSummary: `xlsx export rows=${rows.length}`,
    };
  }

  if (targetFormat === 'pdf') {
    const html = generateHtmlTable(rows, `Data Export (${sourceFormat.toUpperCase()})`);
    await renderHtmlToPdf(html, outputPath, options, tempDir);
    onProgress?.(100, 'PDF 数据报表生成完成');
    return {
      outputPath,
      engineUsed: 'Morpho Data -> PDF',
      metadata: { records: rows.length, format: 'PDF' },
      commandSummary: `data-table -> pdf (${rows.length} rows)`,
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
      const tomlRoot =
        data && typeof data === 'object' && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : { items: data };
      outputText = TOML.stringify(tomlRoot);
      engineUsed = 'smol-toml';
      break;
    }
    case 'xml': {
      const builder = new XMLBuilder({
        ignoreAttributes: false,
        format: pretty,
        indentBy: ' '.repeat(indent),
      });
      const root =
        data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data as object).length === 1
          ? data
          : { root: Array.isArray(data) ? { item: data } : data };
      outputText = `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build(root)}`;
      engineUsed = 'fast-xml-parser';
      break;
    }
    case 'csv':
      outputText = Papa.unparse(rows, { delimiter: options.csvDelimiter || ',' });
      engineUsed = 'PapaParse';
      break;
    case 'tsv':
      outputText = Papa.unparse(rows, { delimiter: '\t' });
      engineUsed = 'PapaParse';
      break;
    case 'ndjson':
      outputText = (Array.isArray(data) ? data : rows).map((r) => JSON.stringify(r)).join('\n') + '\n';
      break;
    case 'ini':
      outputText = stringifyIni(data);
      engineUsed = 'Morpho INI Engine';
      break;
    case 'env': {
      const flat = flattenForEnv(data);
      outputText = Object.entries(flat)
        .map(([k, v]) => `${k}=${/[\s"'#]/.test(v) ? JSON.stringify(v) : v}`)
        .join('\n') + '\n';
      engineUsed = 'Morpho ENV Engine';
      break;
    }
    case 'html':
      outputText = generateHtmlTable(rows, `Morpho Table (${sourceFormat.toUpperCase()})`);
      break;
    case 'md':
      outputText = generateMarkdownTable(rows);
      break;
    case 'sql':
      outputText = generateSql(rows, options.sqlTableName || 'morpho_records');
      engineUsed = 'Morpho SQL Builder';
      break;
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
    metadata: { lines: lineCount, chars: outputText.length, records: rows.length, format: targetFormat.toUpperCase() },
    textPreview: outputText.slice(0, 12000),
    commandSummary: `${sourceFormat} -> ${targetFormat}${pretty ? ` indent=${indent}` : ' minified'}`,
  };
}
