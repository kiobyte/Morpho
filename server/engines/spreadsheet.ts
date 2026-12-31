import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import * as codepages from 'xlsx/dist/cpexcel.full.mjs';
import { DAMAGED_FILE } from './plainFailure.js';
import { assertSoundZip } from './zipCheck.js';

XLSX.set_cptable(codepages); // Excel 95 files store text in the code page of their language, such as GBK

export type TableRow = Record<string, unknown>;

export interface DataTable {
  name: string;
  rows: TableRow[];
  /** In the order of the file. An object puts keys such as "2024" first, whatever the order they came in. */
  columns?: string[];
  /** Columns without a heading; their names are ours. */
  unnamed?: Set<string>;
  /** The lines above the heading: "Sales 2024", "in thousands". */
  titles?: string[][];
}

/** What fits into a sheet and into one of its cells. */
export const EXCEL_LIMITS = { rows: 1_048_576, columns: 16_384, characters: 32_767 };

const TITLE_LINES = 10;
const isBlank = (value: unknown) => value === undefined || value === null || String(value).trim() === '';
/** What a title, a date or a note above a table says, and hardly ever the name of a column. */
const TITLE_HINT = /报表|报告|汇总|明细|统计|清单|一览表|标题|[:：]|\b(?:annual|quarterly|monthly|weekly|report|summary|overview|in thousands)\b|(?:^|\D)(?:19|20)\d{2}(?:\D|$)/i;
/** Names that columns usually have. Two of them in a line make it the heading. */
const COLUMN_NAME = /^(?:序号|编号|代码|姓名|名字|名称|品名|产品|商品|物品|项目|类别|类型|型号|规格|单位|日期|时间|星期|部门|班级|学号|工号|职位|科目|成绩|性别|年龄|电话|手机|地址|邮箱|城市|数量|单价|价格|金额|状态|备注|id|no\.?|name|date|time|item|product|category|type|unit|department|title|gender|age|phone|address|e-?mail|city|country|qty|quantity|price|amount|status|notes?)$/i;

/**
 * Where the heading is: titles above it fill one cell each. So does a heading that names only one of its columns, and taking
 * the first record for the heading would lose it. Two columns therefore need more to go by than three.
 */
function headingLine(lines: string[][]): number {
  const first = lines.slice(0, TITLE_LINES).findIndex((line) => line.filter((text) => !isBlank(text)).length > 1);
  if (first < 1 || first === lines.length - 1) return 0;
  const candidate = lines[first].filter((text) => !isBlank(text)).map((text) => text.trim());
  const wide = candidate.length > 2;
  if (candidate.filter((text) => COLUMN_NAME.test(text)).length > 1 || (wide && COLUMN_NAME.test(candidate[0]))) return first;
  const numbers = candidate.filter((text) => Number.isFinite(Number(text)));
  if (numbers.length === candidate.length || numbers.some((text) => !/^(19|20)\d\d$/.test(text))) return 0;
  const above = lines.slice(0, first).flat().filter((text) => !isBlank(text));
  return wide || above.every((text) => TITLE_HINT.test(text)) ? first : 0;
}

function nameColumns(heading: string[]): { columns: string[]; unnamed: Set<string> } {
  const used = new Set(heading);
  const seen = new Set<string>();
  const unnamed = new Set<string>();
  const columns = heading.map((text, i) => {
    const wanted = isBlank(text) ? `column_${i + 1}` : text;
    let name = wanted;
    if (seen.has(text) || (wanted !== text && used.has(wanted))) for (let n = 1; used.has(name); n++) name = `${wanted}_${n}`;
    seen.add(text);
    used.add(name);
    if (wanted !== text) unnamed.add(name);
    return name;
  });
  return { columns, unnamed };
}

