// What a document looks like on paper is decided before it is printed. Here the page is looked at in place of the PDF.
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, ImageRun, Packer, Paragraph } from 'docx';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import * as XLSX from 'xlsx';

import { configureDocumentPrinter } from '../dist-server/server/engines/docEngine.js';
import { libreOfficeDetection } from '../dist-server/server/engines/officeLocator.js';
import { fitTable, fitTablesOf } from '../dist-server/server/engines/printLayout.js';
import { createConverter } from './helpers/convert.mjs';

describe('Documents on paper', () => {
  let converter;
  let pages = [];
  let tags = [];
  const detect = libreOfficeDetection.get;
  const print = async (name, content, options) => {
    pages = [];
    tags = [];
    const { warnings, bytes } = await converter.convert(name, content, 'pdf', options);
    return { warnings, bytes, page: pages[0], pages, tags };
  };
  before(async () => {
    converter = await createConverter('layout');
    libreOfficeDetection.get = async () => ({ available: false });
    configureDocumentPrinter(async (url, output, _signal, tagged) => {
      pages.push(await fs.readFile(fileURLToPath(url), 'utf8'));
      tags.push(tagged);
      const doc = await PDFDocument.create();
      doc.addPage();
      await fs.writeFile(output, await doc.save());
    });
  });
  afterEach(() => (libreOfficeDetection.get = async () => ({ available: false })));
  after(async () => {
    libreOfficeDetection.get = detect;
    configureDocumentPrinter(undefined);
    await converter.dispose();
  });

  it('puts the pictures and styles next to a document into its page', async () => {
    const dir = path.join(converter.work, 'beside');
    await fs.mkdir(dir);
    const png = await sharp({ create: { width: 30, height: 20, channels: 3, background: 'red' } }).png().toBuffer();
    await fs.writeFile(path.join(dir, 'a b.png'), png);
    await fs.writeFile(path.join(dir, 'look.css'), 'h1 { color: teal; }</style><b>out</b>');
    const inline = `data:image/png;base64,${png.toString('base64')}`;

    const md = path.join(dir, 'notes.md');
    await fs.writeFile(md, '![](a%20b.png)\n\n![](https://example.com/web.png)\n\n![](/etc/hostname) ![](../../nothing.png)\n');
    const { page, warnings } = await print('notes.md', md);
    assert.equal(page.split(inline).length - 1, 1);
    assert.deepEqual(warnings, ['有 3 张图片没有放进去：网络图片不会自动下载，本地图片需与文档保持原来的相对位置']);

    const html = path.join(dir, 'page.html');
    await fs.writeFile(html, '<html><head><link rel="stylesheet" href="look.css" media="print"></head><body class="x"><h1>T</h1><img src=\'a b.png\'></body></html>');
    const own = (await print('page.html', html)).page;
    assert.match(own, /<style media="print">h1 \{ color: teal; \}><b>out<\/b><\/style>/);
    assert.match(own, /<body class="x">/);
    assert.ok(own.includes(inline));
  });

  it('prints a web page with the look it brings along, and gives others one', async () => {
    const styled = '<html dir="rtl"><head><style>@page { margin: 0 } p { color: red }</style></head><body><p>text</p></body></html>';
    assert.match((await print('a.html', styled)).page, /<html dir="rtl">[\s\S]*p \{ color: red \}/);
    assert.match((await print('b.html', '<p>text</p>', { pdfTheme: 'classic' })).page, /font-family: "Georgia"/);
  });

  it('prints pictures from Word in the size that they have there', async () => {
    const data = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: 'blue' } }).png().toBuffer();
    const picture = new ImageRun({ type: 'png', data, transformation: { width: 320, height: 240 } });
    const file = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [picture] })] }] }));
    const { page, warnings } = await print('photo.docx', file);
    assert.match(page, /<img width="320"/);
    assert.match(page, /img, svg, video \{ max-width: 100%/);
    assert.match(warnings.join(), /安装 LibreOffice/);
  });

  it('leaves out what a program noted at the top of a Markdown file, but no text between lines', async () => {
    assert.doesNotMatch((await print('a.md', '---\ntitle: Secret\ntags: [a]\n---\n\n# Heading\n')).page, /Secret/);
    assert.match((await print('b.md', '---\n\nKept text\n\n---\n\nMore\n')).page, /Kept text/);
  });

  it('prints a long table in parts, none of them large, and every row once', async () => {
    const rows = Array.from({ length: 9000 }, (_, i) => `row-${i}-,b,c,d`);
    const { bytes, pages, tags } = await print('long.csv', `id,b,c,d\n${rows.join('\n')}`);
    assert.equal(pages.length, 3);
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
    assert.deepEqual(tags, [false, false, false]);
    assert.deepEqual(pages.join('').match(/row-\d+-/g), rows.map((row) => row.slice(0, row.indexOf(','))));
    for (const page of pages) {
      assert.equal(page.split('<thead>').length - 1, 1, 'the head is there once, and repeated by the browser');
      const tables = page.split('<tbody>').map((table) => table.split('<tr').length - 1);
      assert.ok(Math.max(...tables) <= 101, 'a single table with all the rows takes the browser too much memory');
    }
    assert.equal((await print('short.csv', 'a,b\n1,2')).tags[0], true);
  });

  it('stops a long table right away', async () => {
    const file = path.join(converter.work, 'stop.csv');
    await fs.writeFile(file, `a,b,c,d\n${'1,2,3,4\n'.repeat(12_000)}`);
    const upload = await converter.manager.registerUpload(file, 'stop.csv', 'csv', '');
    pages = [];
    const running = converter.manager.runConversion(upload.id, 'pdf', {}, 'stop-job');
    while (pages.length === 0) await new Promise((resolve) => setTimeout(resolve, 2));
    converter.manager.cancelJob('stop-job');
    await assert.rejects(running, /取消/);
    assert.ok(pages.length < 3, `${pages.length} parts were printed`);
  });

  it('shows numbers as Excel does, and says which formulas have no result', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([['share', 'price', 'id'], [0.5, 9.9, 1234567890123]]);
    sheet.A2.z = '0%';
    sheet.B2.z = '"¥"0.00';
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'S');
    const file = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    const { page, warnings } = await print('a.xlsx', file);
    assert.match(page, /<td>50%<\/td><td>¥9\.90<\/td><td>1234567890123<\/td>/);
    assert.deepEqual(warnings, []);
    assert.match((await converter.convert('a.xlsx', file, 'csv')).text, /0\.5,9\.9,1234567890123/);

    const zip = await JSZip.loadAsync(file);
    const name = 'xl/worksheets/sheet1.xml';
    const xml = await zip.file(name).async('string');
    zip.file(name, xml.replace(/(<c r="B2"[^>]*>)<v>9\.9<\/v>/, '$1<f>A2*2</f>'));
    const without = await print('b.xlsx', await zip.generateAsync({ type: 'nodebuffer' }));
    assert.match(without.warnings.join(), /有 1 个公式没有保存结果/);
  });

  it('gives every column of a table its room', () => {
    const room = { portrait: 600, landscape: 1000 };
    const fit = (row) => fitTable([row], row.length, room, 13, 24, false);
    const few = fit(['short', 'a longer text with several words in it']);
    assert.deepEqual([few.scale, few.landscape], [1, false]);
    assert.ok(few.widths[1] > few.widths[0]);
    const many = fit(Array(24).fill('2024-01-01'));
    assert.ok(many.landscape && many.scale < 1);
    assert.ok(Math.abs(many.widths.reduce((a, b) => a + b) - 100) < 0.01);
    assert.ok(fit(['x'.repeat(5000), 'b']).scale === 1, 'one endless word is broken, not made tiny');
  });

  it('changes nothing in a table that fits, and does not trip over odd markup', () => {
    const room = { portrait: 600, landscape: 1000 };
    const fit = (html) => fitTablesOf(html, room, 13, 24, false);
    for (const html of [
      '<p>no table</p>',
      '<table><tr><td>a</td><td>b &amp; c</td></tr></table>',
      '<table><tr><td>a<table><tr><td>b</td></tr></table></td></tr></table></table></td>',
      '<td>lost</td><table><tr><td colspan=99999>a',
      '<table><!-- <td>' + 'x'.repeat(900) + ' --><tr><td title="a > b">1 < 2</td></tr></table>',
    ]) {
      assert.equal(fit(html), html);
    }
    assert.equal(fit(`<table><tr><td>${'x'.repeat(90)}</td></tr></table>`), `<table><tr><td style="overflow-wrap: anywhere">${'x'.repeat(90)}</td></tr></table>`);
    const cells = (n) => `<tr>${'<td>value-1234</td>'.repeat(n)}</tr></table>`;
    assert.match(fit(`<table>${cells(7)}`), /^<table style="--fit: 0\.\d+">/);
    assert.match(fit(`<table>${cells(16)}`), /^<table style="--fit: 0\.\d+; page: wide; width: 1000px">/);
  });
});
