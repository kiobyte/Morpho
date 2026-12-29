import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

const { startMutaboServer } = await import('../dist-server/server/createApp.js');
const { sniffFileFormat } = await import('../dist-server/server/registry/fileSniffer.js');

async function makeSamplePngBuffer(width = 640, height = 400, seedColor = { r: 28, g: 98, b: 224 }) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      raw[idx] = (seedColor.r + Math.floor((x * 160) / width) + ((x ^ y) & 31)) & 255;
      raw[idx + 1] = (seedColor.g + Math.floor((y * 140) / height)) & 255;
      raw[idx + 2] = (seedColor.b + ((x * 3 + y * 5) & 63)) & 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function makeSimplePdfBuffer(pageCount = 1) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([400, 300]);
    page.drawText(`Mutabo v2 Test Page ${i + 1}`, { x: 40, y: 150, size: 18 });
  }
  return Buffer.from(await doc.save());
}

async function uploadBuffer(baseUrl, token, buf, filename, mimeType) {
  const form = new FormData();
  form.append('files', new Blob([buf], { type: mimeType }), filename);
  const res = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    headers: { 'X-Mutabo-Token': token },
    body: form,
  });
  assert.equal(res.status, 200, `Upload failed for ${filename}`);
  const data = await res.json();
  return data.files[0];
}

