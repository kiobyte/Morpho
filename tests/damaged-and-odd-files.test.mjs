// Half a download, a table with a title above it, a voice recording from a phone: what people really have on their disks.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasVorbis } from './helpers/ffmpeg.mjs';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import sharp from 'sharp';
import * as XLSX from 'xlsx';

import { batchZip } from '../dist-server/server/engines/batchZip.js';
import { imagesToPdf, mergePdfs } from '../dist-server/server/engines/pdfToolboxEngine.js';
import { detectFfmpeg } from '../dist-server/server/engines/mediaEngine.js';
import { resolveFfmpegCommand, resolveFfprobeCommand } from '../dist-server/server/engines/ffmpegLocator.js';
import { reasonOf } from '../dist-server/server/engines/plainFailure.js';
import { toEnglish } from '../dist-server/shared/messages.js';
import { createConverter } from './helpers/convert.mjs';

const run = promisify(execFile);
const lines = (result) => result.text.replace(/^\ufeff/, '').trimEnd().split(/\r?\n/);

describe('Tables as people make them', () => {
  let converter;
  let convert;
  before(async () => {
    converter = await createConverter('odd-tables');
    convert = converter.convert;
  });
  after(() => converter.dispose());

  const workbook = (rows) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'S');
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  };
  const cells = (result) => {
    const book = XLSX.read(result.bytes);
    return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 });
  };

  it('keeps columns that are called after years where they are', async () => {
    const csv = '产品,2024,2023,合计\n甲,1,2,3\n';
    assert.deepEqual(lines(await convert('a.csv', csv, 'tsv')), ['产品\t2024\t2023\t合计', '甲\t1\t2\t3']);
    assert.deepEqual(cells(await convert('a.csv', csv, 'xlsx')), [['产品', '2024', '2023', '合计'], ['甲', 1, 2, 3]]);
    const sheet = workbook([['产品', 2024, 2023], ['甲', 1, 2]]);
    assert.deepEqual(lines(await convert('a.xlsx', sheet, 'csv')), ['产品,2024,2023', '甲,1,2']);
    assert.match((await convert('a.xlsx', sheet, 'md')).text, /^\| 产品 \| 2024 \| 2023 \|/);
    assert.match((await convert('a.csv', csv, 'sql')).text, /"产品" TEXT,\s+"2024" NUMERIC,\s+"2023"/);
  });

  it('knows a title from the heading below it', async () => {
    const table = [['2024 年销售报表', '', ''], ['单位：元', '', ''], ['姓名', '', '金额'], ['张三', 'x', '120']];
    const csv = table.map((row) => row.join(',')).join('\n');
    assert.deepEqual(cells(await convert('t.csv', csv, 'xlsx')), [['2024 年销售报表'], ['单位：元'], ['姓名', '', '金额'], ['张三', 'x', 120]]);
    for (const [name, content] of [['t.csv', csv], ['t.xlsx', workbook(table)]]) {
      const copy = await convert(name, content, 'tsv');
      assert.deepEqual(lines(copy).map((line) => line.split('\t').filter(Boolean)), table.map((row) => row.filter(Boolean)), name);
      assert.match((await convert(name, content, 'md')).text, /^2024 年销售报表\n\n单位：元\n\n\| 姓名 \|  \| 金额 \|/, name);
      const json = await convert(name, content, 'json');
      assert.deepEqual(JSON.parse(json.text).map((row) => [row['姓名'], row.column_2, String(row['金额'])]), [['张三', 'x', '120']], name);
      assert.ok(json.result.warnings.some((w) => w.includes('2024 年销售报表')), name);
    }
    // Too short a heading is not a title
    assert.deepEqual(JSON.parse((await convert('s.csv', 'id\n1,2\n', 'json')).text), [{ id: 1, column_2: 2 }]);
  });

  it('rejects broken CSV and TSV quotes without rejecting multiline fields or single columns', async () => {
    for (const [ext, sep] of [['csv', ','], ['tsv', '\t']]) {
      for (const value of ['"Alice', '"Alice"oops']) {
        await assert.rejects(convert('a.' + ext, `id${sep}name\n1${sep}${value}\n2${sep}Bob\n`, 'json'), /写法有误.*第 2 行/);
      }
      const valid = await convert('a.' + ext, `id${sep}name\n1${sep}"Alice\nSmith"\n2${sep}Bob\n`, 'json');
      assert.deepEqual(JSON.parse(valid.text), [{ id: 1, name: 'Alice\nSmith' }, { id: 2, name: 'Bob' }]);
    }
    assert.deepEqual(JSON.parse((await convert('one.csv', 'name\nAlice\nBob\n', 'json')).text), [{ name: 'Alice' }, { name: 'Bob' }]);
  });

  it('keeps the first record below a partially blank heading in text and spreadsheet files', async () => {
    for (const [name, content] of [
      ['names.csv', 'name,\nalice,5\nbob,4\n'],
      ['names.tsv', 'name\t\nalice\t5\nbob\t4\n'],
      ['names.xlsx', workbook([['name', ''], ['alice', 5], ['bob', 4]])],
    ]) {
      assert.deepEqual(JSON.parse((await convert(name, content, 'json')).text), [{ name: 'alice', column_2: 5 }, { name: 'bob', column_2: 4 }]);
    }
    const text = await convert('labels.csv', 'name,\nalice,blue\nbob,red\n', 'json');
    assert.deepEqual(JSON.parse(text.text)[0], { name: 'alice', column_2: 'blue' });
  });

  it('keeps sparse or mixed data below a short heading and recognizes a title above all-text columns', async () => {
    for (const [name, content] of [
      ['sparse.csv', 'name,\nAlice,\nBob,red\nCarol,blue\n'],
      ['mixed.csv', 'name,\nAlice,N/A\nBob,4\nCarol,6\n'],
      ['short.csv', 'name\nAlice,red\nBob,green\nCarol,blue\n'],
      ['sparse.xlsx', workbook([['name', ''], ['Alice', ''], ['Bob', 'red'], ['Carol', 'blue']])],
    ]) {
      const { text } = await convert(name, content, 'json');
      assert.deepEqual(JSON.parse(text).map((row) => row.name), ['Alice', 'Bob', 'Carol'], name);
    }
    const title = await convert('annual.csv', 'Annual Sales,,\nName,City,Province\nMark,Canberra,ACT\n', 'json');
    assert.deepEqual(JSON.parse(title.text), [{ Name: 'Mark', City: 'Canberra', Province: 'ACT' }]);
  });

  it('knows a title in any words, and loses no record when only one column has a name', async () => {
    const records = async (name, content) => JSON.parse((await convert(name, content, 'json')).text);
    for (const title of ['学生成绩表', '员工花名册', '库存', '销售数据', 'Inventory', 'Q3 results']) {
      for (const [name, content] of [['t.csv', `${title},,\n姓名,班级,语文\n张三,一班,90\n`], ['t.xlsx', workbook([[title, '', ''], ['姓名', '班级', '语文'], ['张三', '一班', 90]])]]) {
        assert.deepEqual(await records(name, content), [{ 姓名: '张三', 班级: '一班', 语文: 90 }], `${title} in ${name}`);
      }
      assert.deepEqual(await records('t.csv', `${title}\n品名,数量\n笔,5\n`), [{ 品名: '笔', 数量: 5 }], `${title} above two columns`);
    }
    assert.deepEqual(await records('days.csv', '值班安排,,,\n姓名,1,2,3\n张三,早,晚,休\n'), [{ 1: '早', 2: '晚', 3: '休', 姓名: '张三' }]);
    // What pandas writes for a list with names has no name above the first column
    for (const [first, second] of [['1', '2'], ['Rome', 'Oslo']]) {
      assert.deepEqual((await records('list.csv', `,value\nalice,${first}\nbob,${second}\n`)).map((row) => String(row.value)), [first, second]);
    }
    assert.equal((await records('wide.csv', 'name,,\nalice,5,6\nbob,7,8\n')).length, 2);
  });

  it('keeps sibling fields and nested records together in NDJSON', async () => {
    const data = { shop: 'A', orders: [{ id: '001', shop: 'B' }, { id: '002' }] };
    const converted = await convert('orders.json', JSON.stringify(data), 'ndjson');
    assert.deepEqual(lines(converted).map((line) => JSON.parse(line)), [data]);
    assert.equal(converted.result.metadata.records, 1);
    assert.match(converted.warnings.join(), /shop/);
    const rows = await convert('orders.json', JSON.stringify(data.orders), 'ndjson');
    assert.deepEqual(lines(rows).map((line) => JSON.parse(line)), data.orders);
  });

  it('makes a row of every record of an XML file', async () => {
    const xml = '<orders day="1"><order id="1"><name>A</name></order><order id="2"><name>B</name></order></orders>';
    assert.deepEqual(lines(await convert('o.xml', xml, 'csv')), ['name,id', 'A,1', 'B,2']);
    assert.deepEqual(lines(await convert('one.xml', '<orders><order id="1"><name>A</name></order></orders>', 'csv')), ['name,id', 'A,1']);
    const rss = '<rss version="2.0"><channel><title>T</title><link>l</link><description>d</description><language>zh</language><item><title>1</title></item><item><title>2</title></item></channel></rss>';
    const feed = await convert('f.xml', rss, 'csv');
    assert.deepEqual(lines(feed), ['title', '1', '2']);
    assert.ok(feed.result.warnings.some((w) => w.includes('language')));
  });

  it('writes XML for any name of a column', { timeout: 20_000 }, async () => {
    const xml = (await convert('n.csv', 'constructor,toString,__proto__,valueOf\n1,2,3,4\n', 'xml')).text;
    assert.match(xml, /<constructor>1<[\s\S]*<toString>2<[\s\S]*>3<[\s\S]*<valueOf>4</);
  });

  it('says where a text file is wrong, or that a part is missing', async () => {
    const cases = [
      ['e.json', ' \n', /^文件是空的$/],
      ['c.json', '{"a": [1, 2', /^JSON 内容不完整/],
      ['b.json', '{\n  "a": 1,\n}', /^JSON 写法有误，请看第 3 行$/],
      ['b.ndjson', '{"a":1}\n\n{"a":}\n', /^JSON 写法有误，请看第 3 行$/],
      ['c.xml', '<orders><order><id>1</id></order><order><id>2</id>', /^XML 内容不完整/],
      ['d.xml', '<orders>\n<order></orders></order>', /^XML 写法有误，请看第 2 行$/],
      ['b.yaml', 'a: 1\n b: 2\n', /^YAML 写法有误，请看第 2 行$/],
      ['b.toml', 'a = 1\nb = = 2\n', /^TOML 写法有误，请看第 2 行$/],
    ];
    for (const [name, text, message] of cases) {
      await assert.rejects(convert(name, text, name.endsWith('.json') ? 'yaml' : 'json'), { message }, name);
    }
    // Not quite right, but nothing is missing
    assert.deepEqual(JSON.parse((await convert('a.xml', '<a><b>1 & 2</b></a>', 'json')).text), { a: { b: '1 & 2' } });
  });
});

