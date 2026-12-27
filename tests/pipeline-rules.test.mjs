// A pipeline says what it left out, saves next to each source, and never reports work it did not do.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import sharp from 'sharp';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { readZipDirectory } from '../dist-server/server/registry/containerDirectory.js';

describe('Pipelines', () => {
  let work;
  let server;
  let ids;
  const post = async (url, body) => {
    const res = await fetch(server.url + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };

  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-pipe-'));
    server = await startMutaboServer({
      projectRoot: process.cwd(),
      port: 0,
      serveDist: false,
      userDataDir: path.join(work, 'user'),
      managedBinDir: path.join(work, 'bin'),
      defaultOutputDir: path.join(work, 'out'),
    });
    const files = { 'one/a.png': null, 'two/b.png': null, 'two/t.csv': 'a,b\n1,2\n' };
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(work, name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      if (text) await fs.writeFile(file, text);
      else await sharp({ create: { width: 40, height: 40, channels: 3, background: '#36c' } }).png().toFile(file);
    }
    const registered = await post('/api/register-paths', { paths: Object.keys(files).map((name) => path.join(work, name)) });
    ids = registered.files.map((f) => f.id);
  });
  after(async () => {
    await server.close();
    await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  });

  it('names the files a step could not use', async () => {
    const { run } = await post('/api/pipelines/run', { uploadIds: ids, steps: [{ id: 's1', type: 'images-to-pdf' }] });
    assert.equal(run.outputs.length, 1);
    assert.match(JSON.stringify(run.skippedFiles), /t\.csv/);
  });

  it('fails when no file suits the step instead of passing files through', async () => {
    const res = await post('/api/pipelines/run', { uploadIds: [ids[0]], steps: [{ id: 's1', type: 'pdf-compress' }] });
    assert.ok(res.status >= 400);
    assert.ok(res.error);
  });

  it('saves each result next to its own source', async () => {
    const { run } = await post('/api/pipelines/run', {
      uploadIds: ids.slice(0, 2),
      steps: [{ id: 's1', type: 'image-convert', targetFormat: 'webp' }],
      outputMode: 'source',
    });
    const folders = run.outputs.map((o) => path.basename(path.dirname(o.savedPath))).sort();
    assert.deepEqual(folders, ['one', 'two']);
    for (const output of run.outputs) assert.ok(output.sourceSize > 0);
  });

  it('resolves a temporary result for opening after its saved copy is moved', async () => {
    const { result } = await post('/api/convert', { uploadId: ids[2], targetFormat: 'json' });
    const { jobId, savedPath } = result;
    const temporary = server.manager.outputs.get(jobId).outputPath;
    const resolve = () => fetch(server.url + '/api/output-path/' + jobId);
    assert.equal((await (await resolve()).json()).filePath, savedPath);
    await fs.rename(savedPath, path.join(work, 'moved.json'));
    assert.equal((await (await resolve()).json()).filePath, temporary);
    assert.equal((await post('/api/results/check', { results: [result] })).states[jobId], 'ready');
    await fs.unlink(temporary);
    assert.equal((await resolve()).status, 404);
  });

  it('uses the selected ZIP level for both small and streamed files', async () => {
    const samples = [1000, 7000].map((n) => 'user,group\n' + Array.from({ length: n }, (_, i) => `user${i},group${i % 7}\n`).join(''));
    const paths = samples.map((_, i) => path.join(work, `level${i}.csv`));
    for (const [i, file] of paths.entries()) await fs.writeFile(file, samples[i]);
    const { files } = await post('/api/register-paths', { paths });
    for (const level of [1, 9]) {
      const { run } = await post('/api/pipelines/run', {
        uploadIds: files.map((f) => f.id),
        steps: [{ id: 'pack', type: 'archive-pack', archiveFormat: 'zip', options: { compressionLevel: level } }],
      });
      const entries = await readZipDirectory(run.outputs[0].savedPath);
      assert.deepEqual(entries.map((e) => e.compressedSize), samples.map((s) => deflateRawSync(s, { level }).length));
    }
  });

  for (const scenario of ['cancel', 'disk error']) {
    it(`leaves no files or registrations after a ${scenario} during the last copy`, async () => {
      const { outputs, outputsDir } = server.manager;
      const before = [...outputs.keys()];
      const stored = await fs.readdir(outputsDir);
      const runId = 'pipeline-last-copy';
      const { copyFile } = fs;
      let copies = 0;
      let cancelled;
      fs.copyFile = async (from, to, ...rest) => {
        if (path.dirname(to) === outputsDir && ++copies === 2) {
          if (scenario === 'disk error') throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          cancelled = await post('/api/cancel/' + runId, {});
        }
        return copyFile(from, to, ...rest);
      };
      try {
        const res = await post('/api/pipelines/run', {
          runId, uploadIds: ids.slice(0, 2), steps: [{ id: 's1', type: 'image-convert', targetFormat: 'webp' }],
        });
        assert.equal(copies, 2);
        if (scenario === 'cancel') {
          assert.equal(cancelled.cancelled, true);
          assert.equal(res.status, 499);
          assert.equal(res.cancelled, true);
        } else assert.ok(res.status >= 400);
        assert.deepEqual([...outputs.keys()], before);
        assert.deepEqual(await fs.readdir(outputsDir), stored);
        assert.ok(!server.manager.activeJobs.has(runId));
      } finally {
        fs.copyFile = copyFile;
      }
    });
  }

  it('refuses more steps than it would carry out', async () => {
    const steps = Array.from({ length: 13 }, (_, i) => ({ id: `s${i}`, type: 'image-convert', targetFormat: 'png' }));
    const res = await post('/api/pipelines/run', { uploadIds: ids, steps });
    assert.equal(res.status, 400);
    assert.match(res.error, /12/);
  });

  it('reports progress, stops when cancelled and leaves nothing behind', async () => {
    const noise = { create: { width: 4000, height: 3000, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 60 } } };
    const big = path.join(work, 'big.jpg');
    await sharp(noise).jpeg({ quality: 95 }).toFile(big);
    const { files } = await post('/api/register-paths', { paths: [big] });
    const events = new AbortController();
    const seen = [];
    const progress = await fetch(`${server.url}/api/pipelines/progress/run-cancel`, { signal: events.signal });
    const reading = (async () => {
      for await (const chunk of progress.body) seen.push(Buffer.from(chunk).toString());
    })().catch(() => {});

    const running = post('/api/pipelines/run', {
      uploadIds: [files[0].id],
      steps: [{ id: 's1', type: 'image-convert', targetFormat: 'avif', options: { quality: 90 } }],
      runId: 'run-cancel',
    });
    for (let i = 0; i < 100 && !/"percent":/.test(seen.join('')); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(seen.join(''), /"percent":\d/);
    const cancelledAt = Date.now();
    assert.equal((await post('/api/cancel/run-cancel', {})).cancelled, true);
    const res = await running;
    assert.equal(res.status, 499);
    assert.equal(res.cancelled, true);
    assert.ok(Date.now() - cancelledAt < 3000, 'cancelling took too long');
    assert.deepEqual((await fs.readdir(server.manager.tempRoot)).filter((name) => name.startsWith('pipe-')), []);
    events.abort();
    await reading;
  });
});
