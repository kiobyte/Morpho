// Files and web pages come from strangers: they must not run code, call out, or reach the rest of the computer.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { findHeadlessBrowser } from '../dist-server/server/engines/docEngine.js';
import { WIN_FFMPEG_ZIP, WIN_FFMPEG_7Z, configureFfmpegDirectories, extractFfmpegZip, ffmpegInstaller, ffmpegUpdate } from '../dist-server/server/engines/ffmpegLocator.js';
import { detectFfmpeg, resetFfmpegCache } from '../dist-server/server/engines/mediaEngine.js';
import { configureDownloads, downloadPinned } from '../dist-server/server/engines/pinnedDownload.js';
import { WIN_7ZR, WIN_7ZIP_SETUP, configureSevenZipDirectories, detectSevenZip, sevenZipInstaller, sevenZipUpdate } from '../dist-server/server/engines/sevenZipLocator.js';
import { InstallCancelledError, ToolInstaller } from '../dist-server/server/engines/toolInstaller.js';
import { startMutaboServer } from '../dist-server/server/createApp.js';
import { createConverter } from './helpers/convert.mjs';

const require = createRequire(import.meta.url);

/** A local server that writes down every request it gets. */
async function listen(answer) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    answer(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    requests,
    url: (name) => `http://127.0.0.1:${port}/${name}`,
    close: () => new Promise((resolve) => (server.close(resolve), server.closeAllConnections())),
  };
}

describe('Untrusted documents', () => {
  let converter;
  let outside;
  before(async () => {
    converter = await createConverter('security');
    outside = await listen((_req, res) => res.setHeader('Content-Type', 'text/html').end('<h1>OUTSIDE PAGE</h1>'));
  });
  after(async () => {
    await converter.dispose();
    await outside.close();
  });

  it('prints to PDF without contacting anyone, running scripts or losing text', { timeout: 60_000 }, async (t) => {
    if (!findHeadlessBrowser()) return t.skip('No Chrome or Edge is installed');
    const { url } = outside;
    const html = `<!--<head>--><!doctype html><html><head><title>t</title>
      <META/http-equiv="&#114;efresh" content="0;url=${url('refresh')}"><base href="${url('base/')}">
      <link rel="stylesheet" href="${url('style')}"><link rel="preconnect" href="${url('')}"></head>
      <body><p>set online = true</p><img src="${url('image')}"><iframe src="${url('frame')}"></iframe>
      <object data="${url('object')}"></object><script>document.body.append('SCRIPT RAN')</script>
      <img src="x" onerror="document.body.append('HANDLER RAN')"><p>last line</p></body></html>`.replace(/^ +/gm, '');
    for (const [name, content] of [['page.html', html], ['note.md', `# Title\n\nset online = true\n\n${html}`]]) {
      const { result, outputPath } = await converter.convert(name, content, 'pdf');
      assert.match(result.engineUsed, /Chromium/);
      const { text } = await converter.convert('printed.pdf', outputPath, 'txt', { ocrMode: 'off' });
      assert.match(text, /set online = true[\s\S]*last line/, name);
      assert.doesNotMatch(text, /RAN|OUTSIDE/, name);
    }
    assert.deepEqual(outside.requests, []);
  });

  it('switches scripts off in web pages made from Markdown', async () => {
    const { text, warnings } = await converter.convert('a.md', '# Hi\n\n<script>alert(1)</script>\n\n<meta http-equiv="refresh" content="0;url=//x.test">\n\n`<script>`', 'html');
    const policy = text.indexOf(`<meta http-equiv="Content-Security-Policy" content="script-src 'none'`);
    assert.ok(policy > 0 && policy < text.indexOf('<title>'));
    assert.match(text, /<meta http-equiv="x-disabled" http-equiv="refresh"/); // the first attribute wins
    assert.match(warnings.join(), /脚本.*已停用/);
    assert.deepEqual((await converter.convert('b.md', 'just `<script>` in code', 'html')).warnings, []);
  });

  it('does not look for pictures outside this computer', async () => {
    const page = '<h1>x</h1><img src="%5C%5Cserver%5Cshare%5Ca.png"><img src="//server/share/a.png"><img src="file://server/a.png">';
    const started = Date.now();
    const { warnings } = await converter.convert('shares.html', page, 'docx');
    assert.match(warnings.join(), /3/);
    assert.ok(Date.now() - started < 5000, 'waited for a network share');
  });

  it('reads workbooks that try to change built-in objects (CVE-2023-30533)', async () => {
    const wb = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['name'], ['Ann']]);
    sheet.A1.c = [{ a: 'x', t: 'polluted' }];
    XLSX.utils.book_append_sheet(wb, sheet, 'S');
    const zip = await JSZip.loadAsync(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    const [name] = Object.keys(zip.files).filter((entry) => /comments\d+\.xml$/.test(entry));
    zip.file(name, (await zip.file(name).async('string')).replace('ref="A1"', 'ref="__proto__"'));
    try {
      const { text } = await converter.convert('evil.xlsx', await zip.generateAsync({ type: 'nodebuffer' }), 'json');
      assert.deepEqual(JSON.parse(text), [{ name: 'Ann' }]);
      assert.equal({}.c, undefined);
    } finally {
      delete Object.prototype.c;
    }
  });

  it('points out formulas in CSV files, and quotes them on request', async () => {
    const rows = [
      { name: "=cmd|' /C calc'!A0", phone: '+86 138-0000', at: '@SUM(1)', amount: '-5.20', rate: '+1,200.5', note: 'a=b' },
      { name: 'plain', phone: '-', at: '', amount: '-1e5', rate: '.5', note: '' },
    ];
    const asIs = await converter.convert('rows.json', JSON.stringify(rows), 'csv');
    assert.match(asIs.text, /\n=cmd/);
    assert.match(asIs.warnings.join(), /有 4 个单元格.*防止公式运行/);
    const safe = await converter.convert('rows.json', JSON.stringify(rows), 'csv', { csvBlockFormulas: true });
    assert.match(safe.text, /\n'=cmd\|' \/C calc'!A0,'\+86 138-0000,'@SUM\(1\),-5\.20,"\+1,200\.5",a=b/);
    const plain = await converter.convert('plain.json', '[{"a":"-5","b":"x@y.z"}]', 'tsv');
    assert.deepEqual(plain.warnings, []);
  });
});

