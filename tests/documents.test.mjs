// Structure, text and form fields have to survive on the way between document formats.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import sharp from 'sharp';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

import { detectLibreOffice } from '../dist-server/server/engines/officeLocator.js';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { compressPdf, mergePdfs, splitPdf } from '../dist-server/server/engines/pdfToolboxEngine.js';
import { createConverter } from './helpers/convert.mjs';

const MARKDOWN = `# 标题

Text **bold** ~~gone~~ [链接](https://example.com/a?b=1&c=2)

![本地](pic.png) ![远程](https://x.test/a.png)

1. one
2. two
   - nested

\`\`\`js
let x = 1;
  indented();
\`\`\`

| 姓名 | Q |
|---|---|
| 张三 | 1 |
| a\\|b | 2 |
`;
const TABLE =
  '<h1>T</h1><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>x|y<br>z</td></tr><tr><td rowspan=2>r</td><td>3</td></tr><tr><td>4</td></tr></table><p>after</p>';

// Reference standard system fonts without embedding a font program or a ToUnicode map.
// Two different characters in the same position must not both render as the missing-glyph box.
it('renders distinct Chinese, Japanese and Korean glyphs from unembedded PDF fonts', async (t) => {
  const noto = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'Fonts', 'NotoSansCJK-Regular.ttc')
    : '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc';
  if (!(await fs.stat(noto).catch(() => null))) return t.skip('requires Noto Sans CJK');
  const pdf = await PDFDocument.create();
  const ctx = pdf.context;
  const samples = [
    ['STSong-Light', 'GB1', 'UniGB-UCS2-H', '中文'],
    ['HeiseiMin-W3', 'Japan1', 'UniJIS-UCS2-H', 'あか'],
    ['HYSMyeongJo-Medium', 'Korea1', 'UniKS-UCS2-H', '한글'],
  ];
  for (const [name, ordering, encoding, text] of samples) {
    const descendant = ctx.register(ctx.obj({
      Type: 'Font', Subtype: 'CIDFontType0', BaseFont: name,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of(ordering), Supplement: 1 },
      FontDescriptor: { Type: 'FontDescriptor', FontName: name, Flags: 4, FontBBox: [0, -200, 1000, 900], Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80 },
    }));
    const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: encoding, DescendantFonts: [descendant] }));
    const page = pdf.addPage([128, 64]);
    page.node.setFontDictionary(PDFName.of('F'), font);
    const commands = [...text].map((ch, i) => `BT /F 48 Tf ${8 + 64 * i} 14 Td <${ch.charCodeAt(0).toString(16)}> Tj ET`).join('\n');
    page.node.addContentStream(ctx.register(ctx.flateStream(commands)));
  }
  await withPdfDocument(await pdf.save(), async (doc) => {
    for (const [index, [name]] of samples.entries()) {
      const { png } = await doc.renderPagePng(index, 1);
      const glyph = (left) => sharp(png).extract({ left, top: 0, width: 64, height: 64 }).flatten({ background: 'white' }).greyscale().raw().toBuffer();
      const [a, b] = await Promise.all([glyph(0), glyph(64)]);
      for (const pixels of [a, b]) assert.ok(pixels.filter(v => v < 160).length > 60, `${name}: blank glyph`);
      assert.ok(a.filter((v, i) => Math.abs(v - b[i]) > 80).length > 100, `${name}: repeated placeholder`);
    }
  });
});

