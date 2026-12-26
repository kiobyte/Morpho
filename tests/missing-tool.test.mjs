// Without FFmpeg a conversion says which program is missing, so the interface can offer to install it, and works once it is there.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { toEnglish } from '../dist-server/shared/messages.js';

/** A tenth of a second of silence. */
function wav() {
  const data = Buffer.alloc(1600);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(16000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

describe('A computer without FFmpeg', () => {
  const searchPath = process.env.PATH;
  let app;
  let work;
  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-missing-'));
    app = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: work, managedBinDir: path.join(work, 'bin'), defaultOutputDir: path.join(work, 'out') });
  });
  after(async () => {
    process.env.PATH = searchPath;
    await app.close();
    await fs.rm(work, { recursive: true, force: true });
  });

  const post = async (url, body) => {
    const res = await fetch(`${app.url}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };

  it('names the missing program, and converts once it is there', async () => {
    const form = new FormData();
    form.append('files', new Blob([wav()]), 'quiet.wav');
    const { files } = await (await fetch(`${app.url}/api/upload`, { method: 'POST', body: form })).json();
    const order = { uploadId: files[0].id, targetFormat: 'mp3', options: {} };

    process.env.PATH = work;
    const without = await post('/api/convert', order);
    process.env.PATH = searchPath;
    assert.equal(without.status, 424, JSON.stringify(without.body));
    assert.equal(without.body.needs, 'ffmpeg');
    assert.match(without.body.error, /要用 FFmpeg，这台电脑上还没有/);
    assert.match(toEnglish(without.body.error), /^This needs FFmpeg/);

    // There, but not a program any more
    const damaged = path.join(work, 'damaged');
    await fs.mkdir(damaged);
    for (const name of ['ffmpeg', 'ffprobe']) await fs.writeFile(path.join(damaged, process.platform === 'win32' ? `${name}.exe` : name), 'MZ, and then nothing that could run', { mode: 0o755 });
    process.env.PATH = damaged;
    const broken = await post('/api/convert', order);
    const added = await post('/api/register-paths', { paths: [await fs.writeFile(path.join(work, 'loud.wav'), wav()).then(() => path.join(work, 'loud.wav'))] });
    process.env.PATH = searchPath;
    assert.equal(broken.status, 424, JSON.stringify(broken.body));
    assert.equal(broken.body.needs, 'ffmpeg');
    assert.match(broken.body.error, /FFmpeg 打不开，可能已经损坏/);
    assert.match(toEnglish(broken.body.error), /^FFmpeg does not start/);
    assert.equal(added.body.files?.length, 1, 'files can still be added');

    const withIt = await post('/api/convert', order);
    assert.equal(withIt.status, 200, JSON.stringify(withIt.body));
    assert.equal(withIt.body.result.outputFormat, 'mp3');
  });
});
