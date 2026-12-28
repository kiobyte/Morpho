import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';

import { startMutaboServer } from '../dist-server/server/createApp.js';

describe('REST API Contract, Concurrency & Security Hardening', () => {
  let workBase = '';
  let customOut = '';
  let fixtures = '';
  let handle;
  let baseUrl = '';
  const AUTH_TOKEN = 'test-session-token-0123456789abcdef';

  const authHeaders = (extra = {}) => ({
    'X-Mutabo-Token': AUTH_TOKEN,
    ...extra,
  });

  before(async () => {
    workBase = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-api-'));
    customOut = path.join(workBase, 'custom-out');
    fixtures = path.join(workBase, 'fixtures');
    await fs.mkdir(customOut, { recursive: true });
    await fs.mkdir(fixtures, { recursive: true });

    handle = await startMutaboServer({
      projectRoot: workBase,
      port: 0,
      serveDist: false,
      defaultOutputDir: path.join(workBase, 'default'),
      authToken: AUTH_TOKEN,
    });
    baseUrl = handle.url;
  });

  after(async () => {
    if (handle) await handle.close();
    if (workBase) await fs.rm(workBase, { recursive: true, force: true }).catch(() => {});
  });

  it('enforces local security boundary: token auth, CORS origin rejection & cross-site block', async () => {
    // 1. Missing token -> 401
    const rNoTok = await fetch(`${baseUrl}/api/capabilities`);
    assert.equal(rNoTok.status, 401);
    const preview = `${baseUrl}/api/picture/upload/unknown?wide=1&page=1`;
    assert.equal((await fetch(preview)).status, 401);
    assert.equal((await fetch(preview, { headers: authHeaders({ 'Sec-Fetch-Site': 'cross-site' }) })).status, 403);

    // The routes do not mind capitals, so the check must not either
    for (const way of ['/API/capabilities', '/Api/capabilities', '/api//capabilities', '//api/capabilities', '/%61pi/capabilities', '/api/capabilities/']) {
      const res = await fetch(baseUrl + way);
      assert.ok(res.status === 401 || res.status === 404, `${way}: ${res.status}`);
      assert.doesNotMatch(await res.text(), /conversionMap/);
    }
    const rCrossUpper = await fetch(`${baseUrl}/API/capabilities`, { headers: authHeaders({ 'Sec-Fetch-Site': 'cross-site' }) });
    assert.equal(rCrossUpper.status, 403);

    // 2. External Origin -> 403 and no wildcard ACAO header
    const secretFile = path.join(fixtures, 'secret.txt');
    await fs.writeFile(secretFile, 'SECRET=top_secret_value', 'utf-8');
    const rEvilOrigin = await fetch(`${baseUrl}/api/register-paths`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example.com',
      }),
      body: JSON.stringify({ paths: [secretFile] }),
    });
    assert.equal(rEvilOrigin.status, 403);
    assert.equal(rEvilOrigin.headers.get('access-control-allow-origin'), null);

    // 3. Cross-site Sec-Fetch-Site -> 403
    const rCrossSite = await fetch(`${baseUrl}/api/capabilities`, {
      headers: authHeaders({ 'Sec-Fetch-Site': 'cross-site' }),
    });
    assert.equal(rCrossSite.status, 403);

    // 4. Valid local origin + token -> 200
    const rOk = await fetch(`${baseUrl}/api/capabilities`, {
      headers: authHeaders({ Origin: baseUrl }),
    });
    assert.equal(rOk.status, 200);
    assert.equal(rOk.headers.get('access-control-allow-origin'), baseUrl);
  });

  it('blocks jobId path traversal with HTTP 400 and returns 400 for invalid routes', async () => {
    const rS = await fetch(`${baseUrl}/api/sample/sample-config-json`, { method: 'POST', headers: authHeaders() });
    const { file } = await rS.json();

    const escaped = path.join(handle.manager.tempRoot, 'escaped.yaml');
    const rTrav = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: file.id,
        targetFormat: 'yaml',
        jobId: '../escaped',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rTrav.status, 400);
    assert.equal(existsSync(escaped), false);

    // Disallowed cross-domain route -> semantic HTTP 400 (not 500)
    const rBad = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: file.id,
        targetFormat: 'mp3',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rBad.status, 400);
  });

  it('sets CSP sandbox on HTML/SVG previews & strips scripts during HTML->PDF', async () => {
    const htmlPath = path.join(fixtures, 'xss-doc.html');
    await fs.writeFile(
      htmlPath,
      '<!doctype html><html><body><h1>Safe Title</h1><div id="out">CLEAN_STATIC</div><script>document.getElementById("out").textContent="SCRIPT_EXECUTED";</script></body></html>',
      'utf-8'
    );
    const rReg = await fetch(`${baseUrl}/api/register-paths`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths: [htmlPath] }),
    });
    const { files: [htmlRec] } = await rReg.json();

    const rPrev = await fetch(`${baseUrl}${htmlRec.previewUrl}`, { headers: authHeaders() });
    assert.equal(rPrev.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(rPrev.headers.get('content-security-policy')?.includes('sandbox'));

    const rPdf = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: htmlRec.id,
        targetFormat: 'pdf',
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(rPdf.status, 200);
    const { result } = await rPdf.json();
    const txt = await withPdfDocument(await fs.readFile(result.savedPath), (d) => d.getPageText(0));
    assert.ok(txt.includes('CLEAN_STATIC'));
    assert.ok(!txt.includes('SCRIPT_EXECUTED'), 'Headless Chrome executed embedded script in HTML->PDF!');
  });

  it('handles full API lifecycle: upload UTF-8, upload-text .txt, SSE, dedupe, batch ZIP & chain', async () => {
    // Multipart upload with CJK filename
    const pngBuf = await sharp({
      create: { width: 48, height: 48, channels: 4, background: { r: 20, g: 140, b: 220, alpha: 1 } },
    }).png().toBuffer();
    const form = new FormData();
    form.append('files', new Blob([pngBuf], { type: 'image/png' }), '测试图片_中文.png');
    const rUp = await fetch(`${baseUrl}/api/upload`, { method: 'POST', headers: authHeaders(), body: form });
    assert.equal(rUp.status, 200);
    assert.equal((await rUp.json()).files[0].originalName, '测试图片_中文.png');

    // upload-text with .txt filename -> must detect txt
    const rTxt = await fetch(`${baseUrl}/api/upload-text`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ content: '纯文本笔记', filename: 'memo.txt' }),
    });
    assert.equal(rTxt.status, 200);
    assert.equal((await rTxt.json()).file.sourceFormat, 'txt');

    // Convert + SSE + auto-numbering + batch ZIP + chain
    const rS = await fetch(`${baseUrl}/api/sample/sample-config-json`, { method: 'POST', headers: authHeaders() });
    const { file } = await rS.json();
    const jobId = 'sse-job-check-01';
    const sseEvents = [];
    const ctrl = new AbortController();
    const sseTask = fetch(`${baseUrl}/api/events`, { headers: authHeaders(), signal: ctrl.signal })
      .then(async (resp) => {
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const chunk of dec.decode(value).split('\n\n')) {
            if (chunk.startsWith('data: ')) {
              try { sseEvents.push(JSON.parse(chunk.slice(6))); } catch {}
            }
          }
        }
      })
      .catch(() => {});

    await new Promise((r) => setTimeout(r, 30));
    const r1 = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json', Prefer: 'respond-async' }),
      body: JSON.stringify({ uploadId: file.id, targetFormat: 'yaml', jobId, outputMode: 'custom', customOutputDir: customOut }),
    });
    const { result: res1 } = await r1.json();
    await Promise.race([sseTask, new Promise((r) => setTimeout(r, 300))]);
    ctrl.abort();
    assert.ok(sseEvents.some((e) => e.type === 'progress' && e.id === jobId && e.data.status === 'done'));

    const r2 = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ uploadId: file.id, targetFormat: 'yaml', outputMode: 'custom', customOutputDir: customOut }),
    });
    const { result: res2 } = await r2.json();
    assert.ok(res2.savedPath.includes('(1)'));

    const rBatch = await fetch(`${baseUrl}/api/download-batch`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ jobIds: [res1.jobId, res2.jobId] }),
    });
    const batchZip = await JSZip.loadAsync(Buffer.from(await rBatch.arrayBuffer()));
    assert.equal(Object.keys(batchZip.files).length, 2);

    const rChain = await fetch(`${baseUrl}/api/chain/${res1.jobId}`, { method: 'POST', headers: authHeaders() });
    assert.equal((await rChain.json()).file.sourceFormat, 'yaml');
  });

  it('keeps independent samples created in the same millisecond isolated on deletion', async t => {
    const now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const { manager } = handle;
    const inputs = await Promise.all(Array.from({ length: 6 }, async () => {
      const res = await fetch(`${baseUrl}/api/sample/sample-config-json`, { method: 'POST', headers: authHeaders() });
      assert.equal(res.status, 200);
      return manager.uploads.get((await res.json()).file.id);
    }));
    assert.equal(new Set(inputs.map(f => f.filePath)).size, inputs.length);
    const data = await fs.readFile(inputs[0].filePath);
    await manager.release(inputs[0].id);
    assert.ok(!existsSync(inputs[0].filePath));
    for (const other of inputs.slice(1)) assert.deepEqual(await fs.readFile(other.filePath), data);
  });

  it('gives simultaneous uses of one result independent input files', async (t) => {
    const sample = await fetch(`${baseUrl}/api/sample/sample-config-json`, { method: 'POST', headers: authHeaders() });
    const { file } = await sample.json();
    const { manager } = handle;
    const { jobId } = await manager.runConversion(file.id, 'yaml');
    const now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const copies = await Promise.all(Array.from({ length: 6 }, () => manager.registerOutputAsNewUpload(jobId)));
    assert.equal(new Set(copies.map((copy) => copy.filePath)).size, copies.length);
    const original = await fs.readFile(manager.outputs.get(jobId).outputPath);
    for (const copy of copies) assert.deepEqual(await fs.readFile(copy.filePath), original);
  });

  it('survives concurrent PNG->BMP and MD->PDF conversions', async () => {
    const rImg = await fetch(`${baseUrl}/api/sample/sample-poster-png`, { method: 'POST', headers: authHeaders() });
    const { file: imgFile } = await rImg.json();
    const imgResults = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        fetch(`${baseUrl}/api/convert`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            uploadId: imgFile.id,
            targetFormat: 'bmp',
            options: { width: 120 + i * 10 },
            outputMode: 'custom',
            customOutputDir: customOut,
          }),
        })
      )
    );
    assert.ok(imgResults.every((r) => r.status === 200), 'Concurrent PNG->BMP suffered race failure!');

    const rMd = await fetch(`${baseUrl}/api/sample/sample-report-md`, { method: 'POST', headers: authHeaders() });
    const { file: mdFile } = await rMd.json();
    const pdfResults = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${baseUrl}/api/convert`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            uploadId: mdFile.id,
            targetFormat: 'pdf',
            outputMode: 'custom',
            customOutputDir: customOut,
          }),
        }).then((r) => r.json())
      )
    );
    assert.ok(pdfResults.every((d) => d.result?.engineUsed?.includes('Chromium')));
  });

  it('reports ffmpegSource & hwEncoders, exposes installer status, and cancels active FFmpeg jobs', async () => {
    const rCaps = await fetch(`${baseUrl}/api/capabilities`, { headers: authHeaders() });
    assert.equal(rCaps.status, 200);
    const caps = await rCaps.json();
    assert.ok(['managed', 'bundled', 'system'].includes(caps.ffmpegSource));
    assert.ok(Array.isArray(caps.hwEncoders));

    const rInstStatus = await fetch(`${baseUrl}/api/engines/install-ffmpeg/status`, { headers: authHeaders() });
    assert.equal(rInstStatus.status, 200);
    assert.equal((await rInstStatus.json()).status, 'idle');

    // Start a heavier video conversion and cancel it mid-flight via POST /api/cancel/:jobId
    const rVid = await fetch(`${baseUrl}/api/sample/sample-motion-mp4`, { method: 'POST', headers: authHeaders() });
    const { file: vidFile } = await rVid.json();
    const cancelJobId = 'cancel-probe-job-01';

    const convPromise = fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: vidFile.id,
        targetFormat: 'webm',
        options: { videoCodec: 'vp9', resolution: '720p' },
        jobId: cancelJobId,
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });

    await new Promise((r) => setTimeout(r, 80));
    const rCancel = await fetch(`${baseUrl}/api/cancel/${cancelJobId}`, {
      method: 'POST',
      headers: authHeaders(),
    });
    assert.equal(rCancel.status, 200);
    const cancelBody = await rCancel.json();
    assert.equal(cancelBody.cancelled, true);

    const convResp = await convPromise;
    assert.equal(convResp.status, 499);
    const convBody = await convResp.json();
    assert.equal(convBody.cancelled, true);
  });
});
