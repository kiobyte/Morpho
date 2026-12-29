// Pages that are pictures are read page by page, and what comes out holds the text of the pages and nothing else.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import mammoth from 'mammoth';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';

import { detectOcrCapabilities, ocrDetection, ocrWarnings, writeOcrOutputDocument } from '../dist-server/server/engines/ocrEngine.js';
import { PdfiumDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { ConversionCancelledError } from '../dist-server/server/engines/cancellation.js';
import { createConverter } from './helpers/convert.mjs';

const TYPED = 'This page was typed on a computer and has real text.';

const words = (width, height, content, background = '#fff') =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${background}"/>${content}</svg>`
  );
const bold = 'font-family="Arial, Helvetica, DejaVu Sans, sans-serif" font-weight="bold"';

/** Pages: a string is typed text, { scan } a picture of text, null a blank page. */
async function pdfOf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const content of pages) {
    const page = doc.addPage([595, 842]);
    if (typeof content === 'string') page.drawText(content, { x: 50, y: 700, size: 14, font });
    else if (content) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1190" height="1684"><rect width="100%" height="100%" fill="#fff"/><text x="100" y="300" font-size="72" font-family="Arial, Helvetica, DejaVu Sans, sans-serif" font-weight="bold">${content.scan}</text></svg>`;
      page.drawImage(await doc.embedPng(await sharp(Buffer.from(svg)).png().toBuffer()), { x: 0, y: 0, width: 595, height: 842 });
      if (content.stamp) page.drawText(content.stamp, { x: 280, y: 20, size: 10, font });
    }
  }
  return Buffer.from(await doc.save());
}

