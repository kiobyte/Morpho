import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { mergePdfs, splitPdf } from '../dist-server/server/engines/pdfToolboxEngine.js';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { parsePdfPageRange } from '../dist-server/shared/pdfRange.js';

async function createTextMarkerPdf(markers, pageSize = [595.28, 841.89]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of markers) {
    const page = doc.addPage(pageSize);
    page.drawText(text, {
      x: 48,
      y: pageSize[1] - 72,
      size: 18,
      font,
      color: rgb(0.1, 0.1, 0.12),
    });
  }
  return Buffer.from(await doc.save());
}

async function createHeavyScannedPdf(pageCount = 2) {
  const doc = await PDFDocument.create();
  const w = 1000;
  const h = 1400;
  for (let p = 0; p < pageCount; p++) {
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 3;
        raw[idx] = (x * 7 + y * 3 + p * 41 + ((x ^ y) & 63)) & 255;
        raw[idx + 1] = (x * 5 + y * 11 + p * 29 + ((x * y) & 31)) & 255;
        raw[idx + 2] = (x * 13 + y * 2 + p * 17) & 255;
      }
    }
    const pngBuf = await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
      .png({ compressionLevel: 1 })
      .toBuffer();
    const img = await doc.embedPng(pngBuf);
    const page = doc.addPage([595.28, 841.89]);
    page.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

const mapPages = (pdfBytes, fn) =>
  withPdfDocument(pdfBytes, (doc) => Array.from({ length: doc.pageCount }, (_, i) => fn(doc, i)));

const readPdfPagesText = (pdfBytes) => mapPages(pdfBytes, (doc, i) => doc.getPageText(i).trim());

const readPdfPageBounds = (pdfBytes) =>
  mapPages(pdfBytes, (doc, i) => {
    const { width, height } = doc.getPageSize(i);
    return { width: Math.round(width), height: Math.round(height) };
  });

const samplePdfPageCenterRgb = (pdfBytes, pageIndex) =>
  withPdfDocument(pdfBytes, (doc) => {
    const { data, width, height } = doc.renderPage(pageIndex, 0.5);
    const off = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 3;
    return [data[off], data[off + 1], data[off + 2]];
  });

