// Looking for FFmpeg, 7-Zip, LibreOffice and text recognition means starting them. The window does not wait for that,
// and does not call a program missing before it is known.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { tsImport } from 'tsx/esm/api';

const EVERYTHING = ['ffmpeg', 'gpu', '7zip', 'ocr', 'libreoffice'];
const ffmpeg = ({ args }) => args[0] === '-version';
const encoders = ({ args }) => args.includes('-encoders');
const sevenZip = ({ args }) => args[0] === 'i';
const office = ({ args }) => args[0] === '--version';
const officeWorker = ({ args }) => args.includes('--convert-to');
const probe = ({ args }) => args.includes('-show_streams');
const ocr = ({ args }) => args.includes('probe') || args.includes('--list-langs');
const reading = ({ args }) => args[0] === 'recognize' || args.includes('--psm');

/** The programs that are looked for answer only when the test says so. */
const started = [];
const realSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (command !== 'taskkill' && ![ffmpeg, encoders, sevenZip, office, officeWorker, ocr, reading, probe].some((which) => which({ args }))) return realSpawn(command, args, options);
  const program = Object.assign(new EventEmitter(), {
    command, args, options, pid: 1000 + started.length, stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { this.killed = true; },
  });
  started.push(program);
  return program;
};
syncBuiltinESMExports();

const { startMutaboServer } = await import('../dist-server/server/createApp.js');
const { Detection } = await import('../dist-server/server/engines/detection.js');

async function until(happened) {
  for (const end = Date.now() + 10_000; ; await new Promise(setImmediate)) {
    const value = happened();
    if (value) return value;
    assert.ok(Date.now() < end, `nothing for ten seconds: ${happened}`);
  }
}

