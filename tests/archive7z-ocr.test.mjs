import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import mammoth from 'mammoth';
import { PDFDocument } from 'pdf-lib';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { sniffFileFormat } from '../dist-server/server/registry/fileSniffer.js';

async function createTextCardPng(text = 'MUTABO OFFLINE OCR 2026') {
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="240" viewBox="0 0 900 240">` +
      `<rect width="900" height="240" fill="#ffffff" />` +
      `<text x="450" y="135" text-anchor="middle" font-family="DejaVu Sans, Arial, Segoe UI, sans-serif" font-size="54" font-weight="700" fill="#111111">${text}</text>` +
      `</svg>`,
    'utf-8'
  );
  return sharp(svg).png().toBuffer();
}

async function createScannedPdfFromPng(pngBuf) {
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(pngBuf);
  const page = doc.addPage([600, 220]);
  page.drawImage(img, { x: 20, y: 30, width: 560, height: 150 });
  return Buffer.from(await doc.save());
}

describe('7-Zip (7z / RAR) Archive Engine & Offline OCR', () => {
  let workBase = '';
  let customOut = '';
  let fixtures = '';
  let handle;
  let baseUrl = '';
  const AUTH_TOKEN = 'archive7z-ocr-test-token-77889900';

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
    assert.equal(resp.status, 200, `Failed to register ${filename}`);
    const data = await resp.json();
    return data.files[0];
  }

  before(async () => {
    workBase = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-7z-ocr-'));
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

  it('sniffs 7z, RAR4, and RAR5 magic bytes accurately even with disguised extensions', async () => {
    const p7z = path.join(fixtures, 'disguised-7z.bin');
    await fs.writeFile(p7z, Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04, 0x00, 0x00]));
    const s7z = await sniffFileFormat(p7z, 'disguised-7z.bin');
    assert.equal(s7z.formatId, '7z');
    assert.equal(s7z.detection.method, 'signature');
    assert.equal(s7z.detection.extensionMismatch, true);

    const pRar4 = path.join(fixtures, 'disguised-rar4.dat');
    await fs.writeFile(pRar4, Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, 0xcf, 0x90, 0x73]));
    const sRar4 = await sniffFileFormat(pRar4, 'disguised-rar4.dat');
    assert.equal(sRar4.formatId, 'rar');
    assert.equal(sRar4.detection.method, 'signature');

    const pRar5 = path.join(fixtures, 'disguised-rar5.dat');
    await fs.writeFile(pRar5, Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00, 0x11, 0x22]));
    const sRar5 = await sniffFileFormat(pRar5, 'disguised-rar5.dat');
    assert.equal(sRar5.formatId, 'rar');
    assert.ok(sRar5.detection.detailEn.includes('RAR5'));
  });

  it('reports 7-Zip & OCR capabilities, exposes 7-Zip installer status, and runs full ZIP <-> 7Z <-> TAR.GZ / JSON roundtrips', async () => {
    const capsResp = await fetch(`${baseUrl}/api/capabilities`, { headers: authHeaders() });
    assert.equal(capsResp.status, 200);
    const caps = await capsResp.json();
    assert.equal(typeof caps.sevenZipAvailable, 'boolean');
    assert.equal(typeof caps.ocrAvailable, 'boolean');
    assert.ok(['windows-ocr', 'tesseract', 'none'].includes(caps.ocrEngine));
    assert.ok(Array.isArray(caps.ocrLanguages));

    // Installer status endpoint responds cleanly
    const stResp = await fetch(`${baseUrl}/api/engines/install-7zip/status`, { headers: authHeaders() });
    assert.equal(stResp.status, 200);
    const stData = await stResp.json();
    assert.equal(stData.status, 'idle');

    // Both Ubuntu test VM and GitHub windows-latest runner have 7-Zip available
    assert.equal(caps.sevenZipAvailable, true, 'Expected 7-Zip binary available in test/CI environment');

    // Build nested multi-file ZIP fixture
    const zip = new JSZip();
    zip.file('readme.txt', 'Mutabo 7-Zip Roundtrip Payload');
    zip.file('nested/data.json', JSON.stringify({ engine: '7-Zip', task: '1.2-D' }));
    const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
    const zipItem = await registerFixture('bundle.zip', zipBuf);

    // 1) ZIP -> 7Z
    const to7zResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: zipItem.id,
        targetFormat: '7z',
        options: { compressionLevel: 5 },
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(to7zResp.status, 200);
    const to7z = (await to7zResp.json()).result;
    assert.equal(to7z.outputFormat, '7z');
    assert.ok(existsSync(to7z.savedPath));
    const head7z = (await fs.readFile(to7z.savedPath)).subarray(0, 6);
    assert.deepEqual(Array.from(head7z), [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

    // 2) Register the generated 7z back -> verify sniffing & entry probe
    const reg7zResp = await fetch(`${baseUrl}/api/register-paths`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths: [to7z.savedPath] }),
    });
    assert.equal(reg7zResp.status, 200);
    const item7z = (await reg7zResp.json()).files[0];
    assert.equal(item7z.sourceFormat, '7z');
    assert.ok((item7z.metadata?.entries ?? 0) >= 2, `Expected >= 2 probed entries in 7z, got ${JSON.stringify(item7z.metadata)}`);

    // 3) 7Z -> ZIP roundtrip -> verify exact contents preserved
    const backZipResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: item7z.id,
        targetFormat: 'zip',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(backZipResp.status, 200);
    const backZip = (await backZipResp.json()).result;
    const loadedZip = await JSZip.loadAsync(await fs.readFile(backZip.savedPath));
    assert.equal(await loadedZip.file('readme.txt')?.async('string'), 'Mutabo 7-Zip Roundtrip Payload');
    assert.equal(
      JSON.parse(await loadedZip.file('nested/data.json')?.async('string')).task,
      '1.2-D'
    );

    // 4) 7Z -> JSON manifest
    const jsonResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: item7z.id,
        targetFormat: 'json',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(jsonResp.status, 200);
    const manifest = JSON.parse(await fs.readFile((await jsonResp.json()).result.savedPath, 'utf-8'));
    assert.equal(manifest.sourceFormat, '7z');
    assert.ok(manifest.entries.some((e) => e.name.endsWith('readme.txt')));

    // 5) 7Z -> TAR.GZ
    const tgzResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: item7z.id,
        targetFormat: 'targz',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(tgzResp.status, 200);
    const tgzHead = (await fs.readFile((await tgzResp.json()).result.savedPath)).subarray(0, 2);
    assert.deepEqual(Array.from(tgzHead), [0x1f, 0x8b]);
  });

  it('extracts text from images (TXT/MD/DOCX) and auto-detects scanned image-only PDFs via offline OCR', async () => {
    const caps = await (await fetch(`${baseUrl}/api/capabilities`, { headers: authHeaders() })).json();
    const pngBuf = await createTextCardPng('MUTABO OFFLINE OCR 2026');
    const imgItem = await registerFixture('ocr-card.png', pngBuf);

    if (!caps.ocrAvailable) {
      // Headless environment without OCR language packs (e.g., Windows Server runner without WinRT packs):
      // Verify graceful, informative error message rather than unhandled crash
      const failResp = await fetch(`${baseUrl}/api/convert`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          uploadId: imgItem.id,
          targetFormat: 'txt',
          options: { ocrLanguage: 'en' },
          outputMode: 'custom',
          customOutputDir: customOut,
        }),
      });
      assert.equal(failResp.status, 500);
      const errBody = await failResp.json();
      assert.ok(typeof errBody.error === 'string' && errBody.error.includes('OCR'));
      return;
    }

    // 1) Image -> TXT
    const txtResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: imgItem.id,
        targetFormat: 'txt',
        options: { ocrLanguage: 'en' },
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(txtResp.status, 200);
    const txtResult = (await txtResp.json()).result;
    const extractedTxt = (await fs.readFile(txtResult.savedPath, 'utf-8')).toUpperCase();
    assert.ok(extractedTxt.includes('MUTABO'), `Expected OCR TXT to contain MUTABO, got: ${extractedTxt}`);
    assert.ok(extractedTxt.includes('2026'), `Expected OCR TXT to contain 2026, got: ${extractedTxt}`);

    // 2) Image -> MD
    const mdResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: imgItem.id,
        targetFormat: 'md',
        options: { ocrLanguage: 'en' },
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(mdResp.status, 200);
    const mdContent = await fs.readFile((await mdResp.json()).result.savedPath, 'utf-8');
    assert.match(mdContent, /^MUTABO/i, 'only what is in the picture goes into the file');

    // 3) Image -> DOCX (verify real readable Word document via Mammoth)
    const docxResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: imgItem.id,
        targetFormat: 'docx',
        options: { ocrLanguage: 'en' },
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(docxResp.status, 200);
    const docxPath = (await docxResp.json()).result.savedPath;
    const docxText = (await mammoth.extractRawText({ path: docxPath })).value.toUpperCase();
    assert.ok(docxText.includes('MUTABO'), `Expected OCR DOCX to contain MUTABO, got: ${docxText}`);

    // 4) Scanned image-only PDF -> TXT (auto-detects zero text layer & invokes PDFium + Offline OCR)
    const scannedPdfBuf = await createScannedPdfFromPng(pngBuf);
    const pdfItem = await registerFixture('scanned-doc.pdf', scannedPdfBuf);
    for (const ocrMode of ['force', 'auto']) {
      const word = await fetch(`${baseUrl}/api/convert`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ uploadId: pdfItem.id, targetFormat: 'docx', options: { ocrMode, ocrLanguage: 'en' }, outputMode: 'custom', customOutputDir: customOut }),
      });
      assert.equal(word.status, 200);
      const { result } = await word.json();
      assert.match(result.warnings.join(' '), /文字.*版式/);
      assert.match((await mammoth.extractRawText({ path: result.savedPath })).value, /MUTABO/i);
    }
    const pdfOcrResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: pdfItem.id,
        targetFormat: 'txt',
        options: { ocrMode: 'auto', ocrLanguage: 'en' },
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(pdfOcrResp.status, 200);
    const pdfOcrRes = (await pdfOcrResp.json()).result;
    assert.ok(pdfOcrRes.engineUsed.includes('PDFium'), `Expected PDFium + OCR engine, got ${pdfOcrRes.engineUsed}`);
    const pdfTxt = (await fs.readFile(pdfOcrRes.savedPath, 'utf-8')).toUpperCase();
    assert.ok(pdfTxt.includes('MUTABO'), `Expected scanned PDF OCR text to contain MUTABO, got: ${pdfTxt}`);
    assert.ok(pdfTxt.includes('2026'), `Expected scanned PDF OCR text to contain 2026, got: ${pdfTxt}`);
  });
});