describe('PDF Toolbox: Merge, Images-to-PDF, Split & Compress', () => {
  let workBase = '';
  let customOut = '';
  let fixtures = '';
  let handle;
  let baseUrl = '';
  const AUTH_TOKEN = 'pdf-toolbox-test-token-9876543210';

  const authHeaders = (extra = {}) => ({
    'X-Mutabo-Token': AUTH_TOKEN,
    ...extra,
  });

  async function registerFixture(filename, content) {
    const p = path.join(fixtures, filename);
    await fs.writeFile(p, content);
    const resp = await fetch(`${baseUrl}/api/register-paths`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths: [p] }),
    });
    assert.equal(resp.status, 200, `Failed to register fixture ${filename}`);
    const data = await resp.json();
    return data.files[0];
  }

  before(async () => {
    workBase = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-pdf-toolbox-'));
    customOut = path.join(workBase, 'custom-out');
    fixtures = path.join(workBase, 'fixtures');
    await fs.mkdir(customOut, { recursive: true });
    await fs.mkdir(fixtures, { recursive: true });

    handle = await startMutaboServer({
      projectRoot: workBase,
      port: 0,
      serveDist: false,
      authToken: AUTH_TOKEN,
    });
    baseUrl = handle.url;
  });

  after(async () => {
    if (handle) await handle.close();
    if (workBase) await fs.rm(workBase, { recursive: true, force: true }).catch(() => {});
  });

  it('parses complex 1-based page range expressions and rejects invalid bounds', () => {
    const rAll = parsePdfPageRange('', 5);
    assert.equal(rAll.ok, true);
    assert.deepEqual(rAll.value.pages, [1, 2, 3, 4, 5]);

    const rComplex = parsePdfPageRange('1-3, 5, 8-10', 10);
    assert.equal(rComplex.ok, true);
    assert.deepEqual(rComplex.value.pages, [1, 2, 3, 5, 8, 9, 10]);
    assert.deepEqual(rComplex.value.zeroBasedIndices, [0, 1, 2, 4, 7, 8, 9]);
    assert.equal(rComplex.value.segments.length, 3);

    const rCjk = parsePdfPageRange('1–2，4；6-end', 8);
    assert.equal(rCjk.ok, true);
    assert.deepEqual(rCjk.value.pages, [1, 2, 4, 6, 7, 8]);

    const rOrder = parsePdfPageRange('5, 1-3, 2-4', 6);
    assert.equal(rOrder.ok, true);
    assert.deepEqual(rOrder.value.pages, [5, 1, 2, 3, 4]);

    const rOdd = parsePdfPageRange('odd', 5);
    assert.equal(rOdd.ok, true);
    assert.deepEqual(rOdd.value.pages, [1, 3, 5]);

    const rEven = parsePdfPageRange('even', 5);
    assert.equal(rEven.ok, true);
    assert.deepEqual(rEven.value.pages, [2, 4]);

    assert.equal(parsePdfPageRange('1-99', 5).ok, false);
    assert.equal(parsePdfPageRange('0', 5).ok, false);
    assert.equal(parsePdfPageRange('5-2', 5).ok, false);
    assert.equal(parsePdfPageRange('abc', 5).ok, false);
    assert.equal(parsePdfPageRange('even', 1).ok, false);
  });

  it('merges multiple PDFs in exact requested order and supports download/preview/chain', async () => {
    const pdfA = await registerFixture('doc-a.pdf', await createTextMarkerPdf(['DOC_A_P1', 'DOC_A_P2']));
    const pdfB = await registerFixture('doc-b.pdf', await createTextMarkerPdf(['DOC_B_P1']));
    const pdfC = await registerFixture(
      'doc-c.pdf',
      await createTextMarkerPdf(['DOC_C_P1', 'DOC_C_P2', 'DOC_C_P3'])
    );

    assert.equal(pdfA.metadata?.pages, 2);
    assert.equal(pdfB.metadata?.pages, 1);
    assert.equal(pdfC.metadata?.pages, 3);

    // Order A -> B -> C (6 pages)
    const rMerge1 = await fetch(`${baseUrl}/api/pdf/merge`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadIds: [pdfA.id, pdfB.id, pdfC.id],
        outputName: 'combined-abc.pdf',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rMerge1.status, 200);
    const { result: res1 } = await rMerge1.json();
    assert.equal(res1.outputFormat, 'pdf');
    assert.equal(res1.metadata.pages, 6);
    assert.ok(existsSync(res1.savedPath));

    const texts1 = await readPdfPagesText(await fs.readFile(res1.savedPath));
    assert.deepEqual(texts1, ['DOC_A_P1', 'DOC_A_P2', 'DOC_B_P1', 'DOC_C_P1', 'DOC_C_P2', 'DOC_C_P3']);

    // Order C -> A (5 pages) — verifies strict ordering
    const rMerge2 = await fetch(`${baseUrl}/api/pdf/merge`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadIds: [pdfC.id, pdfA.id],
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rMerge2.status, 200);
    const { result: res2 } = await rMerge2.json();
    assert.equal(res2.metadata.pages, 5);
    const texts2 = await readPdfPagesText(await fs.readFile(res2.savedPath));
    assert.deepEqual(texts2, ['DOC_C_P1', 'DOC_C_P2', 'DOC_C_P3', 'DOC_A_P1', 'DOC_A_P2']);

    // Preview, download & chain endpoints work seamlessly on merged output
    const rPrev = await fetch(`${baseUrl}${res1.previewUrl}`, { headers: authHeaders() });
    assert.equal(rPrev.status, 200);
    assert.equal(rPrev.headers.get('x-content-type-options'), 'nosniff');

    const rChain = await fetch(`${baseUrl}/api/chain/${res1.jobId}`, {
      method: 'POST',
      headers: authHeaders(),
    });
    assert.equal(rChain.status, 200);
    const chained = await rChain.json();
    assert.equal(chained.file.sourceFormat, 'pdf');
    assert.equal(chained.file.metadata?.pages, 6);
  });

  it('combines multiple images (PNG/JPG/WebP/SVG) into one multi-page PDF with exact order & page sizes', async () => {
    const redPng = await sharp({
      create: { width: 320, height: 200, channels: 4, background: { r: 230, g: 30, b: 30, alpha: 1 } },
    }).png().toBuffer();
    const greenJpg = await sharp({
      create: { width: 200, height: 360, channels: 3, background: { r: 25, g: 210, b: 40 } },
    }).jpeg({ quality: 92 }).toBuffer();
    const blueWebp = await sharp({
      create: { width: 240, height: 240, channels: 4, background: { r: 30, g: 70, b: 235, alpha: 1 } },
    }).webp({ quality: 90 }).toBuffer();
    const yellowSvg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="120"><rect width="180" height="120" fill="#f5d000"/></svg>',
      'utf-8'
    );

    const fRed = await registerFixture('01-red.png', redPng);
    const fGreen = await registerFixture('02-green.jpg', greenJpg);
    const fBlue = await registerFixture('03-blue.webp', blueWebp);
    const fYellow = await registerFixture('04-yellow.svg', yellowSvg);

    // 1. A4 centered fit (4 pages, uniform A4 dimensions, exact color order)
    const rA4 = await fetch(`${baseUrl}/api/pdf/images-to-pdf`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadIds: [fRed.id, fGreen.id, fBlue.id, fYellow.id],
        pageSize: 'A4',
        quality: 88,
        outputName: 'gallery-a4.pdf',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rA4.status, 200);
    const { result: resA4 } = await rA4.json();
    assert.equal(resA4.metadata.pages, 4);
    const a4Bytes = await fs.readFile(resA4.savedPath);
    const a4Dims = await readPdfPageBounds(a4Bytes);
    assert.equal(a4Dims.length, 4);
    for (const d of a4Dims) {
      assert.ok(Math.abs(d.width - 595) <= 2 && Math.abs(d.height - 842) <= 2, `Unexpected A4 dim: ${JSON.stringify(d)}`);
    }

    // Verify exact visual page order via center pixel RGB
    const [r0, g0, b0] = await samplePdfPageCenterRgb(a4Bytes, 0);
    const [r1, g1, b1] = await samplePdfPageCenterRgb(a4Bytes, 1);
    const [r2, g2, b2] = await samplePdfPageCenterRgb(a4Bytes, 2);
    assert.ok(r0 > 180 && g0 < 80 && b0 < 80, `Page 1 should be red, got rgb(${r0},${g0},${b0})`);
    assert.ok(g1 > 160 && r1 < 80 && b1 < 80, `Page 2 should be green, got rgb(${r1},${g1},${b1})`);
    assert.ok(b2 > 180 && r2 < 80 && g2 < 120, `Page 3 should be blue, got rgb(${r2},${g2},${b2})`);

    // 2. Original dimensions mode (pages as large as the pictures at 96 pixels per inch)
    const rOrig = await fetch(`${baseUrl}/api/pdf/images-to-pdf`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadIds: [fRed.id, fGreen.id, fBlue.id],
        pageSize: 'original',
        imageEncoding: 'png',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rOrig.status, 200);
    const { result: resOrig } = await rOrig.json();
    const origDims = await readPdfPageBounds(await fs.readFile(resOrig.savedPath));
    assert.deepEqual(origDims, [
      { width: 240, height: 150 },
      { width: 150, height: 270 },
      { width: 180, height: 180 },
    ]);
  });

  it('splits PDF by page ranges into single PDF, per-page ZIP (burst), and per-range ZIP (ranges)', async () => {
    const sixPagePdf = await registerFixture(
      'handbook.pdf',
      await createTextMarkerPdf(['PAGE_1', 'PAGE_2', 'PAGE_3', 'PAGE_4', 'PAGE_5', 'PAGE_6'])
    );

    // 1. Extract selected ranges into single PDF
    const rExtract = await fetch(`${baseUrl}/api/pdf/split`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: sixPagePdf.id,
        pageRange: '1-2, 4, 6',
        splitMode: 'extract',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rExtract.status, 200);
    const { result: extRes } = await rExtract.json();
    assert.equal(extRes.outputFormat, 'pdf');
    assert.equal(extRes.metadata.pages, 4);
    assert.deepEqual(await readPdfPagesText(await fs.readFile(extRes.savedPath)), ['PAGE_1', 'PAGE_2', 'PAGE_4', 'PAGE_6']);

    // 2. Burst selected pages into individual PDFs packed in ZIP
    const rBurst = await fetch(`${baseUrl}/api/pdf/split`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: sixPagePdf.id,
        pageRange: '2, 5-6',
        splitMode: 'burst',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rBurst.status, 200);
    const { result: burstRes } = await rBurst.json();
    assert.equal(burstRes.outputFormat, 'zip');
    assert.equal(burstRes.archiveEntries.length, 3);

    const burstZip = await JSZip.loadAsync(await fs.readFile(burstRes.savedPath));
    const burstNames = Object.keys(burstZip.files).sort();
    assert.equal(burstNames.length, 3);
    assert.deepEqual(await readPdfPagesText(await burstZip.file(burstNames[0]).async('nodebuffer')), ['PAGE_2']);
    assert.deepEqual(await readPdfPagesText(await burstZip.file(burstNames[1]).async('nodebuffer')), ['PAGE_5']);
    assert.deepEqual(await readPdfPagesText(await burstZip.file(burstNames[2]).async('nodebuffer')), ['PAGE_6']);

    // 3. Ranges mode: each comma-separated range becomes its own PDF in ZIP
    const rRanges = await fetch(`${baseUrl}/api/pdf/split`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: sixPagePdf.id,
        pageRange: '1-2, 4-6',
        splitMode: 'ranges',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rRanges.status, 200);
    const { result: rangesRes } = await rRanges.json();
    assert.equal(rangesRes.outputFormat, 'zip');
    assert.equal(rangesRes.archiveEntries.length, 2);

    const rangesZip = await JSZip.loadAsync(await fs.readFile(rangesRes.savedPath));
    const rangeNames = Object.keys(rangesZip.files).sort();
    assert.deepEqual(await readPdfPagesText(await rangesZip.file(rangeNames[0]).async('nodebuffer')), ['PAGE_1', 'PAGE_2']);
    assert.deepEqual(
      await readPdfPagesText(await rangesZip.file(rangeNames[1]).async('nodebuffer')),
      ['PAGE_4', 'PAGE_5', 'PAGE_6']
    );

    // 4. Unified /api/convert pdf -> pdf with pdfOperation='split' also works
    const rConvSplit = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: sixPagePdf.id,
        targetFormat: 'pdf',
        options: { pdfOperation: 'split', pdfPageRange: '3, 5', pdfSplitMode: 'extract' },
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rConvSplit.status, 200);
    const { result: convSplitRes } = await rConvSplit.json();
    assert.deepEqual(await readPdfPagesText(await fs.readFile(convSplitRes.savedPath)), ['PAGE_3', 'PAGE_5']);
  });

  it('compresses large scanned PDFs significantly while preserving page count & dimensions, and avoids bloating text PDFs', async () => {
    const heavyPdf = await registerFixture('scanned-heavy.pdf', await createHeavyScannedPdf(2));
    assert.ok(heavyPdf.size > 500_000, `Expected heavy scanned PDF > 500KB, got ${heavyPdf.size}`);

    // 1. Compact DPI/Quality compression -> measurable substantial size reduction
    const rComp = await fetch(`${baseUrl}/api/pdf/compress`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: heavyPdf.id,
        preset: 'screen',
        dpi: 110,
        quality: 58,
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rComp.status, 200);
    const { result: compRes } = await rComp.json();
    assert.equal(compRes.outputFormat, 'pdf');
    assert.equal(compRes.metadata.pages, 2);
    assert.ok(
      compRes.outputSize < heavyPdf.size * 0.5,
      `Expected >50% compression on scanned PDF: orig=${heavyPdf.size}, out=${compRes.outputSize}`
    );
    assert.ok(compRes.sizeDeltaPercent < -50);

    const compDims = await readPdfPageBounds(await fs.readFile(compRes.savedPath));
    assert.equal(compDims.length, 2);
    assert.ok(Math.abs(compDims[0].width - 595) <= 2 && Math.abs(compDims[0].height - 842) <= 2);

    // 2. Grayscale compression mode
    const rGray = await fetch(`${baseUrl}/api/pdf/compress`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: heavyPdf.id,
        dpi: 96,
        quality: 55,
        grayscale: true,
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rGray.status, 200);
    const { result: grayRes } = await rGray.json();
    assert.equal(grayRes.metadata.pages, 2);
    assert.ok(grayRes.outputSize < heavyPdf.size * 0.4, `Expected grayscale compressed PDF much smaller than original`);

    // 3. Smart lossless protection on tiny vector text PDF (must not bloat)
    const tinyTextPdf = await registerFixture('tiny-text.pdf', await createTextMarkerPdf(['Hello Mutabo Vector PDF']));
    const rTiny = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: tinyTextPdf.id,
        targetFormat: 'pdf',
        options: { pdfOperation: 'compress', pdfCompressPreset: 'balanced' },
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rTiny.status, 200);
    const { result: tinyRes } = await rTiny.json();
    assert.equal(tinyRes.metadata.pages, 1);
    assert.ok(
      tinyRes.outputSize <= tinyTextPdf.size + 1024,
      `Vector PDF bloated unexpectedly: orig=${tinyTextPdf.size}, out=${tinyRes.outputSize}`
    );
  });

  it('enforces security boundaries, input validation, and concurrent execution safety on /api/pdf/* routes', async () => {
    const pdfA = await registerFixture('sec-a.pdf', await createTextMarkerPdf(['SEC_A']));
    const pdfB = await registerFixture('sec-b.pdf', await createTextMarkerPdf(['SEC_B']));
    const txtFile = await registerFixture('note.txt', Buffer.from('not a pdf', 'utf-8'));

    // 1. Missing token -> 401
    const rUnauth = await fetch(`${baseUrl}/api/pdf/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadIds: [pdfA.id, pdfB.id] }),
    });
    assert.equal(rUnauth.status, 401);

    // 2. External Origin -> 403
    const rCors = await fetch(`${baseUrl}/api/pdf/compress`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json', Origin: 'https://evil.example.com' }),
      body: JSON.stringify({ uploadId: pdfA.id }),
    });
    assert.equal(rCors.status, 403);

    // 3. Path traversal in jobId -> 400
    const rTrav = await fetch(`${baseUrl}/api/pdf/merge`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadIds: [pdfA.id, pdfB.id],
        jobId: '../escaped-pdf',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rTrav.status, 400);

    // 4. Semantic HTTP 400 for wrong input formats / insufficient files / invalid page range
    const rTooFew = await fetch(`${baseUrl}/api/pdf/merge`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ uploadIds: [pdfA.id], outputMode: 'custom', customOutputDir: customOut }),
    });
    assert.equal(rTooFew.status, 400);

    const rWrongType = await fetch(`${baseUrl}/api/pdf/merge`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ uploadIds: [pdfA.id, txtFile.id], outputMode: 'custom', customOutputDir: customOut }),
    });
    assert.equal(rWrongType.status, 400);

    const rBadImg = await fetch(`${baseUrl}/api/pdf/images-to-pdf`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ uploadIds: [txtFile.id], outputMode: 'custom', customOutputDir: customOut }),
    });
    assert.equal(rBadImg.status, 400);

    const rBadRange = await fetch(`${baseUrl}/api/pdf/split`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: pdfA.id,
        pageRange: '1-9',
        splitMode: 'extract',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rBadRange.status, 400);

    // 5. Concurrent PDF toolbox operations survive cleanly with zero temp-file race
    const concurrent = await Promise.all([
      fetch(`${baseUrl}/api/pdf/merge`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ uploadIds: [pdfA.id, pdfB.id], outputMode: 'custom', customOutputDir: customOut }),
      }),
      fetch(`${baseUrl}/api/pdf/merge`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ uploadIds: [pdfB.id, pdfA.id], outputMode: 'custom', customOutputDir: customOut }),
      }),
      fetch(`${baseUrl}/api/pdf/compress`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ uploadId: pdfA.id, outputMode: 'custom', customOutputDir: customOut }),
      }),
    ]);
    assert.ok(concurrent.every((r) => r.status === 200));
  });
});

const N = (name) => PDFName.of(name);

/**
 * A form with one field of every kind per page: a field that is its own widget, one deep in a tree that covers the whole
 * document, and one that shows on every page. `change` can add to it, or damage it.
 */
async function createFormPdf(pageCount, change) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const pages = Array.from({ length: pageCount }, () => doc.addPage([300, 300]));
  const annots = pages.map(() => []);
  const widget = (page, entries) => {
    const ref = context.register(
      context.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [10, 10, 90, 30], P: pages[page].ref, ...entries })
    );
    annots[page].push(ref);
    return ref;
  };
  const group = (entries, makeKids) => {
    const ref = context.nextRef();
    context.assign(ref, context.obj({ ...entries, Kids: makeKids(ref) }));
    return ref;
  };
  const text = (value) => PDFString.of(value);

  const fields = pages.map((_, i) => widget(i, { FT: 'Tx', T: text(`own${i}`), V: text(`value ${i}`), Q: 2 }));
  fields.push(
    group({ T: text('root'), FT: 'Tx', DA: text('/Helv 9 Tf 0 g') }, (root) =>
      pages.map((_, i) =>
        group({ T: text(`page${i}`), Parent: root }, (parent) => [widget(i, { T: text('deep'), V: text(`deep ${i}`), Parent: parent })])
      )
    ),
    group({ T: text('everywhere'), FT: 'Tx', V: text('Ada') }, (parent) => pages.map((_, i) => widget(i, { Parent: parent }))),
    context.register(context.obj({ T: text('signature'), FT: 'Sig' }))
  );
  change?.({ context, fields, annots, widget, group, text });
  pages.forEach((page, i) => page.node.set(N('Annots'), context.obj(annots[i])));
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
  const form = { Fields: fields, DA: text('/Helv 0 Tf 0 g'), Q: 1, DR: { Font: { Helv: font } }, NeedAppearances: true };
  doc.catalog.set(N('AcroForm'), context.register(context.obj(form)));
  return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}

/** Every widget the form of a PDF leads to: full name, value, text style, alignment, and the pages it is on. */
async function readForm(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages().map((page) => page.node.Annots()?.asArray() ?? []);
  const form = doc.catalog.lookup(N('AcroForm'), PDFDict);
  const found = [];
  const visit = (ref, name, inherited, depth) => {
    const field = doc.context.lookup(ref, PDFDict);
    if (depth > 5) return;
    const read = (key) => field.lookup(N(key)) ?? inherited[key];
    const here = Object.fromEntries(['V', 'DA', 'Q'].map((key) => [key, read(key)]));
    const full = [name, field.lookup(N('T'))?.decodeText()].filter(Boolean).join('.');
    const kids = field.lookup(N('Kids'));
    if (kids instanceof PDFArray) kids.asArray().forEach((kid) => visit(kid, full, here, depth + 1));
    else found.push([full, here.V.decodeText(), here.DA.decodeText(), here.Q.asNumber(), pages.flatMap((p, i) => (p.includes(ref) ? [i] : []))]);
  };
  form.lookup(N('Fields'), PDFArray).asArray().forEach((ref) => visit(ref, '', {}, 0));
  return { doc, form, found };
}

describe('Splitting fillable PDFs', () => {
  const PAGES = 40;
  let dir = '';
  const split = async (bytes, options, onProgress, signal) => {
    const [source, output] = [path.join(dir, 'form.pdf'), path.join(dir, 'out')];
    await fs.writeFile(source, bytes);
    await splitPdf(source, 'form.pdf', output, options, onProgress, signal);
    const result = await fs.readFile(output);
    if (options.splitMode === 'extract') return [result];
    const zip = await JSZip.loadAsync(result);
    return Promise.all(Object.keys(zip.files).sort().map((name) => zip.file(name).async('nodebuffer')));
  };
  /** The fields createFormPdf puts on source page `i`, as they should be on page `at` of a new PDF. */
  const own = (i, at = 0) => [`own${i}`, `value ${i}`, '/Helv 0 Tf 0 g', 2, [at]];
  const deep = (i, at = 0) => [`root.page${i}.deep`, `deep ${i}`, '/Helv 9 Tf 0 g', 1, [at]];
  const everywhere = (at = 0) => ['everywhere', 'Ada', '/Helv 0 Tf 0 g', 1, [at]];

  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-split-form-'));
  });
  after(() => fs.rm(dir, { recursive: true, force: true }));

  it('gives every page its own fields without copying those of all the others', async () => {
    const singles = await split(await createFormPdf(PAGES), { splitMode: 'burst' });
    assert.equal(singles.length, PAGES);
    for (const [i, single] of singles.entries()) {
      const { doc, form, found } = await readForm(single);
      assert.deepEqual(found, [own(i), deep(i), everywhere()]);
      assert.equal(String(form.lookup(N('NeedAppearances'))), 'true');
      assert.ok(form.lookup(N('DR'), PDFDict).lookup(N('Font'), PDFDict).lookup(N('Helv'), PDFDict));
      // Numbers are also used up by objects that were copied and then thrown away again
      assert.ok(doc.context.largestObjectNumber < 30, `page ${i + 1} took ${doc.context.largestObjectNumber} objects`);
    }
  });

  it('keeps the widgets of all chosen pages when extracting pages or ranges', async () => {
    const bytes = await createFormPdf(6);
    const [extracted] = await split(bytes, { splitMode: 'extract', pageRange: '5, 2' });
    const expected = [own(1, 1), own(4), deep(1, 1), deep(4), everywhere(1), everywhere()];
    assert.deepEqual((await readForm(extracted)).found, expected);

    const parts = await split(bytes, { splitMode: 'ranges', pageRange: '1-2, 2, 1-6' });
    assert.deepEqual((await readForm(parts[0])).found, [own(0), own(1, 1), deep(0), deep(1, 1), everywhere(), everywhere(1)]);
    assert.deepEqual((await readForm(parts[1])).found, [own(1), deep(1), everywhere()]);
    assert.equal((await readForm(parts[2])).found.length, 18);

    const [source, output] = [path.join(dir, 'form.pdf'), path.join(dir, 'merged.pdf')];
    const input = { filePath: source, originalName: 'form.pdf' };
    await mergePdfs([input, input], output);
    const names = (await readForm(await fs.readFile(output))).found.map(([name]) => name);
    assert.equal(names.length, 36);
    assert.ok(['own0', 'own0_2', 'root.page3.deep', 'root_2.page3.deep', 'everywhere_2'].every((name) => names.includes(name)));
  });

  it('splits forms with a damaged field tree', async () => {
    const bytes = await createFormPdf(3, ({ context, fields, annots, widget, group, text }) => {
      const V = text('x');
      fields.push(context.nextRef(), group({ T: text('gaps') }, (Parent) => [context.nextRef(), widget(1, { V, Parent })]));
      annots[1].push(context.nextRef());
      fields.push(group({ T: text('loop') }, (Parent) => [widget(2, { V, Parent }), Parent]));
      const shared = widget(0, { T: text('shared'), V });
      fields.push(shared, group({ T: text('second') }, (Parent) => [shared, widget(2, { T: text('other'), V, Parent })]));
    });
    const singles = await split(bytes, { splitMode: 'burst' });
    const names = await Promise.all(singles.map(async (single) => (await readForm(single)).found.map(([name]) => name)));
    assert.deepEqual(names, [
      ['own0', 'root.page0.deep', 'everywhere', 'shared', 'second.shared'],
      ['own1', 'root.page1.deep', 'everywhere', 'gaps'],
      ['own2', 'root.page2.deep', 'everywhere', 'loop', 'second.other'],
    ]);
  });

  for (const splitMode of ['burst', 'ranges', 'extract']) {
    it(`can be cancelled while it runs (${splitMode})`, async () => {
      const pageRange = splitMode === 'ranges' ? Array.from({ length: PAGES }, (_, i) => i + 1).join(',') : undefined;
      const controller = new AbortController();
      let steps = 0;
      // The request to cancel can only arrive when the split lets go of the event loop
      const onProgress = (percent) => {
        if (percent > 12 && steps++ === 0) setImmediate(() => controller.abort());
      };
      await assert.rejects(split(await createFormPdf(PAGES), { splitMode, pageRange }, onProgress, controller.signal), {
        name: 'ConversionCancelledError',
      });
      assert.ok(steps < 5, `went on for ${steps} steps`);
    });
  }
});
