// What the interface shows of a file: thumbnails also of formats a browser cannot draw, PDF pages, and which results still exist.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import sharp from 'sharp';

import { startMutaboServer } from '../dist-server/server/createApp.js';

describe('Pictures of files', () => {
  let app;
  let work;
  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-pictures-'));
    app = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: work, managedBinDir: path.join(work, 'bin') });
  });
  after(async () => {
    await app.close();
    await fs.rm(work, { recursive: true, force: true });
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

  it('draws the first page of a PDF and every page of a result on its own', async () => {
    const file = await upload('two.pdf', await twoPages());
    const first = await image(`/api/picture/upload/${file.id}`);
    assert.equal(first.width, first.height * 2);

    const result = await convert(file.id, 'pdf', { pdfCompressPreset: 'balanced' });
    const { pages } = await (await fetch(`${app.url}/api/pages/${result.jobId}`)).json();
    assert.deepEqual(pages.map((p) => [Math.round(p.width), Math.round(p.height)]), [[400, 200], [200, 400]]);
    const second = await image(`/api/pages/${result.jobId}/1?width=300`);
    assert.deepEqual([second.width, second.height], [300, 600]);
    for (const wrong of ['2', '-1', '0.5', 'x']) assert.equal((await fetch(`${app.url}/api/pages/${result.jobId}/${wrong}?width=300`)).status, 404, wrong);
    // An absurd width is brought down to something that can be drawn
    assert.ok((await image(`/api/pages/${result.jobId}/0?width=999999`)).width <= 2400);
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