describe('Downloaded programs', () => {
  it('extracts just FFmpeg, ffprobe and the license when 7-Zip cannot run', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo zip-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const archive = path.join(dir, 'tools.zip');
    const out = path.join(dir, 'unpacked');
    await fs.mkdir(out);
    const save = async () => fs.writeFile(archive, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    const zip = new JSZip();
    zip.file('build/bin/ffmpeg.exe', 'encoder').file('build/LICENSE', 'terms').file('../other.exe', 'unrelated');
    await save();
    const { signal } = new AbortController();
    await assert.rejects(extractFfmpegZip(archive, out, signal), /ffprobe/);
    assert.deepEqual(await fs.readdir(out), []);
    zip.file('build/bin/ffprobe.exe', 'probe');
    await save();
    await assert.rejects(extractFfmpegZip(archive, out, AbortSignal.abort()), { name: 'AbortError' });
    await extractFfmpegZip(archive, out, signal);
    assert.deepEqual((await fs.readdir(out)).sort(), ['LICENSE', 'ffmpeg.exe', 'ffprobe.exe']);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['tools.zip', 'unpacked']);
    assert.equal(await fs.readFile(path.join(out, 'ffprobe.exe'), 'utf8'), 'probe');
    zip.file('other/ffmpeg.exe', 'second encoder');
    await save();
    await assert.rejects(extractFfmpegZip(archive, out, signal), /ffmpeg\.exe/);
    assert.equal(await fs.readFile(path.join(out, 'ffmpeg.exe'), 'utf8'), 'encoder');
  });

  it('pins every installer and bootstrap mirror to a specific release', () => {
    for (const file of [WIN_FFMPEG_7Z, WIN_FFMPEG_ZIP, WIN_7ZR, WIN_7ZIP_SETUP]) {
      assert.match(file.sha256, /^[a-f0-9]{64}$/, file.fileName);
      const mirrors = file.mirrors.map((address) => new URL(address));
      assert.ok(new Set(mirrors.map((url) => url.hostname)).size >= 2, file.fileName);
      for (const url of mirrors) {
        assert.equal(url.protocol, 'https:');
        assert.ok(url.pathname.split('/').includes(file.fileName), url.href);
        // 7zr.exe has no version in its name. A "latest" mirror breaks the digest at the next release.
        assert.match(url.pathname, /(?:^|[/-])v?\d+(?:\.\d+)+(?:[/-]|$)|\/7z\d{4}-/, url.href);
      }
    }
  });

  it('are only kept when their content is the expected one', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-pinned-'));
    const mirror = await listen((req, res) => {
      if (req.url === '/missing') res.writeHead(404).end();
      else res.end(req.url === '/good' ? 'the real program' : 'something else');
    });
    const target = path.join(dir, 'tool.exe');
    const file = (...names) => ({
      fileName: 'tool.exe',
      sha256: createHash('sha256').update('the real program').digest('hex'),
      mirrors: names.map(mirror.url),
    });
    try {
      await downloadPinned(file('missing', 'tampered', 'good'), target);
      assert.equal(await fs.readFile(target, 'utf-8'), 'the real program');
      assert.deepEqual(mirror.requests, ['/missing', '/tampered', '/good']);
      await downloadPinned(file('missing'), target);
      assert.equal(mirror.requests.length, 3, 'nothing is fetched twice');
      await assert.rejects(downloadPinned(file('missing', 'tampered'), path.join(dir, 'other.exe')), /HTTP 404.*SHA-256/);
    } finally {
      await mirror.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('go on where the line broke, and leave nothing behind when they are called off', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-pinned-'));
    const content = Buffer.alloc(400_000, 'the real program ');
    const ranges = [];
    const mirror = await listen((req, res) => {
      const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
      ranges.push(from);
      if (from) res.writeHead(206, { 'Content-Range': `bytes ${from}-${content.length - 1}/${content.length}`, 'Content-Length': content.length - from });
      else res.writeHead(200, { 'Content-Length': content.length });
      if (req.url === '/hangs') return res.write(content.subarray(0, 1000));
      // The line breaks twice on the way
      if (ranges.length < 3) res.write(content.subarray(from, from + 100_000), () => setTimeout(() => res.destroy(), 50));
      else res.end(content.subarray(from));
    });
    const file = (name) => ({ fileName: 'tool.exe', sha256: createHash('sha256').update(content).digest('hex'), mirrors: [mirror.url(name)] });
    try {
      const target = path.join(dir, 'tool.exe');
      const seen = [];
      await downloadPinned(file('breaks'), target, { onChunk: (done, total) => seen.push(done / total) });
      assert.ok((await fs.readFile(target)).equals(content));
      assert.equal(ranges[0], 0);
      assert.ok(ranges[1] > 0 && ranges[2] > ranges[1], `went on from ${ranges}`);
      assert.equal(seen.at(-1), 1);

      const installer = new ToolInstaller('tool', () => dir, (context) => context.download(file('hangs'), 0, 100));
      const cancelled = installer.start();
      assert.equal(installer.start(), cancelled, 'one at a time');
      setTimeout(() => installer.cancel(), 200);
      await assert.rejects(cancelled, InstallCancelledError);
      assert.deepEqual(await fs.readdir(dir), ['tool.exe']);
    } finally {
      await mirror.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('can be fetched and run', { skip: !(process.platform === 'win32' && process.env.CI), timeout: 600_000 }, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-tools-'));
    configureFfmpegDirectories({ managedDir: dir });
    configureSevenZipDirectories({ managedDir: dir });
    const fetched = [];
    configureDownloads((url, init) => {
      fetched.push(url);
      return fetch(url, init);
    });
    try {
      await sevenZipInstaller.start();
      const sevenZip = await detectSevenZip(true);
      assert.equal(sevenZip.source, 'managed');
      assert.equal(sevenZipUpdate(sevenZip), undefined, `${sevenZip.version} is the current one`);
      await ffmpegInstaller.start();
      resetFfmpegCache();
      const { source, version } = await detectFfmpeg();
      assert.equal(source, 'managed');
      assert.equal(ffmpegUpdate(source, version), undefined, `${version} is the current one`);
      assert.equal(ffmpegUpdate('managed', 'ffmpeg version 8.0-essentials_build-www.gyan.dev'), '9.1');
      assert.deepEqual((await fs.readdir(dir)).sort(), ['7-Zip-License.txt', '7z.dll', '7z.exe', 'FFmpeg-License.txt', 'ffmpeg.exe', 'ffprobe.exe']);
      assert.ok(!fetched.some((url) => url.endsWith('.zip')), `the small build does: ${fetched}`);
    } finally {
      configureDownloads();
      configureFfmpegDirectories({ managedDir: path.join(dir, 'gone') });
      configureSevenZipDirectories({ managedDir: path.join(dir, 'gone') });
      resetFfmpegCache();
      await detectSevenZip(true);
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

describe('Local engine', () => {
  let dir;
  let engine;
  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-engine-'));
    engine = await startMutaboServer({ projectRoot: process.cwd(), port: 0, userDataDir: dir });
  });
  after(async () => {
    await engine.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('answers every failure with JSON, without file paths or stack traces', async () => {
    const json = { 'Content-Type': 'application/json' };
    const cases = [
      ['/api/convert', { method: 'POST', headers: json, body: '{"broken' }, 400],
      ['/api/convert', { method: 'POST' }, 400],
      ['/api/upload-text', { method: 'POST', headers: json, body: JSON.stringify({ content: 'x'.repeat(51 * 1024 * 1024) }) }, 413],
      ['/api/preview/upload/%E0%A4%A', {}, 400],
      ['/api/nothing-here', {}, 404],
      ['/api/nothing-here', { method: 'POST' }, 404],
    ];
    for (const [route, init, status] of cases) {
      const resp = await fetch(engine.url + route, init);
      const body = await resp.text();
      assert.equal(resp.status, status, `${route}: ${body.slice(0, 200)}`);
      assert.deepEqual(Object.keys(JSON.parse(body)), ['error']);
      assert.doesNotMatch(body, /node_modules|\.js|at |[\\/](home|Users|tmp)/, route);
    }
  });

  it('only lets its own pages run in the window, and nobody frame them', async () => {
    const page = await fetch(engine.url);
    const policy = page.headers.get('content-security-policy');
    assert.match(policy, /default-src 'self'/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /script-src|unsafe-eval/); // scripts fall back to 'self'
    assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(page.headers.get('x-powered-by'), null);
  });

  it('reports the folders results go to', async () => {
    const watched = path.join(dir, 'in');
    await fs.mkdir(watched);
    assert.deepEqual(engine.watchManager.outputFolders(), []);
    await engine.watchManager.create({ name: 'r', watchDir: watched, targetFormat: 'webp', enabled: false });
    assert.deepEqual(engine.watchManager.outputFolders(), [path.join(watched, 'Mutabo Output')]);
  });
});

describe('Desktop bridge', () => {
  const { isAppPage, isPlainFolderName, isTrustedCaller } = require('../dist-electron/trust.js');
  const app = 'http://127.0.0.1:4000';

  it('knows its own pages by origin', () => {
    for (const url of [app, `${app}/`, `${app}/?mode=quick-overlay`]) assert.equal(isAppPage(url, app), true, url);
    for (const url of [
      `${app}@evil.example/`,
      `${app}0/`,
      'http://127.0.0.1:4001/',
      'https://127.0.0.1:4000/',
      `${app}/api/preview/output/x`,
      'file:///C:/a.html',
      'data:text/html,x',
      'about:blank',
      '',
    ]) {
      assert.equal(isAppPage(url, app), false, url);
    }
  });

  it('serves only the top frame of the app', () => {
    assert.equal(isTrustedCaller({ url: `${app}/`, parent: null }, app), true);
    assert.equal(isTrustedCaller({ url: `${app}/`, parent: {} }, app), false);
    assert.equal(isTrustedCaller({ url: 'https://evil.example/', parent: null }, app), false);
    assert.equal(isTrustedCaller(null, app), false);
  });

  it('opens folders, never programs', () => {
    assert.equal(isPlainFolderName(os.homedir()), true);
    for (const target of ['relative/dir', '/Applications/Calculator.app', '/Applications/Calculator.app/', `${os.homedir()}\0x`]) {
      assert.equal(isPlainFolderName(target), false, target);
    }
  });
});
