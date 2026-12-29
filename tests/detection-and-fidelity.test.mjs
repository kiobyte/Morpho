// Files are recognized for what they are, keep their names, and lose nothing on the way through.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { hasVorbis } from './helpers/ffmpeg.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import * as tar from 'tar';
import * as XLSX from 'xlsx';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { packSingleFileToArchive } from '../dist-server/server/engines/archiveEngine.js';
import { runFfmpeg } from '../dist-server/server/engines/mediaEngine.js';
import { runInOwnProcess } from '../dist-server/server/engines/ownProcess.js';
import { probeStreams } from '../dist-server/server/engines/mediaStreams.js';
import { sniffFileFormat } from '../dist-server/server/registry/fileSniffer.js';
import { formatOutputFilename } from '../dist-server/shared/namingTemplate.js';
import { STARTER_PRESET_TEMPLATES } from '../dist-server/shared/presets.js';
import { createConverter } from './helpers/convert.mjs';

const posix = process.platform !== 'win32';

describe('File detection', () => {
  let c;
  before(async () => (c = await createConverter('detect')));
  after(() => c.dispose());

  async function detect(name, content) {
    const file = path.join(c.work, `sniff-${Math.random()}`);
    await fs.writeFile(file, content);
    return sniffFileFormat(file, name).then((r) => r.formatId, (err) => err.message);
  }
  const ole = (...streams) => {
    const file = XLSX.CFB.utils.cfb_new();
    for (const [name, body] of streams) XLSX.CFB.utils.cfb_add(file, name, Buffer.from(body));
    return XLSX.CFB.write(file, { type: 'buffer' });
  };

  it('goes by the extension unless the content clearly is something else', async () => {
    const cases = [
      ['README.md', '<h1 align="center">Hi</h1>\n\n## Usage\ntext', 'md'],
      ['a.ini', '[a]\nb=1\n', 'ini'],
      ['a.toml', '[a]\nb=1\n', 'toml'],
      ['log.txt', '2024-01-01 ERROR: foo\nNote: bar baz\nplain\n', 'txt'],
      ['m.js', 'const a = {b: 1};\nfunction f(){ return {c: 2} }\n', 'txt'],
      ['x.ts', 'export const a: string = "x";\n', 'txt'],
      ['d.yaml', '{"a":1}', 'yaml'],
      ['e.html', '<?xml version="1.0"?><!DOCTYPE html PUBLIC "x"><html><body/></html>', 'html'],
      ['i.xml', '<?xml version="1.0"?><r><svg/></r>', 'xml'],
      ['table.txt', 'a\tb\n1\t2\n3\t4\n', 'tsv'],
      ['export.xls', 'a\tb\n1\t2\n', 'tsv'],
      ['page.png', '<!doctype html><html></html>', 'html'],
      ['script', '#!/bin/sh\necho hi\n', 'txt'],
      ['settings', '# comment\nA=1\nB=2\n', 'env'],
      ['settings', '; c\n[x]\npath=C:\\foo\n', 'ini'],
      ['settings', 'a: 1\nb:\n  - x\nc: |\n  hello world\n', 'yaml'],
      ['letter', 'Dear Bob:\nhow are you\n', 'txt'],
      ['large', `{"a":"${'x'.repeat(40_000)}"}`, 'json'],
    ];
    for (const [name, content, expected] of cases) assert.equal(await detect(name, content), expected, `${name}: ${content.slice(0, 40)}`);
  });

  it('tells the old Office formats apart and says no to what it cannot convert', async () => {
    assert.equal(await detect('a.ppt', ole(['PowerPoint Document', 'x'])), 'pptx');
    assert.equal(await detect('a.doc', ole(['Data', Buffer.alloc(9_000_000, 1)], ['WordDocument', 'x'])), 'doc');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[1]]), 'S');
    for (const type of ['xls', 'xlsx', 'xlsb', 'ods']) {
      assert.equal(await detect(`a.${type}`, XLSX.write(book, { type: 'buffer', bookType: type })), 'xlsx', type);
    }
    assert.match(await detect('a.docx', ole(['EncryptionInfo', 'x'], ['EncryptedPackage', 'y'])), /打开密码/);
    assert.match(await detect('a.msi', ole(['Foo', 'x'])), /暂不支持 \.msi/);
    assert.match(await detect('setup.exe', Buffer.from('MZ\0\0\x01\x02', 'latin1')), /暂不支持 \.exe/);
    assert.match(await detect('broken.zip', Buffer.from([1, 0, 2, 3])), /不是有效的 \.zip/);
    assert.match(await detect('empty.png', ''), /空的/);
  });

  it('adds the usable files of a selection and names the others', async () => {
    const server = await startMutaboServer({ projectRoot: c.work, port: 0, serveDist: false, userDataDir: path.join(c.work, 'user') });
    try {
      const post = async (...files) => {
        const form = new FormData();
        for (const [name, content] of files) form.append('files', new Blob([content]), name);
        const res = await fetch(`${server.url}/api/upload`, { method: 'POST', body: form });
        return { status: res.status, body: await res.json() };
      };
      const exe = Buffer.from('MZ\0\0\x01\x02', 'latin1');
      const mixed = await post(['a.txt', 'hello'], ['setup.exe', exe]);
      assert.deepEqual(mixed.body.files.map((f) => f.originalName), ['a.txt']);
      assert.deepEqual(mixed.body.skipped, [{ name: 'setup.exe', reason: '暂不支持 .exe 文件' }]);
      const refused = await post(['setup.exe', exe]);
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /setup\.exe：暂不支持/);
    } finally {
      await server.close();
    }
  });

  it('keeps names as they are', () => {
    const name = (originalName, template, rest) => formatOutputFilename(template, { originalName, targetExt: 'webp', ...rest });
    const cases = { '__init__.png': '__init__.webp', 'a---b.png': 'a---b.webp', 'report v1.2': 'report v1.2.webp', 'report v1.2.pdf': 'report v1.2.webp', 'con.txt': 'con_.webp', 'x.7z': 'x.webp' };
    for (const [from, to] of Object.entries(cases)) assert.equal(name(from), to);
    assert.equal(name('__a__.png', '{width}x{height}_{name}'), '__a__.webp', 'only the separators of missing values go');
    assert.equal(name('a.png', '{name}-{unknown}-{seq:2}', { seq: 3 }), 'a-03.webp');
  });
});