describe('Documents', () => {
  let converter;
  let convert;
  before(async () => {
    converter = await createConverter('docs');
    convert = converter.convert;
  });
  after(() => converter.dispose());

  describe('PDF tools', () => {
    let source;
    const pdf = (name) => path.join(converter.work, name);
    const texts = async (file) =>
      withPdfDocument(await fs.readFile(file), (doc) => Array.from({ length: doc.pageCount }, (_, i) => doc.getPageText(i)));
    const fields = async (file) => (await PDFDocument.load(await fs.readFile(file))).getForm().getFields();

    before(async () => {
      const noise = await sharp({ create: { width: 1600, height: 1200, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 30 } } })
        .jpeg({ quality: 97 })
        .toBuffer();
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const image = await doc.embedJpg(noise);
      for (const label of ['First page', 'Second page']) {
        const page = doc.addPage([595, 842]);
        page.drawText(label, { x: 50, y: 780, size: 18, font });
        page.drawImage(image, { x: 50, y: 400, width: 300, height: 200 });
        const field = doc.getForm().createTextField(label.replace(' ', '.'));
        field.setText(`value ${label}`);
        field.addToPage(page, { x: 50, y: 200, width: 200, height: 20 });
      }
      source = pdf('form.pdf');
      await fs.writeFile(source, await doc.save());
    });

    it('compresses images and leaves text selectable', async () => {
      const out = pdf('small.pdf');
      await compressPdf(source, out, {});
      assert.ok((await fs.stat(out)).size < (await fs.stat(source)).size / 2);
      const [first, second] = await texts(out);
      assert.match(first, /First page/);
      assert.match(second, /Second page/);
      assert.equal((await fields(out)).length, 2);
    });

    it('points internal links at the corresponding copy of a page, without embedding excluded pages', async () => {
      const doc = await PDFDocument.create();
      const first = doc.addPage();
      const second = doc.addPage();
      const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 60, 15], Dest: [second.ref, 'Fit'] });
      first.node.addAnnot(doc.context.register(link));
      const filePath = pdf('links.pdf');
      await fs.writeFile(filePath, await doc.save());
      const merged = pdf('copies.pdf');
      await mergePdfs([1, 2].map(() => ({ filePath, originalName: 'links.pdf' })), merged);
      const copies = await PDFDocument.load(await fs.readFile(merged));
      for (const i of [0, 2]) {
        const annotation = copies.getPage(i).node.Annots().lookup(0);
        assert.equal(annotation.lookup(PDFName.of('Dest')).get(0), copies.getPage(i + 1).ref);
      }
      const out = pdf('one.pdf');
      await splitPdf(filePath, 'links.pdf', out, { pageRange: '1', splitMode: 'extract' });
      const single = await PDFDocument.load(await fs.readFile(out));
      const pages = single.context.enumerateIndirectObjects().filter(([, obj]) => obj.get?.(PDFName.of('Type')) === PDFName.of('Page'));
      assert.equal(pages.length, 1);
    });

    it('keeps form fields when merging and splitting, even with equal names', async () => {
      const merged = pdf('merged.pdf');
      await mergePdfs([1, 2].map(() => ({ filePath: source, originalName: 'form.pdf' })), merged);
      const all = await fields(merged);
      assert.equal(all.reduce((sum, f) => sum + f.acroField.getWidgets().length, 0), 4);
      assert.ok(all.every((f) => f.getText().startsWith('value ')));

      const part = pdf('part.pdf');
      await splitPdf(source, 'form.pdf', part, { pageRange: '2', splitMode: 'extract' });
      assert.deepEqual((await fields(part)).map((f) => f.getText()), ['value Second page']);
    });
  });

  it('carries links, images, lists, code and tables from Markdown to Word', async () => {
    const dir = path.join(converter.work, 'md');
    await fs.mkdir(dir);
    await sharp({ create: { width: 60, height: 40, channels: 3, background: 'red' } }).png().toFile(path.join(dir, 'pic.png'));
    await fs.writeFile(path.join(dir, 'a.md'), MARKDOWN);
    const { outputPath, warnings } = await convert('a.md', path.join(dir, 'a.md'), 'docx');
    const { value: html } = await mammoth.convertToHtml({ path: outputPath });
    assert.match(html, /<h1>.*标题<\/h1>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(html, /href="https:\/\/example\.com\/a\?b=1&amp;c=2"/);
    assert.match(html, /<img[^>]+src="data:image\/png/);
    assert.match(html, /<ol>.*two.*<ul><li>nested/s);
    assert.match(html, /<table>.*张三.*a\|b/s);
    assert.match(html, /indented\(\);/);
    assert.match(warnings.join(), /1 张图片/, 'the image that was not fetched is mentioned');
  });

  it('writes plain text to Word exactly as it is', async () => {
    const { outputPath, bytes } = await convert('p.txt', '# not a heading\n* star\n<b>&', 'docx');
    assert.equal((await mammoth.extractRawText({ path: outputPath })).value.trim(), '# not a heading\n\n* star\n\n<b>&');
    const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml').async('string');
    assert.doesNotMatch(xml, /Heading1/);
  });

  it('keeps HTML tables as tables', async () => {
    const markdown = (await convert('t.html', TABLE, 'md')).text;
    assert.match(markdown, /\| a \| b \|\n\| --- \| --- \|/);
    assert.match(markdown, /x\\\|y<br>z/);
    const rows = (await convert('t.html', TABLE, 'txt')).text.split('\n');
    assert.ok(rows.some((row) => /^a\s+b$/.test(row.trim())));
    const { outputPath } = await convert('t.html', TABLE, 'docx');
    assert.match((await mammoth.convertToHtml({ path: outputPath })).value, /<table>.*rowspan="2"/s);
  });

  it('keeps the structure of ODT files when LibreOffice is installed', async (t) => {
    const office = await detectLibreOffice();
    if (!office.available) return t.skip('LibreOffice is not installed');
    const { outputPath } = await convert('t.html', TABLE, 'docx');
    await promisify(execFile)(office.command, ['--headless', '--convert-to', 'odt', '--outdir', converter.work, outputPath]);
    const odt = path.join(converter.work, `${path.parse(outputPath).name}.odt`);
    const { text } = await convert('t.odt', odt, 'md');
    assert.match(text, /^# T/m);
    assert.match(text, /\| --- \| --- \|/);
  });

  it('reads every subtitle time notation and says which cues it could not read', async () => {
    const vtt =
      'WEBVTT\n\nNOTE hi\n\n1\n00:01.000 --> 00:02.500 align:start\n<v Bob>Hi &amp; <i>you</i></v>\n\n01:00:03.000 --> 01:00:04.000\n<c.red>Red</c>\n\nbad --> 1\nx\n';
    const { text, warnings } = await convert('v.vtt', vtt, 'srt');
    assert.match(text, /1\r?\n00:00:01,000 --> 00:00:02,500\r?\n.*Hi & <i>you<\/i>/);
    assert.match(text, /2\r?\n01:00:03,000 --> 01:00:04,000\r?\nRed/);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /1 条字幕的时间码无法识别/);
    assert.match(warnings[1], /定位/);
  });
});
