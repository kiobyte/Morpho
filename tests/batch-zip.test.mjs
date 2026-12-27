// Several results as one ZIP: how it is made, and what happens when it cannot be finished.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { readZipDirectory } from '../dist-server/server/registry/containerDirectory.js';

/** More than the system keeps on the way between the engine and a client that has stopped reading. */
const LARGE = 32 * 1024 * 1024;

describe('Several results as one ZIP', () => {
  let work = '';
  let handle;
  /** Files opened since the last reset, in the way the engine opens them. */
  let opened = [];
  const { open } = fs;

  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-batch-'));
    handle = await startMutaboServer({ projectRoot: work, port: 0, serveDist: false });
    fs.open = async (file, ...rest) => {
      const opening = await open.call(fs, file, ...rest);
      if (path.dirname(String(file)) === work) opened.push({ name: path.basename(String(file)), handle: opening });
      return opening;
    };
  });

  after(async () => {
    fs.open = open;
    await handle.close();
    await fs.rm(work, { recursive: true, force: true });
  });

  const stillOpen = () => opened.filter((o) => o.handle.fd !== -1).map((o) => o.name);

  /** Makes a file a result, as if a conversion had just written it. */
  async function result(name, content, storedAs = `${crypto.randomUUID()}.out`) {
    const outputPath = path.join(work, storedAs);
    if (content !== null) await fs.writeFile(outputPath, content);
    const jobId = crypto.randomUUID();
    handle.manager.outputs.set(jobId, { jobId, outputPath, outputName: name, outputFormat: 'bin', mimeType: 'application/octet-stream' });
    return { jobId, outputPath, storedAs };
  }

  /** Asks for the ZIP and takes only the first piece of it. */
  async function begin(results) {
    opened = [];
    const req = http.request(`${handle.url}/api/download-batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    req.on('error', () => {});
    req.end(JSON.stringify({ jobIds: results.map((r) => r.jobId) }));
    const [res] = await once(req, 'response');
    const rest = res[Symbol.asyncIterator]();
    const { value: head } = await rest.next();
    return { req, res, head, rest };
  }

  async function finish({ head, rest }) {
    const pieces = [head];
    for await (const piece of rest) pieces.push(piece);
    return Buffer.concat(pieces);
  }

  async function until(done, what) {
    for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(done(), what);
  }

  it('keeps names, contents and dates, and compresses only what gets smaller', async () => {
    const text = Buffer.from('编号,名称\n001,测试\n'.repeat(20_000));
    const photo = crypto.randomBytes(300_000);
    const contents = {
      '表格.csv': text, 'note.json': Buffer.from('{ "a": 1 }\n'.repeat(200)), '照片.webp': photo, 'icon.webp': photo.subarray(0, 900), '空.txt': Buffer.alloc(0),
    };
    const results = [];
    for (const [name, content] of Object.entries(contents)) results.push(await result(name, content));
    results.push(await result('照片.webp', photo.subarray(1)), await result('照片.webp', photo.subarray(2)));
    Object.assign(contents, { '照片-1.webp': photo.subarray(1), '照片-2.webp': photo.subarray(2) });

    const started = Date.now();
    const bytes = await finish(await begin(results));
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    assert.deepEqual(Object.keys(zip.files).sort(), Object.keys(contents).sort());
    for (const [name, content] of Object.entries(contents)) {
      assert.ok(content.equals(await zip.file(name).async('nodebuffer')), name);
      // JSZip reads the local time in a ZIP as if it were UTC
      const { date } = zip.file(name);
      const written = new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds());
      assert.ok(Math.abs(written.getTime() - started) < 60_000, `${name} is dated ${written}`);
    }

    const file = path.join(work, 'whole.zip');
    await fs.writeFile(file, bytes);
    for (const { name, size, compressedSize } of await readZipDirectory(file)) {
      if (/csv|json/.test(name)) assert.ok(compressedSize < size / 5, `${name} is not compressed`);
      else assert.equal(compressedSize, size, `${name} was compressed for nothing`);
    }
  });

  it('reads a file only when it is its turn and the client keeps up', async () => {
    const content = crypto.randomBytes(LARGE);
    const results = [];
    for (let i = 0; i < 3; i++) results.push(await result(`clip-${i}.mp4`, content));
    const download = await begin(results);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(opened.map((o) => o.name), [results[0].storedAs]);

    const zip = await JSZip.loadAsync(await finish(download));
    for (let i = 0; i < 3; i++) assert.ok(content.equals(await zip.file(`clip-${i}.mp4`).async('nodebuffer')));
    assert.deepEqual(stillOpen(), []);
  });

  it('rejects the entire selection before sending a partial ZIP if a result is gone', async () => {
    const good = await result('present.txt', 'hello');
    const gone = await result('gone.txt', null);
    for (const missing of [gone, { jobId: 'unknown' }]) {
      const download = await begin([good, missing]);
      assert.equal(download.res.statusCode, 404);
      assert.match(JSON.parse((await finish(download)).toString()).error, /1 个结果/);
      assert.deepEqual(opened, []);
    }
  });

  it('never finishes a compressed entry that shrank or grew after its header was sent', async () => {
    const { batchZip } = await import('../dist-server/server/engines/batchZip.js');
    for (const size of [128, 220000]) {
      const { outputPath } = await result('list.csv', 'a,b\n'.repeat(50000));
      const zip = batchZip([{ filePath: outputPath, name: 'list.csv' }]);
      const header = await zip.next();
      assert.equal(header.value.readUInt16LE(8), 8, 'the entry uses DEFLATE');
      await fs.truncate(outputPath, size);
      await assert.rejects(async () => { for await (const _ of zip) {} }, /打包时发生了变化/);
      assert.deepEqual(stillOpen(), []);
    }
  });

  it('breaks the connection when a file is missing half-way, instead of ending an archive that is not complete', async () => {
    const content = crypto.randomBytes(LARGE);
    const results = [await result('a.mp4', content), await result('b.mp4', content)];
    const download = await begin(results);
    assert.equal(download.res.statusCode, 200);
    await fs.rm(results[1].outputPath);
    await assert.rejects(finish(download), { code: 'ECONNRESET' });
    assert.deepEqual(stillOpen(), []);
    assert.equal((await fetch(`${handle.url}/api/capabilities`)).status, 200);
  });

  it('breaks the connection when a stored file is not what its header says', async () => {
    const results = [await result('a.mp4', crypto.randomBytes(LARGE))];
    const download = await begin(results);
    await fs.truncate(results[0].outputPath, LARGE - 1);
    await assert.rejects(finish(download), { code: 'ECONNRESET' });
    assert.deepEqual(stillOpen(), []);
  });

  it('says so when already the first file cannot be read', async () => {
    await fs.mkdir(path.join(work, 'folder'));
    const { jobId } = await result('a.mp4', null, 'folder');
    const res = await fetch(`${handle.url}/api/download-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobIds: [jobId] }),
    });
    assert.equal(res.status, 500);
    assert.ok((await res.json()).error);
  });

  it('does not take a folder for an empty file, as Windows would', async () => {
    const { batchZip } = await import('../dist-server/server/engines/batchZip.js');
    const watched = fs.open;
    let closed = false;
    fs.open = async () => ({ stat: async () => ({ size: 0, isFile: () => false }), read: async () => ({ bytesRead: 0 }), close: async () => void (closed = true) });
    try {
      await assert.rejects(batchZip([{ filePath: 'folder', name: 'a.mp4' }]).next());
      assert.ok(closed);
    } finally {
      fs.open = watched;
    }
  });

  it('stops reading when the client goes away', async () => {
    for (const content of [crypto.randomBytes(LARGE), Buffer.from(crypto.randomBytes(LARGE / 2).toString('base64'))]) {
      const results = [await result('a.bin', content), await result('b.bin', content), await result('c.bin', content)];
      const { req } = await begin(results);
      req.destroy();
      await until(() => opened.length > 0 && stillOpen().length === 0, 'the file stays open');
      assert.deepEqual(opened.map((o) => o.name), [results[0].storedAs]);
    }
  });

  it('writes ZIP64 fields for what is larger than 4 GB', async () => {
    const { batchZip } = await import('../dist-server/server/engines/batchZip.js');
    const size = 0x1_0000_0000 + 123;
    const noise = crypto.randomBytes(1024 * 1024);
    // A file that exists only as this handle, so that nobody needs 4 GB of free space
    const huge = {
      stat: async () => ({ size, isFile: () => true }),
      read: async (buffer, at, length, position) => {
        const from = position % 700_000;
        return { buffer, bytesRead: noise.copy(buffer, at, from, from + Math.max(0, Math.min(length, size - position))) };
      },
      close: async () => {},
    };
    const small = await result('small.txt', 'small');
    const watched = fs.open;
    fs.open = async (file, ...rest) => (file === 'huge' ? huge : watched(file, ...rest));
    const headers = [];
    let total = 0;
    let tail = Buffer.alloc(0);
    try {
      for await (const piece of batchZip([{ filePath: 'huge', name: '电影.mp4' }, { filePath: small.outputPath, name: 'small.txt' }])) {
        if (piece.length >= 4 && piece.readUInt32LE(0) === 0x04034b50) headers.push({ offset: total, piece });
        total += piece.length;
        tail = Buffer.concat([tail.subarray(-1000), piece]);
      }
    } finally {
      fs.open = watched;
    }
    const at = (position) => tail.length - (total - position);

    const end = tail.length - 22;
    assert.equal(tail.readUInt32LE(end), 0x06054b50);
    assert.equal(tail.readUInt32LE(end + 16), 0xffffffff);
    assert.equal(tail.readUInt32LE(end - 20), 0x07064b50);
    const end64 = at(Number(tail.readBigUInt64LE(end - 20 + 8)));
    assert.equal(tail.readUInt32LE(end64), 0x06064b50);
    assert.equal(tail.readBigUInt64LE(end64 + 32), 2n);

    let line = at(Number(tail.readBigUInt64LE(end64 + 48)));
    for (const [i, [name, length]] of [['电影.mp4', size], ['small.txt', 5]].entries()) {
      assert.equal(tail.readUInt32LE(line), 0x02014b50);
      const nameEnd = line + 46 + tail.readUInt16LE(line + 28);
      assert.equal(tail.toString('utf8', line + 46, nameEnd), name);
      assert.deepEqual([tail.readUInt32LE(line + 20), tail.readUInt32LE(line + 24), tail.readUInt32LE(line + 42)], Array(3).fill(0xffffffff));
      assert.deepEqual([tail.readUInt16LE(nameEnd), tail.readUInt16LE(nameEnd + 2)], [1, 24]);
      const sizes = [0, 8, 16].map((o) => Number(tail.readBigUInt64LE(nameEnd + 4 + o)));
      assert.deepEqual(sizes, [length, length, headers[i].offset]);
      line = nameEnd + 28;
    }
    const { piece } = headers[0];
    assert.equal(Number(piece.readBigUInt64LE(30 + Buffer.byteLength('电影.mp4') + 4)), size);
  });
});
