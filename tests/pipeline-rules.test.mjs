// A pipeline says what it left out, saves next to each source, and never reports work it did not do.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { startMorphoServer } from '../dist-server/server/createApp.js';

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
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'morpho-pipe-'));
    server = await startMorphoServer({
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
});
