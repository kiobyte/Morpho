// What a PDF holds besides its pages: layers, links by name, attachments, signatures, pictures in print colours.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { degrees, PDFArray, PDFDocument, PDFHexString, PDFName, PDFRef, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';

import { compressPdf, imagesToPdf, mergePdfs, splitPdf } from '../dist-server/server/engines/pdfToolboxEngine.js';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { createConverter } from './helpers/convert.mjs';

const N = (name) => PDFName.of(name);
const text = (value) => PDFHexString.fromText(value);

describe('Parts of a PDF', () => {
  let converter;
  before(async () => (converter = await createConverter('pdf-parts')));
  after(() => converter.dispose());

  const save = async (doc, originalName) => {
    const filePath = path.join(converter.work, originalName);
    await fs.writeFile(filePath, await doc.save());
    return { filePath, originalName };
  };
  const load = async (file) => PDFDocument.load(await fs.readFile(file));

  /** Two pages, a layer for each, of which the second is hidden, a link by name from the first to the second, and a file. */
  const plan = async (name, { hidesByDefault = false } = {}) => {
    const doc = await PDFDocument.create();
    const { context, catalog } = doc;
    const pages = [doc.addPage([200, 200]), doc.addPage([200, 200])];
    const layers = [`${name} 甲`, `${name} 乙`].map((title) => context.register(context.obj({ Type: 'OCG', Name: text(title) })));
    pages.forEach((page, i) => {
      page.node.set(N('Resources'), context.obj({ Properties: { L: layers[i] } }));
      page.node.set(N('Contents'), context.register(context.stream('/OC /L BDC 0 0 90 90 re f EMC')));
    });
    catalog.set(N('OCProperties'), context.obj({
      OCGs: layers,
      D: {
        ...(hidesByDefault ? { BaseState: 'OFF', ON: [layers[0]] } : { OFF: [layers[1]] }),
        Order: [text(name), [layers[0], layers[1]]],
      },
    }));
    const link = (extra) => context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], ...extra }));
    pages[0].node.set(N('Annots'), context.obj([link({ Dest: text('spot') }), link({ A: { S: 'GoTo', D: text('spot') } }), link({ Dest: text('nowhere') })]));
    await doc.attach(Buffer.from(`${name} notes`), 'notes.txt', { mimeType: 'text/plain' });
    await doc.flush();
    catalog.lookup(N('Names')).set(N('Dests'), context.obj({ Names: [text('spot'), [pages[1].ref, 'Fit']] }));
    return save(doc, `${name}.pdf`);
  };
  const layersOf = (doc) => {
    const properties = doc.catalog.lookup(N('OCProperties'));
    const title = (ref) => doc.context.lookup(ref).lookup(N('Name')).decodeText();
    const names = (list) => list.asArray().map((item) => (item instanceof PDFRef ? title(item) : item instanceof PDFArray ? names(item) : item.decodeText()));
    const setup = properties.lookup(N('D'));
    return { all: names(properties.lookup(N('OCGs'))), off: names(setup.lookup(N('OFF'))), order: names(setup.lookup(N('Order'))) };
  };

  it('keeps hidden layers hidden, links by name working and attached files when PDFs are joined', async () => {
    const out = path.join(converter.work, 'joined.pdf');
    await mergePdfs([await plan('一'), await plan('二', { hidesByDefault: true })], out);
    const doc = await load(out);
    assert.deepEqual(layersOf(doc), {
      all: ['一 甲', '一 乙', '二 甲', '二 乙'],
      off: ['一 乙', '二 乙'],
      order: ['一', ['一 甲', '一 乙'], '二', ['二 甲', '二 乙']],
    });

    const pages = doc.getPages();
    for (const first of [0, 2]) {
      const links = pages[first].node.lookup(N('Annots')).asArray().map((ref) => doc.context.lookup(ref));
      assert.equal(links[0].lookup(N('Dest')).get(0), pages[first + 1].ref);
      assert.equal(links[1].lookup(N('A')).lookup(N('D')).get(0), pages[first + 1].ref);
    }

    const files = doc.catalog.lookup(N('Names')).lookup(N('EmbeddedFiles')).lookup(N('Names'));
    assert.deepEqual([0, 2].map((i) => files.lookup(i).decodeText()).sort(), ['notes.txt', 'notes.txt (2)']);
  });

  it('takes along only the layers that the chosen pages have', async () => {
    const { filePath, originalName } = await plan('图');
    const out = path.join(converter.work, 'second.pdf');
    await splitPdf(filePath, originalName, out, { splitMode: 'extract', pageRange: '2' });
    assert.deepEqual(layersOf(await load(out)), { all: ['图 乙'], off: ['图 乙'], order: ['图', ['图 乙']] });
  });

  it('says that a signature does not survive changes', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    doc.context.register(doc.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3], Contents: text('x') }));
    const signed = await save(doc, '合同.pdf');
    const plain = await plan('附件');
    const out = path.join(converter.work, 'signed.pdf');
    const merged = await mergePdfs([signed, plain], out);
    assert.match(merged.warnings.join(), /^合同\.pdf带有数字签名/);
    const split = await splitPdf(signed.filePath, signed.originalName, out, { splitMode: 'burst' });
    assert.match(split.warnings.join(), /数字签名/);
    assert.equal((await splitPdf(plain.filePath, plain.originalName, out, { splitMode: 'burst' })).warnings, undefined);

    // A blank form that Adobe's free reader may fill in is signed by Adobe, not by a person
    const form = await PDFDocument.create();
    form.addPage([200, 200]);
    const rights = form.context.register(form.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3], Contents: text('x') }));
    form.catalog.set(N('Perms'), form.context.obj({ UR3: rights }));
    const blank = await save(form, '表格.pdf');
    assert.equal((await splitPdf(blank.filePath, blank.originalName, out, { splitMode: 'burst' })).warnings, undefined);
  });

  it('says which pictures it cannot make smaller', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const noise = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 60 } } })
      .toColourspace('cmyk').jpeg({ quality: 95 }).toBuffer();
    const picture = doc.context.register(doc.context.stream(noise, {
      Type: 'XObject', Subtype: 'Image', Width: 300, Height: 300, BitsPerComponent: 8, ColorSpace: 'DeviceCMYK', Filter: 'DCTDecode',
    }));
    page.node.set(N('Resources'), doc.context.obj({ XObject: { P: picture } }));
    page.node.set(N('Contents'), doc.context.register(doc.context.stream('q 200 0 0 200 0 0 cm /P Do Q')));
    const { filePath } = await save(doc, 'print.pdf');
    const out = path.join(converter.work, 'small.pdf');
    assert.match((await compressPdf(filePath, out, { preset: 'balanced' })).warnings.join(), /1 张图片用的是印刷颜色.*保持了原样/);
    assert.match((await compressPdf(filePath, out, { preset: 'balanced', grayscale: true })).warnings.join(), /没有变成黑白/);
    assert.deepEqual((await compressPdf(filePath, out, { preset: 'balanced', grayscale: true, rasterize: true })).warnings, []);
  });

  it('reads a small table line by line, also when each letter was placed on its own', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    const put = (words, x, y, size) => {
      for (const letter of words) {
        page.drawText(letter, { x, y, size, font });
        x += font.widthOfTextAtSize(letter, size);
      }
    };
    put('Sheet', 40, 780, 20);
    [['Name', 'City'], ['Anna', 'Rome'], ['Bob', 'Oslo']].forEach((row, i) => row.forEach((cell, k) => put(cell, 40 + k * 260, 740 - i * 24, 12)));
    const read = await withPdfDocument(await doc.save(), (pdf) => pdf.getPageText(0));
    assert.deepEqual(read.split(/\n+/), ['Sheet', 'Name City', 'Anna Rome', 'Bob Oslo']);
  });

  it('keeps the lines of text that is turned, where no spaces are stored', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    ['Bill of material for the pump', 'Drawn by the workshop in May'].forEach((line, i) => {
      let y = 700;
      for (const word of line.split(' ')) {
        page.drawText(word, { x: 300 - i * 20, y, size: 12, font, rotate: degrees(-90) });
        y -= font.widthOfTextAtSize(`${word} `, 12);
      }
    });
    const read = await withPdfDocument(await doc.save(), (pdf) => pdf.getPageText(0));
    assert.deepEqual(read.split(/\n+/), ['Bill of material for the pump', 'Drawn by the workshop in May']);
  });

  it('takes photos that are put together in an unusual way', async () => {
    const jpeg = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#f00' } }).jpeg().toBuffer();
    // Any part of a JPEG may have filling in front
    const filled = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xff]), jpeg.subarray(2)]);
    const files = await Promise.all([jpeg, filled].map(async (bytes, i) => {
      const filePath = path.join(converter.work, `filled-${i}.jpg`);
      await fs.writeFile(filePath, bytes);
      return { filePath, originalName: 'photo.jpg', sourceFormat: 'jpg' };
    }));
    const out = path.join(converter.work, 'filled.pdf');
    await imagesToPdf(files, out, { pageSize: 'original' }, converter.work);
    assert.equal((await load(out)).getPageCount(), 2);
    assert.match((await converter.convert('filled.jpg', filled, 'pdf')).bytes.toString('latin1'), /^%PDF/);
  });

  it('puts photos in as they are and upright, however the phone was held', async () => {
    // Red, green, blue and white in the corners, clockwise from the top left
    const corners = [[0, 0, '#f00'], [60, 0, '#0f0'], [60, 40, '#00f'], [0, 40, '#fff']];
    const layers = corners.map(([left, top, background]) => ({ input: { create: { width: 60, height: 40, channels: 3, background } }, left, top }));
    const upright = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#000' } }).composite(layers).png().toBuffer();
    // How the sensor saw it, for each note about the way the phone was held
    for (const [orientation, turn] of [[1, 0], [3, 180], [6, 270], [8, 90]]) {
      const jpeg = await sharp(await sharp(upright).rotate(turn).png().toBuffer()).withMetadata({ orientation }).jpeg({ quality: 95 }).toBuffer();
      const filePath = path.join(converter.work, `photo-${orientation}.jpg`);
      await fs.writeFile(filePath, jpeg);
      for (const pageSize of ['original', 'A4']) {
        const out = path.join(converter.work, 'photo.pdf');
        await imagesToPdf([{ filePath, originalName: 'photo.jpg', sourceFormat: 'jpg' }], out, { pageSize, margin: 0 }, converter.work);
        const bytes = await fs.readFile(out);
        const { data, width, height } = await withPdfDocument(bytes, (pdf) => pdf.renderPage(0, 1));
        const drawn = pageSize === 'original' ? [width, height] : [width, (width * 80) / 120];
        const top = (height - drawn[1]) / 2;
        const seen = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]].map(([x, y]) => {
          const at = (Math.round(top + drawn[1] * y) * width + Math.round(drawn[0] * x)) * 3;
          return [...data.subarray(at, at + 3)].map((value) => (value > 128 ? 'f' : '0')).join('');
        });
        assert.deepEqual(seen, ['f00', '0f0', '00f', 'fff'], `${pageSize}, orientation ${orientation}`);
        assert.ok(bytes.includes(jpeg.subarray(-200)), 'the picture was not encoded again');
      }
    }
  });
});
