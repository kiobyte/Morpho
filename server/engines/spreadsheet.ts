import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import * as codepages from 'xlsx/dist/cpexcel.full.mjs';

XLSX.set_cptable(codepages); // Excel 95 files store text in the code page of their language, such as GBK

export type TableRow = Record<string, unknown>;

export interface DataTable {
  name: string;
  rows: TableRow[];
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

export function openWorkbook(data: Buffer): XLSX.WorkBook {
  return XLSX.read(data, { type: 'buffer', cellNF: true });
}

/** Programs other than Excel can leave out what a formula comes to. SheetJS drops such cells without a word. */
export async function countUncalculated(data: Buffer): Promise<number> {
  if (data.readUInt16LE(0) !== 0x4b50) return 0; // .xls always has the results
  let count = 0;
  const zip = await JSZip.loadAsync(data);
  for (const sheet of zip.file(/^xl\/worksheets\/[^/]+\.xml$/)) {
    const xml = await sheet.async('string');
    if (!/<f[\s>/]/.test(xml)) continue;
    for (const [, attributes, content] of xml.matchAll(/<c\b([^>]*[^/>])>([\s\S]*?)<\/c>/g)) {
      if (/<f[\s>/]/.test(content) && !/<v[^>]*>[^<]/.test(content) && !/\st="str"/.test(attributes)) count++;
    }
  }
  return count;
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
    const rows = XLSX.utils.sheet_to_json<TableRow>(sheet, { defval: '' });
    if (rows.length > 0) tables.push({ name, rows });
  });
  return { tables, hidden };
}

export function uniqueName(wanted: string, used: Set<string>, maxLength = Number.MAX_SAFE_INTEGER): string {
  let name = wanted.slice(0, maxLength);
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${wanted.slice(0, maxLength - String(n).length - 1)}_${n}`;
  used.add(name.toLowerCase());
  return name;
}

/** Excel allows 31 characters and none of []:*?/\ in a sheet name. */
export function sheetName(name: string, used: Set<string>): string {
  return uniqueName(name.replace(/[[\]:*?/\\]/g, '_').replace(/^'+|'+$/g, '') || 'Sheet', used, 31);
}