describe('Office files that are damaged', { timeout: 60_000 }, () => {
  let converter;
  before(async () => (converter = await createConverter('damaged-office')));
  after(() => converter.dispose());

  const table = Array.from({ length: 1500 }, (_, i) => [i, `name ${i}`, `some text ${i * 7}`]);
  const workbook = (bookType) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['a', 'b', 'c'], ...table]), 'S');
    return Buffer.from(XLSX.write(book, { type: 'buffer', bookType, compression: true }));
  };
  const withHoles = (bytes) => bytes.map((byte, i) => (i >= 200 && (i - 200) % 997 === 0 ? byte ^ 0xff : byte));
  const DAMAGED = /文件已损坏或不完整/;

  it('are named as such, and never hold up the app', async () => {
    const xlsx = workbook('xlsx');
    const docx = (await converter.convert('a.md', `# Title\n\n${'Some text. '.repeat(3000)}`, 'docx')).bytes;
    for (const [name, bytes, target] of [['t.xlsx', xlsx, 'csv'], ['a.docx', docx, 'md']]) {
      const versions = { half: bytes.subarray(0, bytes.length / 2), cut: bytes.subarray(0, -40), start: bytes.subarray(0, 12), holes: withHoles(bytes) };
      for (const [kind, damaged] of Object.entries(versions)) await assert.rejects(converter.convert(name, damaged, target), DAMAGED, `${kind} of ${name}`);
      assert.ok((await converter.convert(name, bytes, target)).bytes.length > 0);
    }
  });

  it('are not taken at their word when they claim to be endless', async () => {
    // The old format has no checksums. What matters is that there is an end to it
    const xls = workbook('biff8');
    await converter.convert('t.xls', withHoles(xls), 'csv').catch(() => {});

    const zip = await JSZip.loadAsync(workbook('xlsx'));
    const sheet = 'xl/worksheets/sheet1.xml';
    zip.file(sheet, (await zip.file(sheet).async('string')).replace(/<dimension ref="[^"]+"/, '<dimension ref="A1:XFD1048576"'));
    const rows = lines(await converter.convert('wide.xlsx', await zip.generateAsync({ type: 'nodebuffer' }), 'csv'));
    assert.deepEqual([rows.length, rows[1]], [1501, '0,name 0,some text 0']);
  });

  it('are read at once when a few cells lie at the far end', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => [`item ${i}`, i]);
    const sheet = XLSX.utils.aoa_to_sheet([['name', 'count'], ...rows]);
    Object.assign(sheet, { A50: { t: 's', v: 'below a gap' }, XFD1048576: { t: 's', v: 'lost' }, C2: { t: 'n', v: 0, f: 'B2+XFD1048576' }, '!ref': 'A1:XFD1048576' });
    const book = XLSX.utils.book_new(sheet, 'far');
    // As the writer of SheetJS would go through all of them too, it is told less and the far cell is added by hand
    sheet['!ref'] = 'A1:C50';
    delete sheet.XFD1048576;
    const zip = await JSZip.loadAsync(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
    const part = 'xl/worksheets/sheet1.xml';
    const far = '<row r="1048576"><c r="XFD1048576" t="str"><v>lost</v></c></row></sheetData>';
    zip.file(part, (await zip.file(part).async('string')).replace(/<dimension ref="[^"]+"/, '<dimension ref="A1:XFD1048576"').replace('</sheetData>', far));
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });

    const started = Date.now();
    const text = (await converter.convert('far.xlsx', bytes, 'csv')).text;
    assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
    const found = text.split(/\r?\n/).filter((line) => /[^,]/.test(line));
    assert.match(found[0], /^name,count/);
    assert.match(found[40], /^item 39,39/);
    assert.match(found[41], /^below a gap/);
    assert.match(found[42], /lost$/);
  });

  it('become an Excel workbook even if one of its sheets could not be written whole', async () => {
    const book = XLSX.utils.book_new(XLSX.utils.aoa_to_sheet([['name', 'count'], ['pear', 3]]), 'far');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['total', { t: 'n', v: 3, f: 'far!B2' }]]), 'near');
    const zip = await JSZip.loadAsync(XLSX.write(book, { type: 'buffer', bookType: 'ods' }));
    const rows =
      '<table:table-row table:number-rows-repeated="1040000"><table:table-cell/></table:table-row>' +
      '<table:table-row><table:table-cell table:number-columns-repeated="16000"/><table:table-cell office:value-type="string"><text:p>end</text:p></table:table-cell></table:table-row></table:table>';
    zip.file('content.xml', (await zip.file('content.xml').async('string')).replace('</table:table>', rows));
    const started = Date.now();
    const { bytes, warnings } = await converter.convert('far.ods', await zip.generateAsync({ type: 'nodebuffer' }), 'xlsx');
    assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
    const { far, near } = XLSX.read(bytes).Sheets;
    assert.deepEqual([far.A2.v, far.B2.v, far.D4.v], ['pear', 3, 'end']);
    assert.deepEqual([near.B1.v, near.B1.f], [3, undefined], 'the formula would point at the wrong cells');
    assert.match(warnings.join(), /离得太远.*：far$/);
  });

  it('keep their formulas in Excel when a single cell lies far below', async () => {
    const data = XLSX.utils.aoa_to_sheet(Array.from({ length: 400 }, (_, r) => Array.from({ length: 19 }, (_, c) => r + c)));
    Object.assign(data, { T1: { t: 'n', v: 171, f: 'SUM(A1:S1)' }, A65536: { t: 's', v: 'end' }, '!ref': 'A1:T65536', '!merges': [XLSX.utils.decode_range('A2:B2')] });
    const total = XLSX.utils.aoa_to_sheet([['total']]);
    Object.assign(total, { B1: { t: 'n', v: 418, f: 'Data!S400' }, '!ref': 'A1:B1' });
    const book = XLSX.utils.book_new(data, 'Data');
    XLSX.utils.book_append_sheet(book, total, 'Total');
    const { bytes, warnings } = await converter.convert('stray.ods', XLSX.write(book, { type: 'buffer', bookType: 'ods' }), 'xlsx');
    const { Data, Total } = XLSX.read(bytes).Sheets;
    assert.equal(Data.T1.f, 'SUM(A1:S1)');
    assert.equal(Data.A65536.v, 'end');
    assert.equal(Data['!merges'].length, 1);
    assert.match(Total.B1.f, /Data.*S400/);
    assert.deepEqual(warnings ?? [], []);
  });
});