describe('The programs on this computer at startup', () => {
  let app;
  let work;
  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-startup-'));
    const bin = path.join(work, 'bin');
    await fs.mkdir(bin);
    const windows = process.platform === 'win32';
    // A reduced managed build must not win over a full installation.
    await fs.writeFile(path.join(bin, windows ? '7za.exe' : '7za'), '');
    await fs.writeFile(path.join(bin, 'soffice.com'), '');
    process.env.MUTABO_SOFFICE_PATH = windows ? path.join(bin, 'soffice.exe') : process.execPath;
    app = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: work, managedBinDir: bin });
  });
  after(async () => {
    started.forEach((program) => program.emit('close', 1)); // none may keep its time limit running
    childProcess.spawn = realSpawn;
    syncBuiltinESMExports();
    await app.close();
    await fs.rm(work, { recursive: true, force: true });
  });

  const ask = async (query = '') => {
    const res = await fetch(`${app.url}/api/capabilities${query}`);
    assert.equal(res.status, 200);
    return res.json();
  };
  /** The program says something and ends. It may not have been started yet: another one had to end first. */
  const answer = async (which, text, code = 0) => {
    const program = await until(() => started.find((p) => which(p) && !p.ended));
    program.ended = true;
    program.stdout.emit('data', Buffer.from(text));
    program.emit('close', code);
  };

  it('gives the window the formats while no program has answered', async () => {
    const first = await ask('?waiting=');
    assert.ok(first.formats.length > 50 && first.conversionMap.png.includes('webp') && first.samples.length > 0);
    assert.deepEqual(first.looking, EVERYTHING);

    await ask('?waiting=');
    assert.deepEqual([ffmpeg, sevenZip, office, ocr].map((which) => started.filter(which).length), [1, 1, 1, 1], 'a second window shares the look');
    assert.doesNotMatch(path.basename(started.find(sevenZip).command), /^7za(\.exe)?$/i);
    if (process.platform === 'win32') assert.equal(started.find(office).command, path.join(work, 'bin', 'soffice.com'));
  });

  it('tells the window about each program as soon as it is known, and others only when all are', async () => {
    let complete = null;
    const full = ask().then((caps) => (complete = caps));

    // As the window asks, only that it is not in a browser
    const { askCapabilities } = await tsImport('../src/utils/capabilities.ts', import.meta.url);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => realFetch(new URL(url, app.url), init);
    const shown = [];
    const followed = askCapabilities((news) => shown.push(news));
    const known = (name) => until(() => shown.length > 0 && !shown.at(-1).looking.includes(name) && shown.at(-1));

    await known('');
    assert.ok(shown[0].formats.length > 50);
    await answer(sevenZip, '7-Zip 26.06 (x64)');
    const found = await known('7zip');
    assert.equal(found.sevenZipAvailable, true);
    assert.deepEqual(found.looking, ['ffmpeg', 'gpu', 'ocr', 'libreoffice']);
    assert.equal(found.formats, undefined, 'what never changes is not sent again');

    await answer(ffmpeg, '', 1);
    assert.equal((await known('gpu')).ffmpegAvailable, false);
    await answer(ocr, process.platform === 'win32' ? '{"ok":true,"languages":["en-US"]}' : 'eng');
    assert.deepEqual((await known('ocr')).looking, ['libreoffice']);
    assert.equal(complete, null, 'without `waiting` the answer is complete');

    await answer(office, 'LibreOffice 24.2');
    await followed;
    assert.deepEqual(shown.at(-1).looking, []);
    globalThis.fetch = realFetch;
    await full;
    assert.deepEqual([complete.ffmpegAvailable, complete.sevenZipAvailable, complete.ocrAvailable, complete.libreOfficeVersion], [false, true, true, 'LibreOffice 24.2']);
    assert.ok(complete.formats.length > 50 && !('looking' in complete));
    assert.equal(started.filter(encoders).length, 0, 'there is no FFmpeg to ask about graphics cards');
  });

  it('answers at once when the window waits for nothing that is still looked for', async () => {
    assert.deepEqual((await ask('?waiting=ffmpeg,nonsense')).looking, []);
    assert.deepEqual((await ask('?waiting=nonsense')).looking, []);
  });

  it('passes the image directly to the recognizer and preserves characters split across pipe reads', async () => {
    const { recognizeImageFile } = await import('../dist-server/server/engines/ocrEngine.js');
    const result = recognizeImageFile(path.resolve('assets/icon.png'), work);
    const program = await until(() => started.find(reading));
    const windows = process.platform === 'win32';
    assert.equal(path.basename(program.command), windows ? 'win-ocr.exe' : 'tesseract');
    assert.ok(!program.options.shell);
    const text = '文字';
    const bytes = Buffer.from(windows ? JSON.stringify({ ok: true, text }) : text);
    const split = bytes.indexOf(text) + 1;
    program.stdout.write(bytes.subarray(0, split));
    program.stdout.end(bytes.subarray(split));
    program.emit('close', 0);
    assert.equal((await result).text, text);
  });

  it('waits for the OCR process to close before reporting cancellation', async () => {
    const { recognizeImageFile } = await import('../dist-server/server/engines/ocrEngine.js');
    const controller = new AbortController();
    const before = started.length;
    let finished = false;
    const result = recognizeImageFile(path.resolve('assets/icon.png'), work, 'auto', controller.signal);
    const rejected = assert.rejects(result, { name: 'ConversionCancelledError' }).then(() => { finished = true; });
    const program = await until(() => started.slice(before).find(reading));
    controller.abort();
    await new Promise(setImmediate);
    assert.ok(program.killed);
    assert.equal(finished, false);
    program.emit('close', null);
    await rejected;
  });

  it('stops the Office worker and releases its private profile on cancellation', async () => {
    const { convertOfficeViaLibreOffice } = await import('../dist-server/server/engines/officeLocator.js');
    if (!started.some((p) => office(p) && p.ended)) await answer(office, 'LibreOffice 24.2');
    const temp = path.join(work, 'office');
    const controller = new AbortController();
    const conversion = convertOfficeViaLibreOffice('file.doc', 'pdf', 'file.pdf', temp, controller.signal);
    const worker = await until(() => started.find(officeWorker));
    controller.abort();
    await assert.rejects(conversion, { name: 'ConversionCancelledError' });
    if (process.platform === 'win32') {
      const call = started.find((p) => p.command === 'taskkill');
      assert.ok(call?.args.includes('/T') && call.args.includes(String(worker.pid)), 'stop the process tree started by soffice.com');
    } else {
      assert.ok(worker.killed);
    }
    assert.deepEqual(await fs.readdir(temp), []);
  });

  it('bounds both metadata and stream probes when an external program hangs', async () => {
    const { probeMediaMetadata } = await import('../dist-server/server/engines/mediaEngine.js');
    const { probeStreams } = await import('../dist-server/server/engines/mediaStreams.js');
    const metadata = probeMediaMetadata('a.wav');
    await answer(probe, '', 1);
    assert.equal(await metadata, undefined);
    const streams = probeStreams('b.wav');
    await answer(probe, '{"streams":[]}');
    assert.deepEqual(await streams, []);
    for (const { command, options } of started.filter((p) => ffmpeg(p) || probe(p))) {
      assert.ok(options.timeout > 0 && options.timeout <= 60_000, `${command} needs a finite time limit`);
    }
  });

  it('never accepts interrupted, truncated or malformed probes as a file with no tracks', async () => {
    const { readProbe } = await import('../dist-server/server/engines/probe.js');
    const { probeMediaMetadata } = await import('../dist-server/server/engines/mediaEngine.js');
    const { probeStreams } = await import('../dist-server/server/engines/mediaStreams.js');
    for (const inspect of [probeMediaMetadata, probeStreams, path => readProbe(path, 'merge')]) {
      for (const [code, signal] of [[null, 'SIGTERM'], [1, null]]) {
        const before = started.length;
        const check = assert.rejects(inspect('slow.wav'), /超时/);
        const child = await until(() => started.slice(before).find(probe));
        child.stdout.emit('data', Buffer.from('{"streams":[]}'));
        child.kill();
        child.ended = true;
        child.emit('close', code, signal);
        await check;
      }
      for (const json of ['{"streams":', '{}', '{"streams":[null]}', '{"streams":[{}]}']) {
        const check = assert.rejects(inspect('bad.wav'), /无效数据/);
        await answer(probe, json);
        await check;
      }
    }
    const controller = new AbortController();
    const before = started.length;
    const cancelled = assert.rejects(readProbe('cancel.wav', 'merge', controller.signal), { name: 'ConversionCancelledError' });
    const child = await until(() => started.slice(before).find(probe));
    controller.abort();
    assert.equal(child.killed, true);
    await answer(probe, '{"streams":[]}', 1);
    await cancelled;
    const interrupted = assert.rejects(probeStreams('lost.wav'), /意外退出/);
    await answer(probe, '{"streams":[]}', null);
    await interrupted;
    const damaged = assert.rejects(probeStreams('broken.wav'), /损坏/);
    await answer(probe, '{"streams":[]}', 1);
    await damaged;
  });

  it('stops FFmpeg even if it cannot handle a graceful quit and only completes after close', async t => {
    const { runFfmpeg } = await import('../dist-server/server/engines/mediaEngine.js');
    const child = Object.assign(new EventEmitter(), {
      pid: 7000, stderr: new PassThrough(), kill: t.mock.fn(() => true),
    });
    const stub = t.mock.method(childProcess, 'spawn', () => child);
    syncBuiltinESMExports();
    try {
      const controller = new AbortController();
      let settled = false;
      const request = runFfmpeg(['-i', 'blocked.wav', 'result.aac'], 0, undefined, controller.signal);
      const cancelled = assert.rejects(request, { name: 'ConversionCancelledError' }).then(() => { settled = true; });
      controller.abort();
      assert.deepEqual(child.kill.mock.calls.map(c => c.arguments), [['SIGKILL']]);
      await new Promise(setImmediate);
      assert.equal(settled, false);
      child.emit('close', null, 'SIGKILL');
      await cancelled;
    } finally {
      stub.mock.restore();
      syncBuiltinESMExports();
    }
  });

  it('offers to install a program only once it is known to be missing', async () => {
    globalThis.window ??= new EventTarget();
    const { Tools } = await tsImport('../src/views/Settings.tsx', import.meta.url);
    const page = (capabilities) => renderToStaticMarkup(createElement(Tools, { conv: { capabilities, refreshCapabilities: async () => null } }));
    const nothing = { ffmpegAvailable: false, sevenZipAvailable: false, ocrAvailable: false, libreOfficeAvailable: false, chromePdfAvailable: true };
    const during = page({ ...nothing, looking: EVERYTHING });
    assert.ok(!during.includes('<button') && !during.includes('text-warn'), during);
    const later = page({ ...nothing, looking: ['ocr'] });
    assert.equal(later.split('<button').length - 1, 2, later);
  });
});

