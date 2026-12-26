// Looking for FFmpeg, 7-Zip, LibreOffice and text recognition means starting them. The window does not wait for that,
// and does not call a program missing before it is known.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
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
const ocr = ({ args }) => args.includes('probe') || args.includes('--list-langs');

/** The programs that are looked for answer only when the test says so. */
const started = [];
const realSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (![ffmpeg, encoders, sevenZip, office, ocr].some((which) => which({ args }))) return realSpawn(command, args, options);
  const program = Object.assign(new EventEmitter(), { command, args, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => {} });
  started.push(program);
  return program;
};
syncBuiltinESMExports();
process.env.MUTABO_SOFFICE_PATH = process.execPath; // a program that is there, on every system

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
    app = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: work, managedBinDir: path.join(work, 'bin') });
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