describe('Pictures', () => {
  let c;
  let largePhoto;
  before(async () => {
    c = await createConverter('pictures');
    largePhoto = path.join(c.work, 'large.jpg');
    await sharp({ create: { width: 5000, height: 3600, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg().toFile(largePhoto);
  });
  after(() => c.dispose());
  const pageSize = async (bytes) => {
    const { width, height } = (await PDFDocument.load(bytes)).getPage(0).getSize();
    return [Math.round(width), Math.round(height)];
  };

  it('gives an SVG the size it declares, sharp when enlarged', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="50" width="50" height="100"/></svg>';
    const size = async (options) => {
      const { data, info } = await sharp((await c.convert('a.svg', svg, 'png', options)).bytes).raw().toBuffer({ resolveWithObject: true });
      let soft = 0;
      for (let x = 0; x < info.width; x++) soft += data[(x + info.width * 20) * info.channels + 3] % 255 ? 1 : 0;
      return [info.width, info.height, soft];
    };
    assert.deepEqual(await size({}), [100, 100, 0]);
    const large = await size({ width: 800 });
    assert.deepEqual(large.slice(0, 2), [800, 800]);
    assert.ok(large[2] <= 4, `${large[2]} blurred pixels along a straight edge`);
  });

  it('keeps 16 bits per channel where the target can hold them', async () => {
    const raw = new Uint16Array(32 * 32 * 3).map((_, i) => (i * 37) % 65_536);
    const deep = await sharp(raw, { raw: { width: 32, height: 32, channels: 3 } }).toColourspace('rgb16').png().toBuffer();
    for (const target of ['png', 'tiff']) {
      const { bytes } = await c.convert('a.png', deep, target);
      const out = await sharp(bytes).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
      assert.deepEqual(new Uint16Array(out.buffer, out.byteOffset, raw.length), raw, target);
    }
  });

  it('makes PDF pages of the size a picture has on paper', async () => {
    const jpeg = (width, height, density) => sharp({ create: { width, height, channels: 3, background: '#456' } }).withMetadata({ density }).jpeg().toBuffer();
    assert.deepEqual(await pageSize((await c.convert('scan.jpg', await jpeg(2480, 3508, 300), 'pdf')).bytes), [595, 842]);
    const phone = await pageSize((await c.convert('phone.jpg', await jpeg(4000, 3000, 72), 'pdf')).bytes);
    assert.ok(Math.max(...phone) <= 850, `a photo without a real density fits A4, not ${phone}`);
  });

  it('distinguishes an embedded PNG from optimizing a vector drawing', async () => {
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#456' } }).png().toBuffer();
    const wrapped = await c.convert('a.png', png, 'svg');
    assert.match(wrapped.text, /<image href="data:image\/png;base64,/);
    assert.match(wrapped.warnings.join(' '), /PNG.*矢量/);
    const optimized = await c.convert('b.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><path d="M0 0h20v20H0Z"/></svg>', 'svg');
    assert.doesNotMatch(optimized.text, /<image/);
    assert.deepEqual(optimized.warnings, []);
  });

  it('discloses the loss of PDF layout when writing Word text', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    page.drawText('Invoice 123');
    page.drawRectangle({ x: 150, y: 90, width: 30, height: 20 });
    const doc = await c.convert('invoice.pdf', Buffer.from(await pdf.save()), 'docx');
    const word = await JSZip.loadAsync(doc.bytes);
    const xml = await word.file('word/document.xml').async('string');
    assert.match(xml, /Invoice 123/);
    assert.doesNotMatch(xml, /<w:drawing/);
    assert.match(doc.warnings.join(' '), /文字.*版式/);
    assert.deepEqual((await c.convert('invoice.txt', 'Invoice 123', 'docx')).warnings, []);
  });

  it('checks real photo metadata on normal and target-size sharing paths, including longitude alone', async () => {
    const photo = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#456' } })
      .withExif({ IFD0: { Make: 'camera' }, IFD3: { GPSLongitude: '2/1 3/1 4/1', GPSLongitudeRef: 'E' } }).jpeg().toBuffer();
    assert.ok((await sharp(photo).metadata()).exif);
    const kept = await c.convert('place.jpg', photo, 'jpg');
    assert.ok(kept.warnings.some((w) => w.includes('GPS')));
    assert.ok((await sharp(kept.bytes).metadata()).exif);
    const editedPdf = await c.convert('place.jpg', photo, 'pdf', { grayscale: true });
    assert.ok(!editedPdf.bytes.includes('Exif'));
    assert.ok(!editedPdf.warnings.some((w) => w.includes('GPS')));
    const share = STARTER_PRESET_TEMPLATES.find((preset) => preset.id === 'starter-share');
    assert.equal(share.options.stripMetadata, true);
    for (const targetSizeKB of [undefined, 24]) {
      const clean = await c.convert('place.jpg', photo, share.targetFormat, { ...share.options, targetSizeKB });
      const meta = await sharp(clean.bytes).metadata();
      assert.deepEqual([meta.width, meta.height], [320, 240]);
      assert.equal(meta.exif, undefined);
      assert.equal(meta.xmp, undefined);
      assert.equal(meta.iptc, undefined);
      assert.deepEqual(clean.warnings, []);
    }
  });

  it('refuses to register a share result if the encoder leaves location data on disk', async (t) => {
    const photo = await sharp({ create: { width: 30, height: 30, channels: 3, background: '#456' } })
      .withExif({ IFD3: { GPSLatitude: '1/1 2/1 3/1', GPSLatitudeRef: 'N' } }).jpeg().toBuffer();
    const before = c.manager.outputs.size;
    const write = sharp.prototype.toFile;
    t.mock.method(sharp.prototype, 'toFile', async function (file, ...args) {
      const info = await write.call(this, file, ...args);
      await fs.writeFile(file, photo);
      return info;
    });
    await assert.rejects(c.convert('place.jpg', photo, 'jpg', { stripMetadata: true }), /拍摄信息/);
    assert.equal(c.manager.outputs.size, before);
  });

  it('reports both resizing and overshooting a byte limit when metadata alone exceeds the limit', async () => {
    const photo = await sharp({ create: { width: 400, height: 300, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 50 } } })
      .withExif({ IFD0: { ImageDescription: 'a'.repeat(2500) } }).jpeg().toBuffer();
    const compressed = await c.convert('large.jpg', photo, 'jpg', { targetSizeKB: 1 });
    assert.ok(compressed.bytes.length > 1024);
    assert.ok((await sharp(compressed.bytes).metadata()).width < 400);
    assert.ok(compressed.warnings.some((w) => w.includes('仍大于目标')));
    assert.ok(compressed.warnings.some((w) => /从 400×300 缩小为 \d+×\d+/.test(w)));
  });

  it('mentions the place in a photo and removes it on request', async () => {
    const photo = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#456' } })
      .withExif({ IFD0: { Make: 'x' }, IFD3: { GPSLatitude: '1/1 2/1 3/1', GPSLatitudeRef: 'N' } })
      .jpeg()
      .toBuffer();
    for (const target of ['webp', 'pdf']) {
      const kept = await c.convert('p.jpg', photo, target);
      assert.ok(kept.warnings.some((w) => w.includes('GPS')), target);
      const stripped = await c.convert('p.jpg', photo, target, { stripMetadata: true });
      assert.deepEqual(stripped.warnings, []);
      assert.equal(stripped.bytes.includes('Exif'), false, target);
    }
  });

  it('does not start a worker if cancelled while preparing its directory', async (t) => {
    const controller = new AbortController();
    const spawn = t.mock.method(ChildProcess.prototype, 'spawn');
    const pending = runInOwnProcess({
      engine: 'image', sourceFormat: 'jpg', targetFormat: 'avif', options: {},
      tempDir: c.manager.tempRoot, inputPath: path.join(c.work, 'unused.jpg'), outputPath: path.join(c.work, 'unused.avif'),
    }, String, undefined, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: 'ConversionCancelledError' });
    assert.equal(spawn.mock.callCount(), 0);
    assert.deepEqual((await fs.readdir(c.manager.tempRoot)).filter(f => f.startsWith('image-')), []);
  });

  it('refuses to move an uninterruptible job back into the app if the worker cannot start', async t => {
    t.mock.method(ChildProcess.prototype, 'spawn', function () {
      process.nextTick(() => this.emit('error', Object.assign(new Error('cannot start worker'), { code: 'EACCES' })));
    });
    const upload = await c.manager.registerUpload(largePhoto, 'large.jpg', 'jpg', '');
    await assert.rejects(c.manager.runConversion(upload.id, 'avif', {}, 'no-worker'), { code: 'EACCES' });
    assert.ok(!c.manager.outputs.has('no-worker'));
    assert.deepEqual((await fs.readdir(c.manager.tempRoot)).filter(name => name.startsWith('image-')), []);
  });

  it('terminates a native-only image worker at the cancellation request and waits for it to close', async t => {
    const kill = t.mock.method(ChildProcess.prototype, 'kill');
    const controller = new AbortController();
    let sent;
    const result = runInOwnProcess({
      engine: 'image', sourceFormat: 'jpg', targetFormat: 'avif', options: {},
      tempDir: c.manager.tempRoot, inputPath: largePhoto, outputPath: path.join(c.work, 'stopped.avif'),
    }, String, () => {
      if (controller.signal.aborted) return;
      controller.abort();
      sent = kill.mock.calls.find(call => call.arguments[0] === 'SIGKILL');
    }, controller.signal);
    await assert.rejects(result, { name: 'ConversionCancelledError' });
    assert.ok(sent?.result, 'the encoder must be signalled before abort returns');
    assert.ok(sent.this.exitCode !== null || sent.this.signalCode !== null);
    assert.deepEqual((await fs.readdir(c.manager.tempRoot)).filter(name => name.startsWith('image-')), []);
  });

  it('keeps the original two-second wall-clock limit through cancellation and cleanup', async () => {
    const upload = await c.manager.registerUpload(largePhoto, 'large.jpg', 'jpg', '');
    const run = c.manager.runConversion(upload.id, 'avif', {}, 'job-large').then(() => 'finished', (err) => err.name);
    await new Promise((r) => setTimeout(r, 1500));
    const cancelled = Date.now();
    assert.equal(c.manager.cancelJob('job-large'), true);
    assert.equal(await run, 'ConversionCancelledError');
    assert.ok(Date.now() - cancelled < 2000);
    assert.deepEqual(await fs.readdir(c.manager.outputsDir).then((l) => l.filter((f) => f.includes('large'))), []);
    assert.deepEqual((await fs.readdir(c.manager.tempRoot)).filter((f) => f.startsWith('image-')), []);
  });

  it('really stops a long encoding when it is cancelled', { timeout: 60_000 }, async (t) => {
    const upload = await c.manager.registerUpload(largePhoto, 'large.jpg', 'jpg', '');
    const encoding = Promise.withResolvers();
    const started = ({ progress, stageMessage }) => {
      if (progress < 100 && stageMessage.includes('AVIF')) encoding.resolve('encoding');
    };
    c.manager.events.on('job-large', started);
    t.after(() => c.manager.events.off('job-large', started));
    const run = c.manager.runConversion(upload.id, 'avif', {}, 'job-large').then(() => 'finished', (err) => err.name);
    assert.equal(await Promise.race([encoding.promise, run]), 'encoding');

    // Advance only the cancellation deadline. Use the real kill and wait for the OS to reap the worker.
    const kill = t.mock.method(ChildProcess.prototype, 'kill');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      assert.equal(c.manager.cancelJob('job-large'), true);
      t.mock.timers.tick(1999);
    } finally {
      t.mock.timers.reset();
    }
    const stop = kill.mock.calls.find(call => call.arguments[0] === 'SIGKILL');
    assert.ok(stop?.result, 'the running encoder must receive a termination signal within two seconds');
    assert.equal(await run, 'ConversionCancelledError');
    assert.ok(stop.this.exitCode !== null || stop.this.signalCode !== null, 'the encoder is still running');
    assert.deepEqual(await fs.readdir(c.manager.outputsDir).then((l) => l.filter((f) => f.includes('large'))), []);
    assert.deepEqual((await fs.readdir(c.manager.tempRoot)).filter((f) => f.startsWith('image-')), []);
  });

  it('gets the same result from the separate process', async () => {
    const { bytes, result } = await c.convert('large.jpg', largePhoto, 'jpg', { targetSizeKB: 900, width: 2600 });
    assert.equal((await sharp(bytes).metadata()).width <= 2600, true);
    assert.ok(result.outputSize <= 900 * 1024);
  });
});