describe('Looking for a program', () => {
  /** Looks that end when the test says so. */
  const looks = [];
  const find = () => new Promise((resolve, reject) => looks.push({ resolve, reject }));
  const begun = (count) => until(() => looks.length === count);

  it('forgets a look that began before an installation', async () => {
    const program = new Detection(find, 'missing', (found) => found !== 'missing');
    const early = program.get();
    await begun(1);
    program.reset();
    const late = program.get();
    await begun(2);
    looks[0].resolve('missing');
    await new Promise(setImmediate);
    assert.ok(program.open && program.known === undefined);
    looks[1].resolve('installed');
    assert.deepEqual([await early, await late, program.known, program.open], ['installed', 'installed', 'installed', false]);
  });

  it('looks again for what was missing, not for what was found, and takes a failed look as missing', async () => {
    looks.length = 0;
    const program = new Detection(find, 'missing', (found) => found !== 'missing');
    const first = program.get();
    await begun(1);
    looks[0].reject(new Error('spawn UNKNOWN'));
    assert.equal(await first, 'missing');
    assert.equal(program.open, false);

    const second = program.get();
    assert.equal(program.open, true);
    await begun(2);
    looks[1].resolve('found');
    assert.equal(await second, 'found');
    assert.equal(await program.get(), 'found');
    assert.equal(looks.length, 2);
  });
});

it('rejects failed, truncated and malformed Windows OCR replies even when they resemble success', async () => {
  const { decodeNativeOcr } = await import('../dist-server/server/engines/ocrEngine.js');
  const good = '{"ok":true,"languages":["zh-CN"]}';
  assert.deepEqual(decodeNativeOcr(0, good, true).languages, ['zh-CN']);
  assert.throws(() => decodeNativeOcr(1, good, true), /exit 1/);
  assert.throws(() => decodeNativeOcr(-1, good, true), /超时/);
  for (const malformed of ['{', '{"ok":false}', '{"ok":true}', '{"ok":true,"languages":[1]}', good + '\n' + good]) {
    assert.throws(() => decodeNativeOcr(0, malformed, true), /未返回有效结果/);
  }
  assert.throws(() => decodeNativeOcr(0, good, false), /未返回有效结果/);
  assert.equal(decodeNativeOcr(0, '{"ok":true,"text":"文字"}', false).text, '文字');
});