/** Leaves out the columns that have neither a heading nor anything below it. */
function withoutEmptyColumns(table: DataTable & Required<Pick<DataTable, 'columns' | 'unnamed'>>): DataTable {
  const empty = [...table.unnamed].filter((name) => table.rows.every((row) => isBlank(row[name])));
  if (empty.length === 0) return table;
  for (const row of table.rows) for (const name of empty) delete row[name];
  return { ...table, columns: table.columns.filter((name) => !empty.includes(name)), unnamed: new Set([...table.unnamed].filter((name) => !empty.includes(name))) };
}

/** A table out of the lines of a CSV file. */
export function tableOf(lines: string[][]): DataTable {
  const at = headingLine(lines);
  const width = lines.reduce((most, line) => Math.max(most, line.length), 0);
  const { columns, unnamed } = nameColumns(Array.from({ length: width }, (_, i) => lines[at]?.[i] ?? ''));
  const rows = lines.slice(at + 1).map((line) => {
    if (columns.includes('__proto__')) return Object.fromEntries(line.map((text, i) => [columns[i], text]));
    const row: TableRow = {}; // twice as fast, which counts with 100,000 of them
    for (let i = 0; i < line.length; i++) row[columns[i]] = line[i];
    return row;
  });
  return withoutEmptyColumns({ name: '', rows, columns, unnamed, titles: lines.slice(0, at) });
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Excel stores dates as day numbers; only the number format tells them apart from ordinary numbers. */
function dateCellText(serial: number, format: string, date1904: boolean): string | null {
  const elapsed = format.match(/\[(h+|m+|s+)\]/i);
  if (elapsed) {
    const seconds = Math.round(Math.abs(serial) * 86_400);
    const text = `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
    return serial < 0 ? `-${text}` : text;
  }
  const d = XLSX.SSF.parse_date_code(serial, { date1904 }) as
    | { y: number; m: number; d: number; H: number; M: number; S: number }
    | null;
  if (!d) return null;
  const time = `${pad(d.H)}:${pad(d.M)}:${pad(Math.floor(d.S))}`;
  if (serial >= 0 && serial < 1 && !/[yd]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]/g, ''))) return time;
  const date = `${String(d.y).padStart(4, '0')}-${pad(d.m)}-${pad(d.d)}`;
  return d.H || d.M || Math.floor(d.S) ? `${date} ${time}` : date;
}

function writeDatesAsText(sheet: XLSX.WorkSheet, date1904: boolean): void {
  for (const [address, cell] of Object.entries(sheet) as Array<[string, XLSX.CellObject]>) {
    if (address.startsWith('!')) continue;
    const format = typeof cell.z === 'string' ? cell.z : '';
    if (!format || !XLSX.SSF.is_date(format)) continue;
    delete cell.z; // SheetJS would turn the cell into a Date by its format alone, even if it holds plain text
    if (cell.t !== 'n' || typeof cell.v !== 'number') continue;
    const text = dateCellText(cell.v, format, date1904);
    if (text) Object.assign(cell, { t: 's', v: text, w: text });
  }
}

/** How large a sheet with little in it may be: when it is read as a table, and when it is written again as it is, which takes half a minute then. */
const SPARSE_LIMIT = { table: 1_000_000, workbook: 50_000_000 };

/**
 * The size that a sheet says it has decides how long everything takes that goes through it. Where it is far more than its
 * cells, it is taken from them; and a cell outside of what Excel has room for can only come from a damaged file. A few cells
 * that lie by themselves at the far end would still make it billions, so then the empty space before them closes. Returns
 * whether it did.
 */
function measureSheet(sheet: XLSX.WorkSheet, limit: number): boolean {
  if (!sheet['!ref']) return false;
  const { s, e } = XLSX.utils.decode_range(sheet['!ref']);
  const addresses = Object.keys(sheet).filter((key) => !key.startsWith('!'));
  if ((e.r - s.r + 1) * (e.c - s.c + 1) <= 10_000 + addresses.length * 20) return false;
  const used = { s: { r: Infinity, c: Infinity }, e: { r: 0, c: 0 } };
  for (const address of addresses) {
    const { r, c } = XLSX.utils.decode_cell(address);
    used.s = { r: Math.min(used.s.r, r), c: Math.min(used.s.c, c) };
    used.e = { r: Math.max(used.e.r, r), c: Math.max(used.e.c, c) };
  }
  if (used.e.r >= EXCEL_LIMITS.rows || used.e.c >= EXCEL_LIMITS.columns) throw new Error(DAMAGED_FILE);
  if (addresses.length === 0) {
    delete sheet['!ref'];
    return false;
  }
  const area = (used.e.r - used.s.r + 1) * (used.e.c - used.s.c + 1);
  const sparse = area > limit && area > addresses.length * 100;
  sheet['!ref'] = sparse ? closeGaps(sheet, addresses) : XLSX.utils.encode_range(used);
  return sparse;
}

/** Leaves one empty row or column where there were several. Returns what is taken up afterwards. */
function closeGaps(sheet: XLSX.WorkSheet, addresses: string[]): string {
  const cells = addresses.map((address) => [XLSX.utils.decode_cell(address), sheet[address] as XLSX.CellObject] as const);
  const squeeze = (used: number[]) => {
    const places = new Map<number, number>();
    let [last, place] = [-1, -1];
    for (const n of [...new Set(used)].sort((a, b) => a - b)) {
      place += places.size === 0 ? 1 : Math.min(2, n - last);
      places.set(n, place);
      last = n;
    }
    return { places, end: place };
  };
  const rows = squeeze(cells.map(([{ r }]) => r));
  const columns = squeeze(cells.map(([{ c }]) => c));
  for (const address of addresses) delete sheet[address];
  for (const [{ r, c }, cell] of cells) sheet[XLSX.utils.encode_cell({ r: rows.places.get(r)!, c: columns.places.get(c)! })] = cell;
  // These are about places that are somewhere else now
  for (const key of ['!merges', '!cols', '!rows', '!autofilter']) delete sheet[key];
  return XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.end, c: columns.end } });
}

/** What formulas and names point at has moved. The results stay. */
function dropFormulas(workbook: XLSX.WorkBook): void {
  for (const sheet of Object.values(workbook.Sheets)) {
    for (const [address, cell] of Object.entries(sheet) as Array<[string, XLSX.CellObject]>) {
      if (address.startsWith('!')) continue;
      delete cell.f;
      delete cell.F;
    }
  }
  if (workbook.Workbook) delete workbook.Workbook.Names;
}

/** `whole`: it is going to be written again with all that is in it. `moved` are the sheets where that would never have come to an end. */
export function openWorkbook(data: Buffer, whole = false): { workbook: XLSX.WorkBook; moved: string[] } {
  assertSoundZip(data);
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(data, { type: 'buffer', cellNF: true });
  } catch (err) {
    // It stumbles over what it did not find
    throw err instanceof TypeError ? new Error(DAMAGED_FILE, { cause: err }) : err;
  }
  const limit = whole ? SPARSE_LIMIT.workbook : SPARSE_LIMIT.table;
  const moved = workbook.SheetNames.filter((name) => workbook.Sheets[name] && measureSheet(workbook.Sheets[name], limit));
  if (moved.length > 0) dropFormulas(workbook);
  return { workbook, moved };
}

/** Programs other than Excel can leave out what a formula comes to. SheetJS drops such cells without a word. */
export async function inspectWorkbook(data: Buffer, forCopy: boolean) {
  const result = { canCopy: false, isXlsx: false, uncalculated: 0, omitted: [] as string[] };
  if (data.readUInt16LE(0) !== 0x4b50) return result;
  const zip = await JSZip.loadAsync(data);
  const types = await zip.file('[Content_Types].xml')?.async('string');
  if (!types || !zip.file('xl/workbook.xml')) return result;
  result.isXlsx = true;
  if (forCopy) {
    result.canCopy = !!(types.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml')
      && zip.file('_rels/.rels') && zip.file('xl/_rels/workbook.xml.rels')
      && zip.file(/^xl\/worksheets\/[^/]+\.xml$/).length
      && !zip.file(/(?:vbaProject|macrosheets|activeX|embeddings|_xmlsignatures)/i).length);
    return result;
  }
  if (zip.file(/^xl\/charts\//).length) result.omitted.push('图表');
  if (zip.file(/^xl\/media\//).length) result.omitted.push('图片');
  for (const sheet of zip.file(/^xl\/worksheets\/[^/]+\.xml$/)) {
    const xml = await sheet.async('string');
    if (/<(?:\w+:)?conditionalFormatting\b/.test(xml) && !result.omitted.includes('条件格式')) result.omitted.push('条件格式');
    if (!/<f[\s>/]/.test(xml)) continue;
    for (const [, attributes, content] of xml.matchAll(/<c\b([^>]*[^/>])>([\s\S]*?)<\/c>/g)) {
      if (/<f[\s>/]/.test(content) && !/<v[^>]*>[^<]/.test(content) && !/\st="str"/.test(attributes)) result.uncalculated++;
    }
  }
  return result;
}

/**
 * Every visible sheet that has rows. Hidden sheets are reported, not exported behind the user's back. `asShown` is for
 * results that people read: numbers look as they do in Excel.
 */
export function readWorkbookTables(wb: XLSX.WorkBook, asShown = false): { tables: DataTable[]; hidden: string[] } {
  const date1904 = Boolean(wb.Workbook?.WBProps?.date1904);
  const tables: DataTable[] = [];
  const hidden: string[] = [];
  wb.SheetNames.forEach((name, i) => {
    const sheet = wb.Sheets[name];
    if (!sheet?.['!ref']) return;
    if (wb.Workbook?.Sheets?.[i]?.Hidden) {
      hidden.push(name);
      return;
    }
    writeDatesAsText(sheet, date1904);
    for (const [address, cell] of Object.entries(sheet) as Array<[string, XLSX.CellObject]>) {
      if (address.startsWith('!')) continue;
      // 0.5 that Excel shows as 50%. In the General format Excel shortens long numbers, which then would be lost
      if (asShown && cell.t === 'n' && typeof cell.z === 'string' && !/^(General|@)?$/i.test(cell.z)) {
        const text = XLSX.utils.format_cell(cell).trim();
        if (text) Object.assign(cell, { t: 's', v: text, w: text });
      }
    }
    const { s, e } = XLSX.utils.decode_range(sheet['!ref']);
    const lines: string[][] = [];
    for (let r = s.r; r <= Math.min(e.r, s.r + TITLE_LINES - 1); r++) {
      const line: string[] = [];
      for (let c = s.c; c <= e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
        line.push(cell ? XLSX.utils.format_cell(cell) : '');
      }
      lines.push(line);
    }
    const at = headingLine(lines);
    const { columns, unnamed } = nameColumns(lines[at]);
    const rows = XLSX.utils.sheet_to_json<TableRow>(sheet, { defval: '', header: columns, range: { s: { r: s.r + at + 1, c: s.c }, e } });
    if (rows.length > 0) tables.push(withoutEmptyColumns({ name, rows, columns, unnamed, titles: lines.slice(0, at) }));
  });
  return { tables, hidden };
}

export function uniqueName(wanted: string, used: Set<string>, maxLength = Number.MAX_SAFE_INTEGER): string {
  let name = wanted.slice(0, maxLength);
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${wanted.slice(0, maxLength - String(n).length - 1)}_${n}`;
  used.add(name.toLowerCase());
  return name;
}

/** Excel allows 31 characters, none of []:*?/\, no apostrophe at either end, and keeps the name "History" to itself. */
export function sheetName(name: string, used: Set<string>): string {
  const allowed = name.replace(/[[\]:*?/\\]/g, '_').slice(0, 31).replace(/^'+|'+$/g, '');
  return uniqueName(allowed.replace(/^history$/i, '$&_') || 'Sheet', used, 31);
}