describe('Sound and video', () => {
  let c;
  let tone;
  before(async () => {
    c = await createConverter('media');
    tone = path.join(c.work, 'tone.wav');
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=d=2', '-c:a', 'pcm_s24le', '-metadata', 'title=Tone', tone]);
  });
  after(() => c.dispose());
  const audio = async (file) => (await probeStreams(file)).find((s) => s.type === 'audio');

  it('keeps the depth of lossless sound', async () => {
    for (const target of ['wav', 'aiff', 'flac']) {
      const { outputPath } = await c.convert('tone.wav', tone, target);
      assert.equal((await audio(outputPath)).bitDepth, 24, target);
    }
  });

  it('takes cover, title and artist along', async () => {
    const cover = path.join(c.work, 'cover.jpg');
    await sharp({ create: { width: 60, height: 60, channels: 3, background: '#a33' } }).jpeg().toFile(cover);
    const song = path.join(c.work, 'song.mp3');
    await runFfmpeg(['-y', '-i', tone, '-i', cover, '-map', '0', '-map', '1', '-c:v', 'copy', '-disposition:v', 'attached_pic', '-c:a', 'libmp3lame', song]);
    for (const target of ['flac', 'm4a', 'mp3', 'aiff']) {
      const { outputPath, warnings } = await c.convert('song.mp3', song, target, { trimStart: 1 });
      const streams = await probeStreams(outputPath);
      assert.deepEqual([streams.filter((s) => s.isCover).length, warnings], [1, []], target);
      assert.ok((await fs.readFile(outputPath)).includes('Tone'), `${target} keeps the title`);
    }
    if (!(await hasVorbis())) return;
    const ogg = await c.convert('song.mp3', song, 'ogg');
    assert.match(ogg.warnings.join(), /封面/);
    const back = await c.convert('song.ogg', ogg.bytes, 'mp3');
    assert.ok(back.bytes.includes('Tone'), 'Ogg keeps its tags with the track');
  });

  it('cuts frames and clips only where there is something, in the size asked for', async () => {
    const video = path.join(c.work, 'clip.mp4');
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=1:r=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
    const late = await c.convert('clip.mp4', video, 'jpg', { frameTime: 60, width: 320 });
    assert.match(late.warnings.join(), /最后一帧/);
    assert.equal((await sharp(late.bytes).metadata()).width, 320);
    const [low, high] = await Promise.all([10, 95].map((quality) => c.convert('clip.mp4', video, 'jpg', { quality })));
    assert.ok(low.bytes.length * 2 < high.bytes.length);
    const gif = await c.convert('clip.mp4', video, 'gif', { resolution: '720p', trimEnd: 0.3 });
    assert.deepEqual([gif.result.metadata.width, gif.result.metadata.height], [1280, 720]);
    for (const target of ['mp4', 'gif', 'webm']) {
      await assert.rejects(c.convert('clip.mp4', video, target, { trimStart: 30, trimEnd: 40 }), /片长只有 1 秒/);
    }
    await assert.rejects(c.convert('clip.mp4', video, 'mp3'), /没有声音/);
  });
});

