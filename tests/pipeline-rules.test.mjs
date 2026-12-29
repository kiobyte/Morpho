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
import { summarizePipelineStep } from '../dist-server/shared/pipeline.js';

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

  it('keeps unmatched inputs for steps following a merge', async () => {
    const { run } = await post('/api/pipelines/run', {
      uploadIds: ids,
      steps: [{ id: 'photos', type: 'images-to-pdf' }, { id: 'table', type: 'data-convert', targetFormat: 'json' }],
    });
    assert.deepEqual(run.outputs.map((o) => o.outputFormat), ['pdf', 'json']);
    assert.deepEqual(run.skippedFiles, []);
    assert.deepEqual(await (await fetch(server.url + run.outputs[1].downloadUrl)).json(), [{ a: 1, b: 2 }]);
  });

  it('fails when no file suits the step instead of passing files through', async () => {
    const res = await post('/api/pipelines/run', { uploadIds: [ids[0]], steps: [{ id: 's1', type: 'pdf-compress' }] });
    assert.ok(res.status >= 400);
    assert.ok(res.error);
  });

  it('goes on with the other files when one is damaged', async () => {
    const paths = [];
    for (let i = 0; i < 5; i++) {
      const file = path.join(work, `many-${i}.png`);
      const picture = await sharp({ create: { width: 60, height: 60, channels: 3, background: { r: i * 40, g: 90, b: 90 } } }).png().toBuffer();
      // Cut off after the header, so that it still counts as a picture
      await fs.writeFile(file, i === 1 ? picture.subarray(0, 60) : picture);
      paths.push(file);
    }
    const { files } = await post('/api/register-paths', { paths });
    const steps = [{ id: 's1', type: 'image-convert', targetFormat: 'webp' }];
    const { run } = await post('/api/pipelines/run', { uploadIds: files.map((f) => f.id), steps });
    assert.deepEqual(run.outputs.map((o) => o.originalName ?? path.parse(o.savedPath).name).map((name) => name.match(/many-\d/)[0]), ['many-0', 'many-2', 'many-3', 'many-4']);
    assert.deepEqual(run.failedFiles.map((f) => f.name), ['many-1.png']);
    assert.ok(run.failedFiles[0].error);

    const alone = await post('/api/pipelines/run', { uploadIds: [files[1].id], steps });
    assert.ok(alone.status >= 400);
    assert.equal(alone.error, run.failedFiles[0].error);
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

  it('retains a cancelled run ID until work has stopped and rejects any competing conversion', async (t) => {
    const runId = 'same-run-while-cleaning';
    const order = { runId, uploadIds: ids.slice(0, 1), steps: [{ id: 's1', type: 'image-convert', targetFormat: 'webp' }] };
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const remove = fs.rm;
    let held = false;
    t.mock.method(fs, 'rm', async (file, ...rest) => {
      if (!held && path.dirname(file) === server.manager.tempRoot && path.basename(file).startsWith('pipe-')) {
        held = true;
        entered.resolve();
        await resume.promise;
      }
      return remove(file, ...rest);
    });
    const previous = [...server.manager.outputs.keys()];
    const run = post('/api/pipelines/run', order);
    try {
      await Promise.race([entered.promise, run.then(() => assert.fail('run completed before cleanup'))]);
      assert.equal((await post('/api/cancel/' + runId, {})).cancelled, true);
      assert.equal((await post('/api/cancel/' + runId, {})).cancelled, false);
      assert.equal((await post('/api/pipelines/run', order)).status, 409);
      assert.equal((await post('/api/convert', { jobId: runId, uploadId: ids[0], targetFormat: 'webp' })).status, 409);
    } finally {
      resume.resolve();
    }
    assert.equal((await run).status, 499);
    assert.deepEqual([...server.manager.outputs.keys()], previous);
    assert.ok(!server.manager.activeJobs.has(runId));
  });

  it('rolls back pending outputs and reports a work directory cleanup error', async (t) => {
    const remove = fs.rm;
    const before = await fs.readdir(server.manager.outputsDir);
    let denied;
    t.mock.method(fs, 'rm', async (file, ...rest) => {
      if (!denied && path.dirname(file) === server.manager.tempRoot && path.basename(file).startsWith('pipe-')) {
        denied = file;
        throw Object.assign(new Error('cannot remove workspace'), { code: 'EACCES' });
      }
      return remove(file, ...rest);
    });
    const res = await post('/api/pipelines/run', {
      runId: 'cleanup-error', uploadIds: ids.slice(0, 1), steps: [{ id: 's1', type: 'image-convert', targetFormat: 'webp' }],
    });
    assert.equal(res.status, 500);
    assert.match(res.error, /cannot remove workspace/);
    await assert.rejects(fs.access(denied), { code: 'ENOENT' });
    assert.deepEqual(await fs.readdir(server.manager.outputsDir), before);
  });

  it('waits for sibling writers before propagating the first error', async () => {
    const { mapAtOnce } = await import('../dist-server/server/engines/mapAtOnce.js');
    const release = Promise.withResolvers();
    const started = [];
    let writing = false;
    const result = mapAtOnce([0, 1, 2], 2, async index => {
      started.push(index);
      if (index === 0) throw new Error('disk full');
      writing = true;
      await release.promise;
      writing = false;
    });
    const done = result.catch(err => ({ err, writing }));
    await new Promise(setImmediate);
    release.resolve();
    const outcome = await done;
    assert.match(outcome.err.message, /disk full/);
    assert.equal(outcome.writing, false);
    assert.deepEqual(started, [0, 1]);
  });

  it('names the size only for videos that are kept below it', () => {
    const step = (targetFormat) => summarizePipelineStep({ id: 's', type: 'media-transcode', targetFormat, options: { targetSizeKB: 1536 } });
    assert.match(step('mp4'), /不超过 1\.5 MB/);
    assert.doesNotMatch(step('mp3'), /MB/);
  });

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
    const progress = await fetch(`${server.url}/api/events`, { signal: events.signal });
    const reading = (async () => {
      for await (const chunk of progress.body) seen.push(Buffer.from(chunk).toString());
    })().catch(() => {});

    const { status } = await fetch(`${server.url}/api/pipelines/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'respond-async' },
      body: JSON.stringify({
        uploadIds: [files[0].id],
        steps: [{ id: 's1', type: 'image-convert', targetFormat: 'avif', options: { quality: 90 } }],
        runId: 'run-cancel',
      }),
    });
    assert.equal(status, 202);
    for (let i = 0; i < 100 && !/"percent":/.test(seen.join('')); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(seen.join(''), /"percent":\d/);
    const cancelledAt = Date.now();
    assert.equal((await post('/api/cancel/run-cancel', {})).cancelled, true);
    let res;
    do res = await fetch(`${server.url}/api/answers/run-cancel`);
    while (res.status === 202);
    assert.equal(res.status, 499);
    assert.equal((await res.json()).cancelled, true);
    assert.ok(Date.now() - cancelledAt < 3000, 'cancelling took too long');
    assert.deepEqual((await fs.readdir(server.manager.tempRoot)).filter((name) => name.startsWith('pipe-')), []);
    events.abort();
    await reading;
  });
});