describe('Pictures, archives and PDFs', () => {
  let converter;
  let convert;
  let photo;
  before(async () => {
    converter = await createConverter('odd-files');
    convert = converter.convert;
    photo = await sharp(randomBytes(300 * 200 * 3), { raw: { width: 300, height: 200, channels: 3 } }).jpeg().toBuffer();
  });
  after(() => converter.dispose());

  it('does not take half a picture for a whole one', async () => {
    const half = photo.subarray(0, photo.length / 2);
    for (const target of ['pdf', 'png', 'webp']) await assert.rejects(convert('h.jpg', half, target), { message: '图片已损坏或不完整，打不开' }, target);
    const png = await sharp(photo).png().toBuffer();
    await assert.rejects(convert('h.png', png.subarray(0, png.length / 2), 'jpg'), { message: '图片已损坏或不完整，打不开' });

    const dir = await fs.mkdtemp(path.join(converter.work, 'half-'));
    const pictures = await Promise.all([['good.jpg', photo], ['half.jpg', half]].map(async ([name, bytes]) => {
      await fs.writeFile(path.join(dir, name), bytes);
      return { filePath: path.join(dir, name), originalName: name, sourceFormat: 'jpg' };
    }));
    await assert.rejects(imagesToPdf(pictures, path.join(dir, 'p.pdf'), {}, dir), { message: '「half.jpg」已损坏或不完整，打不开' });
  });

  it('puts white behind a transparent logo where there is no transparency', async () => {
    const logo = await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    for (const target of ['bmp', 'ppm']) {
      const { bytes } = await convert('logo.png', logo, target);
      assert.ok(bytes.subarray(-30).every((byte) => byte === 255), target);
    }
  });

  it('writes even the smallest picture as JP2', async () => {
    for (const size of [1, 5, 40]) {
      const picture = await sharp({ create: { width: size, height: 60, channels: 3, background: 'red' } }).png().toBuffer();
      assert.ok((await convert('s.png', picture, 'jp2')).bytes.length > 0, String(size));
    }
  });

  it('does not pass on what is damaged in a ZIP', async () => {
    const zip = new JSZip();
    zip.file('a.bin', randomBytes(5000), { compression: 'STORE' });
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    assert.ok((await convert('a.zip', bytes, 'targz')).bytes.length > 5000);
    const damaged = Buffer.from(bytes);
    damaged[2500] ^= 0xff;
    const message = '压缩包已损坏或不完整，无法完整解压';
    await assert.rejects(convert('d.zip', damaged, 'targz'), { message });
    await assert.rejects(convert('c.zip', bytes.subarray(0, 3000), 'targz'), { message });
  });

  it('gives names of their own to files that Windows cannot tell apart', async () => {
    const file = path.join(converter.work, 'x.txt');
    await fs.writeFile(file, 'x');
    const parts = [];
    for await (const part of batchZip(['Report.txt', 'report.txt', 'REPORT.txt'].map((name) => ({ filePath: file, name })))) parts.push(part);
    const names = Object.keys((await JSZip.loadAsync(Buffer.concat(parts))).files);
    assert.equal(new Set(names.map((name) => name.toLowerCase())).size, 3);
  });

  it('keeps the bookmarks when PDFs are joined', async () => {
    const dir = await fs.mkdtemp(path.join(converter.work, 'bookmarks-'));
    const book = async (name, title, named) => {
      const doc = await PDFDocument.create();
      const pages = [doc.addPage([200, 200]), doc.addPage([200, 200])];
      const { context, catalog } = doc;
      const [root, chapter, part] = [context.nextRef(), context.nextRef(), context.nextRef()];
      const text = (value) => PDFHexString.fromText(value);
      if (named) catalog.set(PDFName.of('Names'), context.obj({ Dests: { Names: [text('spot'), { D: [pages[1].ref, 'Fit'] }] } }));
      context.assign(root, context.obj({ Type: 'Outlines', First: chapter, Last: chapter, Count: 1 }));
      context.assign(chapter, context.obj({ Title: text(title), Parent: root, Dest: [pages[0].ref, 'Fit'], First: part, Last: part, Count: 1 }));
      context.assign(part, context.obj({ Title: text(`${title} 2`), Parent: chapter, A: { S: 'GoTo', D: named ? text('spot') : [pages[1].ref, 'Fit'] } }));
      catalog.set(PDFName.of('Outlines'), root);
      await fs.writeFile(path.join(dir, name), await doc.save());
      return { filePath: path.join(dir, name), originalName: name };
    };
    const out = path.join(dir, 'joined.pdf');
    await mergePdfs([await book('a.pdf', '甲'), await book('b.pdf', '乙', true)], out);
    const doc = await PDFDocument.load(await fs.readFile(out));
    const pages = doc.getPages().map((page) => page.ref);
    const N = PDFName.of.bind(PDFName);
    const read = (parent) => {
      const found = [];
      for (let item = parent.lookup(N('First')); item; item = item.lookup(N('Next'))) {
        found.push([item.lookup(N('Title')).decodeText(), pages.indexOf(item.lookup(N('Dest')).get(0)), read(item)]);
      }
      return found;
    };
    assert.deepEqual(read(doc.catalog.lookup(N('Outlines'))), [['甲', 0, [['甲 2', 1, []]]], ['乙', 2, [['乙 2', 3, []]]]]);
  });
});

