// Pages that are pictures are read page by page, and what comes out holds the text of the pages and nothing else.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import mammoth from 'mammoth';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';

import { detectOcrCapabilities, writeOcrOutputDocument } from '../dist-server/server/engines/ocrEngine.js';
import { createConverter } from './helpers/convert.mjs';

const TYPED = 'This page was typed on a computer and has real text.';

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

  it('are read among typed pages, in their place', async (t) => {
    if (!hasOcr) return t.skip('No OCR engine is installed');
    const pdf = await pdfOf([TYPED, { scan: 'INVOICE 4711' }, null, { scan: 'RECEIPT 0815', stamp: '4' }, 'The end of it all is here.']);
    for (const target of ['txt', 'md']) {
      const { text, warnings } = await c.convert('mixed.pdf', pdf, target, { ocrLanguage: 'en' });
      assert.match(text, /typed on a computer[^]*INVOICE\s+4711[^]*RECEIPT\s+0815[^]*The end of it all/, target);
      assert.match(warnings.join(), /有 2 页是扫描的图片.*第 2、4 页/, target);
    }
  });

  it('leaves typed and blank documents alone', async () => {
    const typed = await c.convert('typed.pdf', await pdfOf([TYPED, 'Yes', null]), 'txt', { ocrLanguage: 'en' });
    assert.equal(typed.text, `${TYPED}\n\nYes`);
    assert.deepEqual(typed.warnings, []);
    assert.match((await c.convert('blank.pdf', await pdfOf([null, null]), 'txt')).warnings.join(), /空白/);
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