describe('Scanned pages', () => {
  let c;
  let hasOcr;
  before(async () => {
    c = await createConverter('scans');
    hasOcr = (await detectOcrCapabilities()).available;
  });
  after(() => c.dispose());

  it('are named when their text is not read', async () => {
    const pdf = await pdfOf([TYPED, { scan: 'INVOICE 4711' }, null, { scan: 'RECEIPT 0815', stamp: '4' }]);
    const { text, warnings } = await c.convert('mixed.pdf', pdf, 'txt', { ocrMode: 'off' });
    assert.match(text, /typed on a computer/);
    assert.match(warnings.join(), /有 2 页没有可提取的文字.*第 2、4 页/);
  });

  it('does not publish a mixed document when rendering a scanned page fails', async (t) => {
    const pdf = await pdfOf([TYPED, { scan: 'INVOICE 4711' }]);
    // The failure happens before the OCR program is launched, even on a machine without one.
    t.mock.method(ocrDetection, 'get', async () => ({ available: true }));
    const failure = Object.assign(new Error('EIO: cannot render scan'), { code: 'EIO' });
    const pages = [];
    t.mock.method(PdfiumDocument.prototype, 'renderPagePng', async (index) => {
      pages.push(index);
      throw failure;
    });
    const before = c.manager.outputs.size;
    await assert.rejects(c.convert('mixed.pdf', pdf, 'docx', { ocrMode: 'auto' }), (err) => err === failure);
    assert.deepEqual(pages, [1]);
    assert.equal(c.manager.outputs.size, before);
  });

  it('stops forced OCR at the first broken page and preserves the original error', async (t) => {
    const pdf = await pdfOf([{ scan: 'FIRST PAGE' }, { scan: 'LAST PAGE' }]);
    const failures = [new Error('first render failed'), new Error('later render failed')];
    const pages = [];
    t.mock.method(PdfiumDocument.prototype, 'renderPagePng', async (index) => {
      pages.push(index);
      throw failures[index];
    });
    const before = c.manager.outputs.size;
    await assert.rejects(c.convert('scan.pdf', pdf, 'txt', { ocrMode: 'force' }), (err) => err === failures[0]);
    assert.deepEqual(pages, [0]);
    assert.equal(c.manager.outputs.size, before);
  });

  it('retries busy page cleanup and preserves the OCR error or cancellation on a second failure', async (t) => {
    const pdf = await pdfOf([{ scan: 'TEST PAGE' }]);
    const before = c.manager.outputs.size;
    const remove = fs.rm;
    let tries = 0;
    let failure = new Error('recognizer failed');
    t.mock.method(ocrDetection, 'get', async () => { throw failure; });
    const log = t.mock.method(console, 'warn', () => {});
    t.mock.method(fs, 'rm', async (file, options) => {
      if (path.basename(file).startsWith('pdf-ocr-p') && ++tries !== 2) {
        throw Object.assign(new Error('busy page'), { code: 'EBUSY' });
      }
      return remove(file, options);
    });
    const run = () => c.convert('scan.pdf', pdf, 'txt', { ocrMode: 'force' });
    await assert.rejects(run(), (err) => err === failure);
    assert.equal(tries, 2);
    assert.equal(log.mock.callCount(), 0);
    await assert.rejects(run(), (err) => err === failure);
    failure = new ConversionCancelledError();
    await assert.rejects(run(), (err) => err === failure);
    assert.equal(tries, 10);
    assert.equal(log.mock.callCount(), 2);
    assert.equal(c.manager.outputs.size, before);
  });

  it('are read among typed pages, in their place', async (t) => {
    if (!hasOcr) return t.skip('No OCR engine is installed');
    const pdf = await pdfOf([TYPED, { scan: 'INVOICE 4711' }, null, { scan: 'RECEIPT 0815', stamp: '4' }, 'The end of it all is here.']);
    for (const target of ['txt', 'md']) {
      const { text, warnings } = await c.convert('mixed.pdf', pdf, target, { ocrLanguage: 'en' });
      assert.match(text, /typed on a computer[^]*INVOICE\s+4711[^]*RECEIPT\s+0815[^]*The end of it all/, target);
      assert.match(warnings.join(), /有 2 页是扫描的图片.*第 2、4 页/, target);
    }
  });

  it('are known by a stamp, also in strips or wrapped into another object', async (t) => {
    if (!hasOcr) return t.skip('No OCR engine is installed');
    const picture = await sharp(words(1190, 1684, `<text x="100" y="300" font-size="72" ${bold}>INVOICE 4711</text>`)).png().toBuffer();

    const strips = await PDFDocument.create();
    const page = strips.addPage([595, 842]);
    for (let top = 0; top < 1684; top += 421) {
      const strip = await sharp(picture).extract({ left: 0, top, width: 1190, height: 421 }).png().toBuffer();
      page.drawImage(await strips.embedPng(strip), { x: 0, y: 842 - (top + 421) / 2, width: 595, height: 210.5 });
    }
    page.drawText('Page 1', { x: 280, y: 20, size: 10, font: await strips.embedFont(StandardFonts.Helvetica) });

    const wrapped = await PDFDocument.create();
    const [scan] = await wrapped.embedPdf(await pdfOf([{ scan: 'INVOICE 4711' }]));
    const stamped = wrapped.addPage([595, 842]);
    stamped.drawPage(scan);
    stamped.drawText('Page 1', { x: 280, y: 20, size: 10, font: await wrapped.embedFont(StandardFonts.Helvetica) });

    for (const [name, doc] of Object.entries({ strips, wrapped })) {
      const { text, warnings } = await c.convert(`${name}.pdf`, Buffer.from(await doc.save()), 'txt', { ocrLanguage: 'en' });
      assert.match(text, /INVOICE\s+4711/, name);
      assert.match(text, /Page 1/, name);
      assert.match(warnings.join(), /有 1 页是扫描的图片/, name);
    }
  });

  it('do not include slides with a photograph behind their title', async (t) => {
    if (!hasOcr) return t.skip('No OCR engine is installed');
    let seed = 3;
    const some = (limit) => Math.floor(((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * limit);
    const leaves = Array.from({ length: 700 }, () => `<path d="M${some(960)} ${some(540)} q ${some(40)} ${some(40) - 20} ${some(80) - 40} ${some(80) - 40}" stroke="rgb(${some(120)},${100 + some(150)},${some(80)})" stroke-width="${2 + some(6)}" fill="none"/>`);
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const photo = await doc.embedJpg(await sharp(words(960, 540, leaves.join(''), '#e8f0d8')).jpeg().toBuffer());
    for (const title of ['Agenda', 'Thank you']) {
      const slide = doc.addPage([960, 540]);
      slide.drawImage(photo, { x: 0, y: 0, width: 960, height: 540 });
      slide.drawText(title, { x: 300, y: 240, size: 80, font });
    }
    const { text, warnings } = await c.convert('slides.pdf', Buffer.from(await doc.save()), 'txt', { ocrLanguage: 'en' });
    assert.equal(text, 'Agenda\n\nThank you');
    assert.deepEqual(warnings, []);
  });

  it('leaves typed and blank documents alone', async () => {
    const typed = await c.convert('typed.pdf', await pdfOf([TYPED, 'Yes', null]), 'txt', { ocrLanguage: 'en' });
    assert.equal(typed.text, `${TYPED}\n\nYes`);
    assert.deepEqual(typed.warnings, []);
    assert.match((await c.convert('blank.pdf', await pdfOf([null, null]), 'txt')).warnings.join(), /空白/);
  });

  it('distinguishes unread pages from blanks and keeps engine and page-limit notices', () => {
    const unread = { text: '' };
    const blank = { text: '', blank: true };
    const warnings = ocrWarnings([{ text: 'one' }, unread, blank, unread, unread], 6, ['engine warning']);
    assert.equal(warnings[0], 'engine warning');
    assert.match(warnings[1], /有 3 页.*第 2、4-5 页/);
    assert.match(warnings[2], /只识别了前 5 页/);
    assert.deepEqual(ocrWarnings([{ text: 'one' }, blank], 2, []), []);
    const empty = ocrWarnings([blank, unread], 2, []);
    assert.equal(empty.length, 1);
    assert.match(empty[0], /没有识别到任何文字/);
  });

  it('flags an unread nonblank TIFF page by number without flagging white sheets', async (t) => {
    if (!hasOcr) return t.skip('No OCR engine is installed');
    const images = await Promise.all([
      `<text x="70" y="200" font-size="65" ${bold}>INVOICE 1234</text>`,
      '<rect x="5" y="15" height="40" width="400"/>',
      '',
      '<rect x="16" y="34" width="14" height="14" fill="#fefefe"/>',
    ].map(body => sharp(words(900, 440, body)).removeAlpha().png().toBuffer()));
    for (const space of ['srgb', 'grey16', 'rgb16']) {
      const tiff = await sharp(images, { join: { animated: true } }).toColourspace(space).tiff({ compression: 'lzw' }).toBuffer();
      assert.equal((await sharp(tiff).metadata()).depth, space === 'srgb' ? 'uchar' : 'ushort');
      const { text, warnings } = await c.convert('pages.tiff', tiff, 'txt', { ocrLanguage: 'en' });
      assert.match(text, /INVOICE/);
      assert.match(warnings.join(' '), /有 1 页是图片，没有识别到文字：第 2 页/, space);
    }
  });

  it('puts nothing into the file but the text, with headings in its language', async () => {
    const write = async (texts, format) => {
      const file = path.join(c.work, `out.${format}`);
      await writeOcrOutputDocument(texts.map((text, i) => ({ pageNumber: i + 1, text })), format, file, 'Some engine', 'eng');
      return format === 'docx' ? (await mammoth.extractRawText({ path: file })).value.trim() : fs.readFile(file, 'utf-8');
    };
    assert.equal(await write(['Hello world'], 'txt'), 'Hello world');
    assert.equal(await write(['Hello world'], 'md'), 'Hello world\n');
    assert.equal(await write(['Hello world'], 'docx'), 'Hello world');
    assert.equal(await write(['One', '', 'Three'], 'md'), '## Page 1\n\nOne\n\n## Page 2\n\n\n\n## Page 3\n\nThree\n');
    assert.match(await write(['合同', '附件'], 'txt'), /^--- 第 1 页 ---\n合同\n\n--- 第 2 页 ---\n附件$/);
    assert.match(await write(['お知らせ', '終わり'], 'docx'), /^1 ページ\s+お知らせ/);
  });
});