describe('Sound and films', async () => {
  const skip = (await detectFfmpeg()).available ? false : 'needs FFmpeg';
  let converter;
  let convert;
  let dir;
  const make = async (name, ...args) => {
    const file = path.join(dir, name);
    await run(resolveFfmpegCommand(), ['-y', '-v', 'error', ...args, file]);
    return fs.readFile(file);
  };
  const probe = async (bytes, name) => {
    const file = path.join(dir, name);
    await fs.writeFile(file, bytes);
    const { stdout } = await run(resolveFfprobeCommand(), ['-v', 'error', '-of', 'json', '-show_format', '-show_streams', file]);
    return JSON.parse(stdout);
  };
  const tone = (rate, seconds = 1) => ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${rate}:duration=${seconds}`];

  before(async () => {
    converter = await createConverter('odd-media');
    convert = converter.convert;
    dir = await fs.mkdtemp(path.join(converter.work, 'media-'));
  });
  after(() => converter.dispose());

  it('takes recordings of any quality to OGG', { skip }, async (t) => {
    if (!(await hasVorbis())) return t.skip('FFmpeg has no libvorbis encoder');
    for (const rate of [8000, 11025, 16000]) {
      const { streams } = await probe((await convert('v.wav', await make(`${rate}.wav`, ...tone(rate)), 'ogg')).bytes, 'v.ogg');
      assert.equal(Number(streams[0].sample_rate), rate);
    }
    const surround = await make('s.wav', ...tone(48000), '-ac', '8');
    assert.equal((await probe((await convert('s.wav', surround, 'ogg')).bytes, 's.ogg')).streams[0].channels, 8);
  });

  it('keeps the sample rate when it evens out the loudness', { skip }, async () => {
    const { streams } = await probe((await convert('l.wav', await make('l.wav', ...tone(44100, 4)), 'flac', { normalizeAudio: true })).bytes, 'l.flac');
    assert.equal(Number(streams[0].sample_rate), 44100);
  });

  it('says so when a part of the recording is missing', { skip }, async () => {
    const whole = await make('w.mp3', ...tone(44100, 20), '-b:a', '64k');
    assert.deepEqual((await convert('w.mp3', whole, 'wav')).result.warnings ?? [], []);
    const { result } = await convert('h.mp3', whole.subarray(0, whole.length / 2), 'wav');
    assert.match(result.warnings.join(), /结果只有 10 秒，原文件标明有 20 秒/);
    const film = await make('f.mp4', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10:duration=2');
    const broken = { message: /^文件已损坏或不完整/ };
    await assert.rejects(convert('c.mp4', film.subarray(0, film.length / 2), 'mkv'), broken);
    await assert.rejects(convert('c.mp4', film.subarray(0, film.length / 2), 'mp3'), broken);
  });

  it('keeps a film upright, and finds its frames', { skip }, async () => {
    const flat = await make('flat.mp4', '-f', 'lavfi', '-i', 'testsrc=size=128x64:rate=10:duration=2', '-pix_fmt', 'yuv420p');
    const upright = await make('upright.mp4', '-display_rotation', '90', '-i', path.join(dir, 'flat.mp4'), '-c', 'copy');
    for (const target of ['mpegts', 'flv']) {
      const turned = await convert('u.mp4', upright, target, { remuxCopy: true });
      const { width, height } = (await probe(turned.bytes, `u.${target}`)).streams[0];
      assert.deepEqual([width, height], [64, 128], target);
      assert.match(turned.result.warnings.join(), /竖着拍/);
      assert.match((await convert('f.mp4', flat, target, { remuxCopy: true })).result.engineUsed, /Copy/);
    }
    const stream = await make('s.ts', '-i', path.join(dir, 'flat.mp4'), '-c', 'copy');
    assert.deepEqual((await convert('s.ts', stream, 'png', { frameTime: 0 })).result.warnings ?? [], []);
  });
});

describe('What the system says when something fails', () => {
  it('reaches the user in plain words', async () => {
    const missing = await fs.readFile(path.join(import.meta.dirname, 'not', 'there')).catch((err) => err);
    assert.match(reasonOf(missing, ''), /^文件或文件夹不在了/);
    assert.match(toEnglish(reasonOf(missing, '')), /^The file or folder is gone/);
    const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    assert.equal(reasonOf(full, ''), '磁盘空间不足');
    assert.equal(reasonOf(Object.assign(new Error('D 盘满了'), { code: 'ENOSPC' }), ''), 'D 盘满了', 'words that are plain already stay');
    assert.equal(reasonOf('?', '没成功'), '没成功');
  });
});