async function waitForFileMatch(dir, predicate, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const entries = await fs.readdir(dir);
      const match = entries.find(predicate);
      if (match) {
        const full = path.join(dir, match);
        const st = await fs.stat(full);
        if (st.size > 0) return full;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

test('Watch Folder: auth guard, preset binding, persistence across restart, live auto-convert & anti-loop', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-watch-'));
  const userDataDir = path.join(tmpDir, 'userdata');
  const watchDir = path.join(tmpDir, 'watch-in');
  const outputDir = path.join(tmpDir, 'watch-out');
  await fs.mkdir(watchDir, { recursive: true });
  await fs.mkdir(outputDir, { recursive: true });

  const token = 'watch-secret-token';
  let handle = await startMutaboServer({
    projectRoot: PROJECT_ROOT,
    port: 0,
    serveDist: false,
    authToken: token,
    userDataDir,
  });

  try {
    // 1. Auth guard (401 without token)
    const unauth = await fetch(`${handle.url}/api/watch/rules`);
    assert.equal(unauth.status, 401);

    // 2. Reject invalid watch directory
    const badRes = await fetch(`${handle.url}/api/watch/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        name: 'Invalid Dir',
        watchDir: path.join(tmpDir, 'does-not-exist'),
        targetFormat: 'webp',
      }),
    });
    assert.equal(badRes.status, 400);

    // 3. Create a User Preset (WebP <= 100KB + custom naming template)
    const presetRes = await fetch(`${handle.url}/api/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        name: 'Watch WebP Slim',
        sourceCategories: ['image'],
        targetFormat: 'webp',
        options: { quality: 82, targetSizeKB: 100 },
        namingTemplate: '{name}_watched',
        pinToQuickOverlay: true,
      }),
    });
    assert.equal(presetRes.status, 201);
    const { preset } = await presetRes.json();

    // 4. Create Watch Rule bound to the preset
    const createRes = await fetch(`${handle.url}/api/watch/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        name: 'Auto Slim Screenshots',
        watchDir,
        outputDir,
        filterMode: 'category',
        categories: ['image'],
        presetId: preset.id,
      }),
    });
    assert.equal(createRes.status, 201);
    const { rule } = await createRes.json();
    assert.equal(rule.targetFormat, 'webp');
    assert.equal(rule.presetId, preset.id);
    assert.equal(rule.namingTemplate, '{name}_watched');

    // 5. Verify persistence across server restart
    await handle.close();
    handle = await startMutaboServer({
      projectRoot: PROJECT_ROOT,
      port: 0,
      serveDist: false,
      authToken: token,
      userDataDir,
    });

    const listAfterRestart = await fetch(`${handle.url}/api/watch/rules`, {
      headers: { 'X-Mutabo-Token': token },
    }).then((r) => r.json());
    assert.equal(listAfterRestart.rules.length, 1);
    assert.equal(listAfterRestart.rules[0].id, rule.id);

    // 6. Drop a brand-new PNG into watchDir -> expect automatic background conversion into outputDir!
    const pngBuf = await makeSamplePngBuffer(500, 340);
    await fs.writeFile(path.join(watchDir, 'shot-01.png'), pngBuf);

    const convertedFile = await waitForFileMatch(
      outputDir,
      (name) => name.includes('shot-01_watched') && name.endsWith('.webp'),
      12000
    );
    assert.ok(convertedFile, 'Watch Folder should automatically convert dropped PNG to WebP');

    const meta = await sharp(await fs.readFile(convertedFile)).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 500);
    const statOut = await fs.stat(convertedFile);
    assert.ok(statOut.size <= 102 * 1024, `Expected output <= 102KB, got ${statOut.size}`);

    // 7. Anti-loop verification: wait briefly and verify file was converted exactly once (not duplicated!)
    await new Promise((r) => setTimeout(r, 1200));
    const outFiles = await fs.readdir(outputDir);
    assert.equal(outFiles.length, 1, `Expected 1 output without infinite loop, got ${outFiles.join(', ')}`);

    // 8. Manual scan endpoint works cleanly
    const scanRes = await fetch(`${handle.url}/api/watch/rules/${rule.id}/scan`, {
      method: 'POST',
      headers: { 'X-Mutabo-Token': token },
    });
    assert.equal(scanRes.status, 200);
    const scanData = await scanRes.json();
    assert.ok(Array.isArray(scanData.events));

    // 9. Delete rule
    const delRes = await fetch(`${handle.url}/api/watch/rules/${rule.id}`, {
      method: 'DELETE',
      headers: { 'X-Mutabo-Token': token },
    });
    assert.equal(delRes.status, 200);
  } finally {
    await handle.close();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 }).catch(() => {});
  }
});

test('Visual Multi-Step Pipeline: CRUD + 3-step E-Commerce (Crop+Watermark -> WebP<=120KB -> ZIP) & PDF Flow', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-pipe-'));
  const userDataDir = path.join(tmpDir, 'userdata');
  const outDir = path.join(tmpDir, 'out');
  await fs.mkdir(outDir, { recursive: true });

  const token = 'pipe-secret-token';
  const handle = await startMutaboServer({
    projectRoot: PROJECT_ROOT,
    port: 0,
    serveDist: false,
    authToken: token,
    userDataDir,
  });

  try {
    // 1. GET /api/pipelines exposes built-in templates
    const listRes = await fetch(`${handle.url}/api/pipelines`, {
      headers: { 'X-Mutabo-Token': token },
    });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.ok(listData.templates.length >= 5, 'Should include at least 5 built-in pipeline templates');

    // 2. CRUD: create & verify saved custom pipeline
    const createRes = await fetch(`${handle.url}/api/pipelines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        name: 'My Custom E-Commerce Flow',
        steps: [
          {
            id: 's1',
            type: 'image-transform',
            enabled: true,
            options: { cropAspect: '1:1', watermarkText: 'MUTABO v2', stripMetadata: true },
          },
          {
            id: 's2',
            type: 'image-convert',
            enabled: true,
            targetFormat: 'webp',
            options: { quality: 86, targetSizeKB: 120 },
          },
          {
            id: 's3',
            type: 'archive-pack',
            enabled: true,
            archiveFormat: 'zip',
            archiveName: 'ecom-pack',
          },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const { pipeline } = await createRes.json();
    assert.equal(pipeline.steps.length, 3);

    // 3. Upload 2 rectangular PNGs
    const up1 = await uploadBuffer(
      handle.url,
      token,
      await makeSamplePngBuffer(640, 400, { r: 220, g: 60, b: 40 }),
      'product-a.png',
      'image/png'
    );
    const up2 = await uploadBuffer(
      handle.url,
      token,
      await makeSamplePngBuffer(500, 700, { r: 30, g: 150, b: 90 }),
      'product-b.png',
      'image/png'
    );

    // 4. Execute 3-step E-Commerce pipeline (Crop 1:1 + Watermark -> WebP <=120KB -> ZIP)
    const runRes = await fetch(`${handle.url}/api/pipelines/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        uploadIds: [up1.id, up2.id],
        steps: pipeline.steps,
        pipelineName: pipeline.name,
        outputMode: 'custom',
        customOutputDir: outDir,
      }),
    });
    assert.equal(runRes.status, 200);
    const { run } = await runRes.json();
    assert.equal(run.stepSummaries.length, 3);
    assert.equal(run.outputs.length, 1);
    assert.equal(run.outputs[0].outputFormat, 'zip');
    assert.ok(run.outputs[0].savedPath.startsWith(outDir), 'Output must save to isolated customOutputDir');

    // Download & verify ZIP contains 2 square WebP images under target KB budget!
    const dlRes = await fetch(`${handle.url}${run.outputs[0].downloadUrl}`, {
      headers: { 'X-Mutabo-Token': token },
    });
    assert.equal(dlRes.status, 200);
    const zip = await JSZip.loadAsync(Buffer.from(await dlRes.arrayBuffer()));
    const zipNames = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    assert.equal(zipNames.length, 2, `Expected 2 webp files inside ZIP, got ${zipNames.join(', ')}`);
    for (const name of zipNames) {
      assert.ok(name.endsWith('.webp'), `Expected .webp inside ZIP, got ${name}`);
      const imgBuf = await zip.files[name].async('nodebuffer');
      const m = await sharp(imgBuf).metadata();
      assert.equal(m.format, 'webp');
      assert.equal(m.width, m.height, `Expected 1:1 square crop for ${name}, got ${m.width}x${m.height}`);
      assert.ok(imgBuf.length <= 125 * 1024, `Expected <=125KB, got ${imgBuf.length}`);
    }

    // 5. Execute 3-step PDF Pipeline (Grayscale -> Images-to-PDF -> PDF Compress)
    const pdfRunRes = await fetch(`${handle.url}/api/pipelines/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        uploadIds: [up1.id, up2.id],
        steps: [
          { id: 'p1', type: 'image-transform', enabled: true, options: { grayscale: true } },
          { id: 'p2', type: 'images-to-pdf', enabled: true, pdfPageSize: 'A4', pdfImageEncoding: 'jpeg', pdfImageQuality: 84 },
          { id: 'p3', type: 'pdf-compress', enabled: true, options: { pdfCompressPreset: 'balanced' } },
        ],
        pipelineName: 'Scan to Slim PDF',
        outputMode: 'custom',
        customOutputDir: outDir,
      }),
    });
    assert.equal(pdfRunRes.status, 200);
    const { run: pdfRun } = await pdfRunRes.json();
    assert.equal(pdfRun.outputs.length, 1);
    assert.equal(pdfRun.outputs[0].outputFormat, 'pdf');

    const pdfBytes = await fs.readFile(pdfRun.outputs[0].savedPath);
    const parsedPdf = await PDFDocument.load(pdfBytes);
    assert.equal(parsedPdf.getPageCount(), 2, 'Images-to-PDF + Compress pipeline must produce a 2-page PDF');
  } finally {
    await handle.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Office Sniffer (PPTX / ODT / DOC / RTF) & Native RTF Conversion without LibreOffice', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-office-'));
  const userDataDir = path.join(tmpDir, 'userdata');
  const outDir = path.join(tmpDir, 'out');
  await fs.mkdir(outDir, { recursive: true });

  const token = 'office-token';
  const handle = await startMutaboServer({
    projectRoot: PROJECT_ROOT,
    port: 0,
    serveDist: false,
    authToken: token,
    userDataDir,
  });

  try {
    // 1. Capabilities check
    const caps = await fetch(`${handle.url}/api/capabilities`, {
      headers: { 'X-Mutabo-Token': token },
    }).then((r) => r.json());
    assert.equal(typeof caps.libreOfficeAvailable, 'boolean');
    assert.ok(caps.totalFormats >= 72, `Expected >=72 formats, got ${caps.totalFormats}`);

    // 2. Binary container sniffing for PPTX, ODT, OLE2 DOC, and RTF (even with misleading .bin extension!)
    const pptxZip = new JSZip();
    pptxZip.file('ppt/presentation.xml', '<p:presentation/>');
    const pptxPath = path.join(tmpDir, 'deck.bin');
    await fs.writeFile(pptxPath, await pptxZip.generateAsync({ type: 'nodebuffer' }));
    assert.equal((await sniffFileFormat(pptxPath, 'deck.bin')).formatId, 'pptx');

    const odtZip = new JSZip();
    odtZip.file('mimetype', 'application/vnd.oasis.opendocument.text');
    odtZip.file('content.xml', '<office:document-content/>');
    const odtPath = path.join(tmpDir, 'notes.bin');
    await fs.writeFile(odtPath, await odtZip.generateAsync({ type: 'nodebuffer' }));
    assert.equal((await sniffFileFormat(odtPath, 'notes.bin')).formatId, 'odt');

    const docPath = path.join(tmpDir, 'legacy.doc');
    const compound = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(compound, 'WordDocument', Buffer.alloc(5000, 1));
    await fs.writeFile(docPath, XLSX.CFB.write(compound, { type: 'buffer' }));
    assert.equal((await sniffFileFormat(docPath, 'legacy.doc')).formatId, 'doc');
    await fs.writeFile(docPath, (await fs.readFile(docPath)).subarray(0, 10));
    await assert.rejects(sniffFileFormat(docPath, 'legacy.doc'), /损坏/, 'only the first bytes of a document');

    const rtfContent = '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}\\f0\\fs24 Mutabo Native RTF Engine\\par Hello World 2026!}';
    const rtfPath = path.join(tmpDir, 'memo.rtf');
    await fs.writeFile(rtfPath, rtfContent, 'utf-8');
    assert.equal((await sniffFileFormat(rtfPath, 'memo.rtf')).formatId, 'rtf');

    // 3. Real RTF -> TXT & RTF -> PDF & RTF -> DOCX conversions (works 100% natively without LibreOffice!)
    const uploadedRtf = await uploadBuffer(
      handle.url,
      token,
      Buffer.from(rtfContent, 'utf-8'),
      'memo.rtf',
      'application/rtf'
    );
    assert.equal(uploadedRtf.sourceFormat, 'rtf');

    const txtRes = await fetch(`${handle.url}/api/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        uploadId: uploadedRtf.id,
        targetFormat: 'txt',
        outputMode: 'custom',
        customOutputDir: outDir,
      }),
    });
    assert.equal(txtRes.status, 200);
    const { result: txtResult } = await txtRes.json();
    const extractedTxt = await fs.readFile(txtResult.savedPath, 'utf-8');
    assert.ok(extractedTxt.includes('Mutabo Native RTF Engine'), `Unexpected RTF txt: ${extractedTxt}`);
    assert.ok(extractedTxt.includes('Hello World 2026!'));

    const pdfRes = await fetch(`${handle.url}/api/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mutabo-Token': token },
      body: JSON.stringify({
        uploadId: uploadedRtf.id,
        targetFormat: 'pdf',
        outputMode: 'custom',
        customOutputDir: outDir,
      }),
    });
    assert.equal(pdfRes.status, 200);
    const { result: pdfResult } = await pdfRes.json();
    const rtfPdfBytes = await fs.readFile(pdfResult.savedPath);
    assert.equal(rtfPdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
  } finally {
    await handle.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Standalone mutabo-cli: --force cannot overwrite a ZIP inferred from a requested CSV', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-cli-zip-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'source.json');
  const zip = path.join(dir, 'sales.zip');
  const args = [path.join(PROJECT_ROOT, 'dist-server', 'cli', 'mutabo.js'), 'convert', input, '-o', path.join(dir, 'sales.csv'), '--force'];
  await fs.writeFile(input, JSON.stringify({ daily: [{ day: 1, total: 12 }], weekly: [{ week: 5, total: 42 }] }));
  await fs.writeFile(zip, 'keep this');
  await assert.rejects(execFileAsync(process.execPath, args), /already exists: .*sales\.zip/);
  assert.equal(await fs.readFile(zip, 'utf8'), 'keep this');
  await fs.unlink(zip);
  await execFileAsync(process.execPath, args);
  assert.equal((await fs.readFile(zip)).subarray(0, 2).toString(), 'PK');
});

