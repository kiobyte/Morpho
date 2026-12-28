// What the interface shows of a file: thumbnails also of formats a browser cannot draw, PDF pages, and which results still exist.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import sharp from 'sharp';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { PictureStore } from '../dist-server/server/engines/pictures.js';
import { MAX_PREVIEW_BYTES } from '../dist-server/shared/preview.js';

describe('Pictures of files', () => {
  let app;
  let work;
  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-pictures-'));
    app = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: work, managedBinDir: path.join(work, 'bin') });
  });
  after(async () => {
    try {
      await app.close();
      const dir = path.join(app.manager.tempRoot, 'pictures');
      assert.deepEqual(await fs.readdir(dir).catch((err) => err.code === 'ENOENT' ? [] : Promise.reject(err)), []);
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  });

  const upload = async (name, bytes) => {
    const form = new FormData();
    form.append('files', new Blob([bytes]), name);
    const res = await fetch(`${app.url}/api/upload`, { method: 'POST', body: form });
    return (await res.json()).files[0];
  };
  const convert = async (uploadId, targetFormat, options = {}) => {
    const res = await fetch(`${app.url}/api/convert`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId, targetFormat, options, outputMode: 'download' }) });
    const data = await res.json();
    assert.ok(data.result, JSON.stringify(data));
    return data.result;
  };
  const image = async (url) => {
    const res = await fetch(app.url + url);
    assert.equal(res.status, 200, url);
    return sharp(Buffer.from(await res.arrayBuffer())).metadata();
  };
  const twoPages = async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 200]).drawRectangle({ x: 0, y: 0, width: 400, height: 200, color: rgb(1, 0, 0) });
    doc.addPage([200, 400]);
    return Buffer.from(await doc.save());
  };

  it('draws a small picture, and one in full resolution to compare with', async () => {
    const tiff = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#36c' } }).tiff().toBuffer();
    const file = await upload('wide.tiff', tiff);
    const small = await image(`/api/picture/upload/${file.id}`);
    assert.deepEqual([small.format, small.width, small.height], ['webp', 1024, 512]);
    // Across the whole window
    const wide = await image(`/api/picture/upload/${file.id}?wide=1`);
    assert.deepEqual([wide.format, wide.width, wide.height], ['webp', 2048, 1024]);
    const full = await image(`/api/picture/upload/${file.id}?full=1`);
    assert.deepEqual([full.format, full.width, full.height], ['png', 2400, 1200]);
  });

  it('says beforehand about how large a picture becomes', async () => {
    // Soft hills with some grain, so that the size depends on the settings as it does with a photo
    const [w, h] = [1600, 1200];
    const pixels = Buffer.alloc(w * h * 3);
    let seed = 1;
    for (let i = 0; i < pixels.length; i += 3) {
      const [x, y] = [(i / 3) % w, Math.floor(i / 3 / w)];
      seed = (seed * 16807) % 2147483647;
      const v = 128 + 70 * Math.sin(x / 90 + Math.sin(y / 60)) + 40 * Math.cos(y / 45) + (seed % 17) - 8;
      pixels.set([v, v * 0.8, 255 - v], i);
    }
    const file = await upload('hills.png', await sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer());
    const estimate = async (targets, options) => {
      const res = await fetch(`${app.url}/api/estimate/${file.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targets, options }) });
      return (await res.json()).sizes;
    };
    for (const options of [{ quality: 82 }, { quality: 40 }, { quality: 82, resizePercent: 50 }]) {
      const sizes = await estimate(['webp', 'jpg'], options);
      for (const target of ['webp', 'jpg']) {
        const { outputSize } = await convert(file.id, target, options);
        const off = sizes[target] / outputSize;
        assert.ok(off > 0.7 && off < 1.4, `${target} ${JSON.stringify(options)}: said ${sizes[target]}, was ${outputSize}`);
      }
    }
    // What was asked for is never exceeded, and nothing is claimed about formats that cannot be judged
    assert.ok((await estimate(['jpg'], { quality: 95, targetSizeKB: 20 })).jpg <= 20 * 1024);
    assert.deepEqual(await estimate(['pdf', 'gif', 'txt'], {}), {});
  });

  it('has no estimate for damaged and unknown files', async () => {
    const ask = (id, body) => fetch(`${app.url}/api/estimate/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const broken = await upload('broken.png', (await sharp({ create: { width: 60, height: 60, channels: 3, background: 'red' } }).png().toBuffer()).subarray(0, 60));
    if (broken) assert.deepEqual((await (await ask(broken.id, { targets: ['webp'] })).json()).sizes, {});
    assert.equal((await ask('nobody', { targets: ['webp'] })).status, 404);
    assert.equal((await ask(broken?.id ?? 'nobody', {})).status, 404);
  });

  it('can turn the pages of an upload before converting it and still inspect the result', async () => {
    const file = await upload('two.pdf', await twoPages());
    assert.equal(file.metadata.pages, 2);
    const source = `/api/picture/upload/${file.id}`;
    const first = await image(source);
    assert.equal(first.width, first.height * 2);
    const before = app.manager.outputs.size;
    const preview = await fetch(`${app.url}${source}?wide=1&page=1`);
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('content-type'), 'image/webp');
    assert.equal(preview.headers.get('x-content-type-options'), 'nosniff');
    assert.match(preview.headers.get('content-security-policy'), /sandbox/);
    assert.match(preview.headers.get('cache-control'), /no-store/);
    const page = await sharp(Buffer.from(await preview.arrayBuffer())).metadata();
    assert.deepEqual([page.width, page.height], [1024, 2048]);
    assert.equal(app.manager.outputs.size, before);
    for (const wrong of ['2', '-1', '0.5', 'x', '', '1&page=0', '1e0']) {
      assert.equal((await fetch(`${app.url}${source}?page=${wrong}`)).status, 404, wrong);
    }

    const result = await convert(file.id, 'pdf', { pdfCompressPreset: 'balanced' });
    const { pages } = await (await fetch(`${app.url}/api/pages/${result.jobId}`)).json();
    assert.deepEqual(pages.map((p) => [Math.round(p.width), Math.round(p.height)]), [[400, 200], [200, 400]]);
    const second = await image(`/api/pages/${result.jobId}/1?width=300`);
    assert.deepEqual([second.width, second.height], [300, 600]);
    for (const wrong of ['2', '-1', '0.5', 'x']) assert.equal((await fetch(`${app.url}/api/pages/${result.jobId}/${wrong}?width=300`)).status, 404, wrong);
    // An absurd width is brought down to something that can be drawn
    assert.ok((await image(`/api/pages/${result.jobId}/0?width=999999`)).width <= 2400);
  });

  it('rechecks size even for a cached first page and only accepts page numbers for PDF uploads', async () => {
    const photo = await upload('small.png', await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer());
    assert.equal((await fetch(`${app.url}/api/picture/upload/${photo.id}?page=0`)).status, 404);
    const file = await upload('growing.pdf', await twoPages());
    const source = `/api/picture/upload/${file.id}`;
    await image(source);
    const original = app.manager.uploads.get(file.id).filePath;
    await fs.truncate(original, MAX_PREVIEW_BYTES + 1);
    for (const suffix of ['', '?wide=1', '?wide=1&page=1']) {
      assert.equal((await fetch(app.url + source + suffix)).status, 413, suffix);
    }
    await fs.unlink(original);
    assert.equal((await fetch(app.url + source)).status, 404);
  });

  it('limits pictures by pixels and bytes without blocking the conversion', async () => {
    const drawing = await upload('large.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10000" height="7000"><rect width="10" height="10"/></svg>'));
    assert.equal((await fetch(`${app.url}/api/picture/upload/${drawing.id}?wide=1`)).status, 413);
    const photo = await upload('padded.png', await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toBuffer());
    await fs.truncate(app.manager.uploads.get(photo.id).filePath, MAX_PREVIEW_BYTES + 1);
    assert.equal((await fetch(`${app.url}/api/picture/upload/${photo.id}?wide=1`)).status, 413);
    assert.equal((await convert(photo.id, 'webp')).outputFormat, 'webp');
  });

  it('shows the start of a long text but converts it to the end', async () => {
    const text = await upload('long.txt', Buffer.from('one line\n'.repeat(1000) + 'the end'));
    assert.equal(text.textSnippet.length, 6000);
    assert.equal(text.metadata.chars, 9007);
    const result = await convert(text.id, 'md');
    const full = await fetch(app.url + result.previewUrl);
    assert.match(await full.text(), /the end/);
  });

  const post = (url, body) => fetch(app.url + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const register = async (file) => (await (await post('/api/register-paths', { paths: [file] })).json()).files[0];

  it('rejects a replaced desktop file for the cached first page, later pages and conversion until added again', async () => {
    const file = path.join(work, 'original.pdf');
    const one = await twoPages();
    const doc = await PDFDocument.create();
    doc.addPage([200, 400]);
    const two = Buffer.from(await doc.save());
    const length = Math.max(one.length, two.length);
    const pad = (pdf) => Buffer.concat([pdf, Buffer.alloc(length - pdf.length, 32)]);
    await fs.writeFile(file, pad(one));
    const original = await register(file);
    const url = `/api/picture/upload/${original.id}?wide=1`;
    assert.equal((await image(url)).width, 2048);
    await fs.writeFile(file, pad(two));
    const earlier = new Date(Date.now() - 10_000);
    await fs.utimes(file, earlier, earlier);
    for (const suffix of ['', '&page=1']) assert.equal((await fetch(app.url + url + suffix)).status, 409);
    const fresh = await register(file);
    assert.equal(fresh.metadata.pages, 1);
    assert.equal((await image(`/api/picture/upload/${fresh.id}?wide=1`)).height, 2048);
    assert.equal((await post('/api/convert', { uploadId: original.id, targetFormat: 'pdf', outputMode: 'download' })).status, 409);
    assert.equal((await post('/api/pdf/merge', { uploadIds: [fresh.id, original.id], outputMode: 'download' })).status, 409);
    await fs.unlink(file);
    assert.equal((await fetch(app.url + fresh.previewUrl, { method: 'HEAD' })).status, 404);
  });

  it('checks native text on open and before processing, including in a pipeline', async () => {
    const file = path.join(work, 'plan.txt');
    await fs.writeFile(file, 'PLAN ALPHA');
    const item = await register(file);
    const status = async () => (await fetch(app.url + item.previewUrl, { method: 'HEAD' })).status;
    assert.equal(await status(), 200);
    await fs.writeFile(file, 'PLAN BRAVO');
    const earlier = new Date(Date.now() - 10_000);
    await fs.utimes(file, earlier, earlier);
    assert.equal(await status(), 409);
    const before = app.manager.outputs.size;
    assert.equal((await post('/api/convert', { uploadId: item.id, targetFormat: 'md', outputMode: 'download' })).status, 409);
    const steps = [{ id: 'pack', type: 'archive-pack', archiveFormat: 'zip' }];
    assert.equal((await post('/api/pipelines/run', { uploadIds: [item.id], steps, outputMode: 'download' })).status, 409);
    assert.equal(app.manager.outputs.size, before);
    const fresh = await register(file);
    assert.equal(fresh.textSnippet, 'PLAN BRAVO');
    const result = await convert(fresh.id, 'md');
    assert.match(await (await fetch(app.url + result.previewUrl)).text(), /PLAN BRAVO/);
  });

  it('reads a top-down BMP header and refuses oversized frames before calling a decoder', async () => {
    const header = Buffer.alloc(54);
    header.write('BM');
    header.writeUInt32LE(54, 2);
    header.writeUInt32LE(54, 10);
    header.writeUInt32LE(40, 14);
    header.writeInt32LE(8000, 18);
    header.writeInt32LE(-7502, 22);
    header.writeUInt16LE(1, 26);
    header.writeUInt16LE(24, 28);
    const bmp = await upload('large.bmp', header);
    assert.deepEqual([bmp.metadata.width, bmp.metadata.height], [8000, 7502]);
    for (const size of ['', '?wide=1']) assert.equal((await fetch(`${app.url}/api/picture/upload/${bmp.id}${size}`)).status, 413);
    assert.deepEqual(await (await post(`/api/estimate/${bmp.id}`, { targets: ['jpg'] })).json(), { sizes: {} });
  });

  it('reports whether the SVG snippet ends before the source, including at exactly 4000 characters', async () => {
    for (const count of [99, 4000, 4001]) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20">'.padEnd(count - 6) + '</svg>';
      const file = await upload('sample.svg', Buffer.from(svg));
      assert.equal(file.textSnippet, svg.slice(0, 4000));
      assert.equal(file.metadata.snippetTruncated, count > 4000);
    }
  });

  it('removes pictures by age and by session without deleting originals or another session’s files', async () => {
    const root = path.join(app.manager.tempRoot, 'pictures');
    const source = path.join(work, 'mine.png');
    await fs.writeFile(source, await sharp({ create: { width: 10, height: 12, channels: 3, background: 'red' } }).png().toBuffer());
    const a = new PictureStore(root);
    const b = new PictureStore(root);
    const first = await a.pictureOf('same', source, 'png');
    const other = await b.pictureOf('same', source, 'png');
    assert.notEqual(first, other);
    const old = path.join(root, 'earlier-wide.webp');
    await fs.copyFile(first, old);
    const yesterday = new Date(Date.now() - 28 * 3600_000);
    await fs.utimes(old, yesterday, yesterday);
    await app.manager.cleanupStaleTempFiles(24 * 3600_000);
    await assert.rejects(fs.access(old), { code: 'ENOENT' });
    await fs.access(first);
    const pending = a.pictureOf('other', source, 'png', 'full');
    await a.dispose();
    for (const file of [first, await pending]) await assert.rejects(fs.access(file), { code: 'ENOENT' });
    await fs.access(other);
    await b.dispose();
    await fs.access(source);
  });

  it('answers 404 for files without a picture, damaged ones and unknown ones', async () => {
    const text = await upload('note.txt', Buffer.from('hello'));
    const broken = await upload('broken.png', (await sharp({ create: { width: 60, height: 60, channels: 3, background: 'red' } }).png().toBuffer()).subarray(0, 60));
    for (const id of [text?.id, broken?.id, 'nobody', '..%2F..%2Fetc']) {
      if (id) assert.equal((await fetch(`${app.url}/api/picture/upload/${id}`)).status, 404, id);
    }
    assert.equal((await fetch(`${app.url}/api/pages/nobody`)).status, 404);
  });

  it('tells which results still exist, were only saved, or are gone', async () => {
    const file = await upload('a.json', Buffer.from('{"a":1}'));
    const result = await convert(file.id, 'yaml');
    const saved = path.join(work, 'saved.yaml');
    await fs.writeFile(saved, 'a: 1');
    const res = await fetch(`${app.url}/api/results/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ results: [{ jobId: result.jobId }, { jobId: 'old', savedPath: saved }, { jobId: 'older', savedPath: path.join(work, 'nothing') }, { jobId: 5 }] }),
    });
    assert.deepEqual((await res.json()).states, { [result.jobId]: 'ready', old: 'saved', older: 'gone' });
    const wrong = await fetch(`${app.url}/api/results/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(wrong.status, 400);
  });
});