describe('Data and code', () => {
  let c;
  before(async () => (c = await createConverter('data')));
  after(() => c.dispose());
  const convert = async (name, content, target, options) => (await c.convert(name, Buffer.from(content), target, options)).text;

  it('passes long integers on digit by digit', async () => {
    const id = '1234567890123456789';
    for (const target of ['json', 'yaml', 'toml', 'xml', 'csv', 'sql', 'ini', 'env', 'ndjson']) {
      assert.ok((await convert('a.json', `{"id":${id},"n":[1]}`, target)).includes(id), `json -> ${target}`);
    }
    for (const [name, content] of [['a.yaml', `id: ${id}\n`], ['a.toml', `id = ${id}\n`], ['a.ndjson', `{"id":${id}}\n{"id":2}\n`]]) {
      assert.ok((await convert(name, content, 'json')).includes(`"id": ${id}`), name);
    }
    const sheet = XLSX.read((await c.convert('a.json', `[{"id":${id}}]`, 'xlsx')).bytes);
    assert.equal(sheet.Sheets[sheet.SheetNames[0]].A2.v, id);
  });

  it('keeps decimal tokens numeric through JSON formatting, key sorting and NDJSON', async () => {
    const source = '{"weight":1e-325,"prices":[987654321098765.43,3.14159265358979323846],"nested":{"n":1e+400}}';
    const formatted = await c.convert('a.json', source, 'json', { pretty: false, sortKeys: true });
    assert.equal(formatted.text, '{"nested":{"n":1e+400},"prices":[987654321098765.43,3.14159265358979323846],"weight":1e-325}');
    assert.deepEqual(formatted.warnings, []);
    const lines = await convert('a.json', '[' + source + ',{"n":1.2345678901234567}]', 'ndjson');
    assert.equal(lines, source + '\n{"n":1.2345678901234567}\n');
    assert.equal(await convert('a.ndjson', lines, 'json', { pretty: false }), '[' + source + ',{"n":1.2345678901234567}]');
    assert.equal(await convert('a.json', '{"v":1e-325}', 'ndjson'), '{"key":"v","value":1e-325}\n');
    const tables = await convert('a.json', '{"a":[{"v":1},1e-325],"b":[{"v":2}]}', 'ndjson');
    assert.ok(tables.includes('{"_table":"a","value":1e-325}'), tables);
  });

  it('only warns for changed numeric values when the target uses native numbers', async () => {
    const rounded = await c.convert('a.json', '{"amount":987654321098765.43,"x":1e-325,"pi":3.14159265358979323846,"y":1.20e-2}', 'yaml');
    assert.match(rounded.warnings.join(), /3 个数字.*精度/);
    assert.deepEqual((await c.convert('a.json', '{"n":1.00,"v":1.2e+3,"x":0.012}', 'yaml')).warnings, []);
  });

  it('keeps all distinct dotenv names, including punctuation, case and leading digits', async () => {
    const entries = ['API-URL=first', 'API_URL=second', 'API.URL=third', 'api_url=fourth', '1A=5', '_1A=6', '__proto__=7'];
    for (const sortKeys of [false, true]) {
      const input = entries.join('\n') + '\n';
      const saved = await convert('a.env', input, 'env', { sortKeys });
      assert.deepEqual(saved.trim().split('\n').sort(), [...entries].sort());
      assert.deepEqual(JSON.parse(await convert('b.env', saved, 'json')), JSON.parse(await convert('a.env', input, 'json')));
      entries.reverse();
    }
  });

  it('keeps multiline INI values on one line without interpreting ordinary backslashes', async () => {
    const fields = {
      message: 'first\nsecond', code: '00123', property: 'line\r\n\r\n[section]\nx=y',
      list: ['foo\r"bar"', ' empty '], path: 'C:\\new\\test', section: { item: 'a\nb', literal: '\\n' },
      unicode: 'a\nb\u2028c\u2029d', control: 'left\u0000right',
    };
    const ini = await convert('notes.json', JSON.stringify(fields), 'ini');
    assert.doesNotMatch(ini, /^(second|x=y)$|[\u2028\u2029\x00]/m);
    assert.deepEqual(JSON.parse(await convert('notes.ini', ini, 'json')), fields);
    const again = await convert('notes.ini', ini.replaceAll('\n', '\r\n'), 'ini');
    assert.deepEqual(JSON.parse(await convert('notes.ini', again, 'json')), fields);
    assert.deepEqual(JSON.parse(await convert('p.ini', 'path = "C:\\new\\test"\n', 'json')), { path: fields.path });
    for (const key of ['#key', ';note', 'multi=field', 'as: key', ' trailing ', '', '[section]']) {
      await assert.rejects(convert('a.json', JSON.stringify({ [key]: 'a\nb' }), 'ini'), /INI.*键名/);
    }
    for (const input of [{ 'key\nsecond': 'x' }, { 'name\r\nanother': { option: '1' } }, { 'a\u2028b': 'x' }, { 'a\u2029b': { field: 'x' } }]) {
      await assert.rejects(convert('a.json', JSON.stringify(input), 'ini'), /INI.*换行/);
    }
  });

  it('reads files with several YAML documents, repeated sections and quoted variables', async () => {
    assert.deepEqual(JSON.parse(await convert('k.yaml', 'a: 1\n---\nb: 2\n---\n', 'json')), [{ a: 1 }, { b: 2 }]);
    assert.equal(await convert('k.yaml', 'a: 1\n---\nb: 2\n', 'yaml'), 'a: 1\n---\nb: 2\n');
    const ini = "[remote]\nurl=a\n[core]\nskip-x\n[remote]\nurl=b\nname=it's\n[constructor]\na=1\n";
    assert.deepEqual(JSON.parse(await convert('g.ini', ini, 'json')), {
      remote: { url: ['a', 'b'], name: "it's" },
      core: { 'skip-x': null },
      constructor: { a: '1' },
    });
    assert.equal(await convert('g.ini', '[r]\nurl=a\n[r]\nurl=b\nskip\n', 'ini'), '[r]\nurl = a\nurl = b\nskip');
    const env = `export A="x\\ny"\nB='x # y'\nC=plain # comment\nKEY="1\n2"\nP=C:\\new\n`;
    assert.deepEqual(JSON.parse(await convert('e.env', env, 'json')), { A: 'x\ny', B: 'x # y', C: 'plain', KEY: '1\n2', P: 'C:\\new' });
  });

  it('derives types from all samples, with a name for every shape', async () => {
    const data = { users: [{ id: 1, addr: { city: 'x' } }, { id: 'b', addr: { city: 'y' } }], addr: { street: 's' }, none: null, '名称': 'x', 'a-b': [] };
    const types = await convert('t.json', JSON.stringify(data), 'ts');
    assert.match(types, /id: number \| string;/);
    assert.match(types, /interface Addr \{\n  city: string;\n\}/);
    assert.match(types, /interface MutaboRootAddr \{\n  street: string;\n\}/);
    assert.match(types, /名称: string;\n  "a-b": unknown\[\];/);
    assert.match(await convert('t.json', '[{"a":1},{"a":null,"b":true}]', 'ts'), /a: number \| null;\n  b\?: boolean;/);
  });

  it('formats and minifies CSS without changing what it means', async () => {
    const css = '/* head */.a :hover,.b>.c{background:url(data:image/png;base64,AA==);content:"a;b{c}"}a:hover{width:calc(1px + 2px)}:root{--x:{a:b;c:d};--y: a , b}.n{color:red;&:hover{x:y}}';
    const pretty = await convert('a.css', css, 'css');
    assert.match(pretty, /^\/\* head \*\/\n\.a :hover,\n\.b > \.c \{\n  background: url\(data:image\/png;base64,AA==\);\n  content: "a;b\{c\}";\n\}\n/);
    assert.match(pretty, /--x: \{a:b;c:d\};\n  --y: a , b;/);
    assert.match(pretty, /color: red;\n\n  &:hover \{\n    x: y;/);
    assert.equal(await convert('a.css', pretty, 'css'), pretty, 'formatting twice changes nothing');
    const small = await convert('a.css', css, 'css', { pretty: false });
    assert.equal(await convert('a.css', pretty, 'css', { pretty: false }), small);
    assert.ok(small.startsWith('.a :hover,.b>.c{background:url(data:image/png;base64,AA==);content:"a;b{c}"}a:hover{width:calc(1px + 2px)}'), small);
    assert.match((await c.convert('a.css', '.a{b:c', 'css')).warnings.join(), /大括号/);
  });

  it('decodes the usual spellings of hex and Base64 and refuses anything else', async () => {
    for (const hex of ['48 69', '4869', '0x48, 0x69', '\\x48\\x69', '48:69', '486\n9']) assert.equal(await convert('h.hex', hex, 'txt'), 'Hi', hex);
    for (const b64 of ['SGk=', 'SGk', ' SG\nk= ', 'data:text/plain;charset=utf-8;base64,SGk=']) assert.equal(await convert('b.b64', b64, 'hex'), '48 69', b64);
    await assert.rejects(c.convert('h.hex', 'hello', 'txt'), /不是十六进制/);
    await assert.rejects(c.convert('h.hex', '48 6', 'txt'), /奇数/);
    await assert.rejects(c.convert('b.b64', 'SGVsb!!G8=', 'txt'), /不是 Base64/);
    await assert.rejects(c.convert('b.b64', 'SGVsb', 'txt'), /不完整/);
    await assert.rejects(c.convert('b.b64', 'iVBORw0KGgoAAAANSUhEUg==', 'txt'), /二进制/);
  });
});

describe('Archives', () => {
  let c;
  let dir;
  const modified = new Date(2020, 4, 6, 7, 8, 10);
  before(async () => {
    c = await createConverter('archives');
    dir = path.join(c.work, 'src');
    await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
    await fs.writeFile(path.join(dir, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
    await fs.writeFile(path.join(dir, 'sub', 'note.txt'), 'x', { mode: 0o640 });
    for (const file of ['run.sh', 'sub/note.txt']) await fs.utimes(path.join(dir, file), modified, modified);
    await tar.create({ file: path.join(c.work, 'a.tar'), cwd: dir }, ['run.sh', 'sub']);
  });
  after(() => c.dispose());

  /** name -> [time, permissions] */
  async function inspectZip(bytes) {
    const zip = await JSZip.loadAsync(bytes);
    const local = (d) => new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
    return Object.fromEntries(Object.values(zip.files).map((f) => [f.name, [local(f.date).getTime(), f.unixPermissions & 0o777]]));
  }
  async function inspectTar(file) {
    const found = {};
    await tar.list({ file, onReadEntry: (e) => (found[e.path] = [e.mtime.getTime(), e.mode & 0o777]) });
    return found;
  }

  it('keep the time and the permissions of every file', async () => {
    const expected = { 'run.sh': [modified.getTime(), posix ? 0o755 : 0o666], 'sub/note.txt': [modified.getTime(), posix ? 0o640 : 0o666] };
    const zip = await c.convert('a.tar', path.join(c.work, 'a.tar'), 'zip');
    const inZip = await inspectZip(zip.bytes);
    for (const [name, value] of Object.entries(expected)) assert.deepEqual(inZip[name], value, `zip ${name}`);
    const back = await c.convert('a.zip', zip.bytes, 'targz');
    const inTar = await inspectTar(back.outputPath);
    for (const [name, value] of Object.entries(expected)) assert.deepEqual(inTar[name], value, `tar.gz ${name}`);
    if (posix) {
      const seven = await c.convert('a.zip', zip.bytes, '7z');
      const again = await c.convert('a.7z', seven.bytes, 'zip');
      assert.deepEqual((await inspectZip(again.bytes))['run.sh'], expected['run.sh'], 'by way of 7z');
    }
  });

  it('names what was inside a .gz file', async () => {
    const zip = await c.convert('data.csv.gz', zlib.gzipSync('a,b\n1,2\n'), 'zip');
    assert.deepEqual(Object.keys(await inspectZip(zip.bytes)), ['data.csv']);
  });

  it('pack a single file with its time', async () => {
    const packed = await Promise.all(
      ['zip', 'gz', 'tar', 'targz'].map((format) =>
        packSingleFileToArchive(path.join(dir, 'run.sh'), 'run.sh', format, path.join(c.work, `single.${format}`), {}, c.work)
      )
    );
    assert.deepEqual((await inspectZip(await fs.readFile(packed[0].outputPath)))['run.sh'][0], modified.getTime());
    assert.equal(zlib.gunzipSync(await fs.readFile(packed[1].outputPath)).toString(), '#!/bin/sh\n');
    for (const at of [2, 3]) assert.deepEqual((await inspectTar(packed[at].outputPath))['run.sh'][0], modified.getTime());
  });
});