test('Standalone mutabo-cli: formats, info, image convert (crop+target-kb+watermark), and pdf merge', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-cli-'));
  const cliScript = path.join(PROJECT_ROOT, 'dist-server', 'cli', 'mutabo.js');

  try {
    // 1. mutabo formats --json
    const fmtOut = await execFileAsync(process.execPath, [cliScript, 'formats', '--json'], {
      cwd: PROJECT_ROOT,
    });
    const formatsJson = JSON.parse(fmtOut.stdout);
    assert.ok(formatsJson.total >= 72);

    // 2. mutabo info <png> --json
    const srcPng = path.join(tmpDir, 'cli-src.png');
    await fs.writeFile(srcPng, await makeSamplePngBuffer(600, 360));
    const infoOut = await execFileAsync(process.execPath, [cliScript, 'info', srcPng, '--json'], {
      cwd: PROJECT_ROOT,
    });
    const infoJson = JSON.parse(infoOut.stdout);
    assert.equal(infoJson.format, 'png');
    assert.equal(infoJson.metadata.width, 600);
    assert.ok(infoJson.targets.includes('svg'));
    assert.ok(infoJson.targets.includes('webp'));
    const infoText = await execFileAsync(process.execPath, [cliScript, 'info', srcPng]);
    assert.ok(infoText.stdout.includes('Targets:   ' + infoJson.targets.join(', ')));
    assert.ok(!infoJson.targets.includes('mp4'));
    assert.match(infoJson.limitations.svg, /PNG/);
    assert.equal(typeof infoJson.tools.ocr, 'boolean');
    assert.deepEqual(infoJson.requirements.docx, ['ocr']);
    assert.deepEqual(infoJson.requirements.bmp, ['ffmpeg']);
    assert.deepEqual(infoJson.requirements.webp, []);
    const svg = await execFileAsync(process.execPath, [cliScript, 'convert', srcPng, '-t', 'svg', '--json']);
    assert.deepEqual(JSON.parse(svg.stdout).warnings, [infoJson.limitations.svg]);

    // 3. mutabo convert <png> -t webp --crop 1:1 --target-kb 80 --watermark CLI -o <out.webp> --json
    const outWebp = path.join(tmpDir, 'cli-out.webp');
    const convOut = await execFileAsync(
      process.execPath,
      [
        cliScript,
        'convert',
        srcPng,
        '-t',
        'webp',
        '--crop',
        '1:1',
        '--target-kb',
        '80',
        '--watermark',
        'CLI',
        '-o',
        outWebp,
        '--json',
      ],
      { cwd: PROJECT_ROOT }
    );
    const convJson = JSON.parse(convOut.stdout);
    assert.equal(convJson.ok, true);
    assert.equal(convJson.outputPath, outWebp);
    const webpBuf = await fs.readFile(outWebp);
    const webpMeta = await sharp(webpBuf).metadata();
    assert.equal(webpMeta.format, 'webp');
    assert.equal(webpMeta.width, webpMeta.height);
    assert.ok(webpBuf.length <= 82 * 1024);

    // 4. mutabo pdf merge <p1.pdf> <p2.pdf> -o <merged.pdf> --json
    const p1 = path.join(tmpDir, 'a.pdf');
    const p2 = path.join(tmpDir, 'b.pdf');
    const mergedPdf = path.join(tmpDir, 'merged.pdf');
    await fs.writeFile(p1, await makeSimplePdfBuffer(1));
    await fs.writeFile(p2, await makeSimplePdfBuffer(2));
    const pdfInfo = JSON.parse((await execFileAsync(process.execPath, [cliScript, 'info', p1, '--json'])).stdout);
    assert.deepEqual(pdfInfo.requirements.bmp, ['ffmpeg']);
    assert.deepEqual(pdfInfo.requirements.png, []);
    assert.match(pdfInfo.limitations.docx, /文字.*版式/);

    const mergeOut = await execFileAsync(
      process.execPath,
      [cliScript, 'pdf', 'merge', p1, p2, '-o', mergedPdf, '--json'],
      { cwd: PROJECT_ROOT }
    );
    const mergeJson = JSON.parse(mergeOut.stdout);
    assert.equal(mergeJson.ok, true);
    const loadedMerged = await PDFDocument.load(await fs.readFile(mergedPdf));
    assert.equal(loadedMerged.getPageCount(), 3);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 }).catch(() => {});
  }
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`Standalone mutabo-cli: ${signal} leaves neither files nor FFmpeg behind`, {
    skip: process.platform === 'win32' && 'Windows ends a program without telling it',
    timeout: 60_000,
  }, async (t) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-cli-stop-'));
    try {
      const film = path.join(tmpDir, 'long.mp4');
      await execFileAsync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=60', '-c:v', 'libx264', '-preset', 'ultrafast', film]);
      const work = path.join(tmpDir, 'temp');
      await fs.mkdir(work);
      const cli = spawn(process.execPath, [path.join(PROJECT_ROOT, 'dist-server', 'cli', 'mutabo.js'), 'convert', film, '--to', 'webm'], { env: { ...process.env, TMPDIR: work } });
      t.after(() => {
        if (cli.exitCode === null && !cli.signalCode) cli.kill('SIGKILL');
      });
      const ended = once(cli, 'exit');
      const running = async () => (await execFileAsync('ps', ['-eo', 'stat,args'])).stdout.split('\n').filter((line) => line.includes(film) && !line.startsWith('Z') && /ffmpeg/.test(line)).length;
      for (let i = 0; i < 100 && !(await running()); i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await running(), 1);
      cli.kill(signal);
      assert.deepEqual(await ended, [code, null]);
      for (let i = 0; i < 30 && (await running()); i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await running(), 0);
      assert.deepEqual(await fs.readdir(work), []);
      assert.deepEqual((await fs.readdir(tmpDir)).sort(), ['long.mp4', 'temp']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
}
