// Watch rules must not feed on their own output, must survive missing folders, and must follow their preset.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

import { PresetStore } from '../dist-server/server/engines/presetStore.js';
import { WatchFolderManager } from '../dist-server/server/engines/watchFolderEngine.js';
import { createConverter } from './helpers/convert.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, timeoutMs = 30_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(200)) if (await check()) return true;
  return false;
}
const list = (dir) => fs.readdir(dir).catch(() => []);
const count = async (dir) => (await list(dir)).length;

describe('Watch rules', { concurrency: true }, () => {
  let converter;
  let png;
  const open = [];
  const folder = async (...parts) => {
    const dir = path.join(converter.work, ...parts);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  };
  async function openManager(name) {
    const store = await folder('store', name);
    const presets = new PresetStore(store);
    const watcher = new WatchFolderManager(store, converter.manager, presets);
    await watcher.init();
    open.push(watcher);
    return { watcher, presets, store };
  }

  before(async () => {
    converter = await createConverter('watch');
    png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#36c' } }).png().toBuffer();
  });
  after(async () => {
    for (const watcher of open) watcher.dispose();
    await converter.dispose();
  });

  it('refuses two rules that would convert each other’s results forever', async () => {
    const { watcher } = await openManager('loop');
    const [a, b] = [await folder('loop-a'), await folder('loop-b')];
    await watcher.create({ name: 'there', watchDir: a, outputDir: b, targetFormat: 'webp' });
    await assert.rejects(watcher.create({ name: 'back', watchDir: b, outputDir: a, targetFormat: 'png' }));
  });

  it('refuses a rule that could never convert anything', async () => {
    const { watcher } = await openManager('never');
    const watchDir = await folder('never');
    const rule = (more) => ({ name: 'r', watchDir, targetFormat: 'mp3', ...more });
    await assert.rejects(watcher.create(rule({ filterMode: 'category', categories: ['image'] })), /图片.*MP3/);
    await assert.rejects(watcher.create(rule({ filterMode: 'extensions', extensions: ['png', 'docx'] })), /\.png、\.docx/);
    await assert.rejects(watcher.create(rule({ filterMode: 'extensions', extensions: ['png'], enabled: false })), /MP3/);
    await watcher.create(rule({ filterMode: 'extensions', extensions: ['png', 'mp4'] }));
    const { id } = await watcher.create(rule({ filterMode: 'category', categories: ['image', 'video'] }));
    await assert.rejects(watcher.update(id, { categories: ['document'] }), /文档.*MP3/);
    assert.equal((await watcher.update(id, { categories: ['document'], enabled: false })).state, 'paused');
  });

  it('converts a file once when results land in the watched folder itself or above it', async () => {
    const { watcher } = await openManager('same');
    const same = await folder('same');
    const child = await folder('above', 'in');
    const rule = await watcher.create({ name: 'same', watchDir: same, outputDir: same, targetFormat: 'webp' });
    await watcher.create({ name: 'above', watchDir: child, outputDir: path.dirname(child), includeSubdirs: true, targetFormat: 'webp' });
    await fs.writeFile(path.join(same, 'a.png'), png);
    await fs.writeFile(path.join(child, 'a.png'), png);
    assert.ok(await until(async () => (await count(same)) === 2 && (await count(path.dirname(child))) === 2));
    await watcher.scanRuleNow(rule.id);
    await sleep(3000);
    assert.equal(await count(same), 2, 'the result was taken for a new source');
    assert.equal(await count(path.dirname(child)), 2);
  });

  it('knows its own results in the watched folder, however many others came after them', async () => {
    const { watcher, presets, store } = await openManager('own');
    const dir = await folder('own');
    const rule = await watcher.create({ name: 'own', watchDir: dir, outputDir: dir, targetFormat: 'webp' });
    const result = path.join(dir, 'a.webp');
    await fs.writeFile(path.join(dir, 'a.png'), png);
    assert.ok(await until(async () => (await count(dir)) === 2));
    await sleep(3000);
    const manyMore = (manager) => {
      for (let i = 0; i < 5000; i++) manager.rememberProducedFile(path.join(dir, 'later', `${i}.webp`), { size: 1, mtimeMs: i }, ['another']);
    };
    const untouched = async (when) => assert.deepEqual((await list(dir)).sort(), ['a.png', 'a.webp'], when);

    manyMore(watcher);
    await sleep(6000);
    await untouched('while watching');
    await watcher.scanRuleNow(rule.id);
    await untouched('when asked to convert what is there');
    await watcher.update(rule.id, { enabled: false });
    await watcher.update(rule.id, { enabled: true });
    await watcher.scanRuleNow(rule.id);
    await untouched('after a pause');

    watcher.dispose();
    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    await reopened.init();
    await sleep(6000);
    await reopened.scanRuleNow(rule.id);
    await untouched('after a restart');

    await fs.writeFile(result, await sharp(png).resize(20).webp().toBuffer());
    assert.ok(await until(async () => (await count(dir)) === 3), 'a file that the user put in its place is a new one');
  });

  it('waits for a folder that is missing at startup and picks it up when it appears', async () => {
    const { watcher, presets, store } = await openManager('usb');
    const drive = await folder('usb');
    await watcher.create({ name: 'usb', watchDir: drive, targetFormat: 'webp' });
    watcher.dispose();
    await sleep(300);
    await fs.rm(drive, { recursive: true });

    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    await reopened.init();
    const state = async () => (await reopened.list()).rules[0].state;
    assert.notEqual(await state(), 'watching');
    await fs.mkdir(drive);
    assert.ok(await until(async () => (await state()) === 'watching'));
    await fs.writeFile(path.join(drive, 'a.png'), png);
    assert.ok(await until(async () => (await count(path.join(drive, 'Mutabo Output'))) === 1));
  });

  it('leaves the results of a rule from before the new name where they were', async () => {
    const { watcher, presets, store } = await openManager('renamed');
    const dir = await folder('renamed');
    const before = path.join(dir, 'Morpho Output');
    await watcher.create({ name: 'old', watchDir: dir, outputDir: before, includeSubdirs: true, targetFormat: 'webp' });
    await fs.writeFile(path.join(dir, 'a.png'), png);
    const memory = path.join(store, 'watch-files.json');
    assert.ok(await until(async () => (await count(before)) === 1 && /a\.webp/.test(await fs.readFile(memory, 'utf-8').catch(() => ''))));
    watcher.dispose();
    await sleep(300);
    // Such a rule did not name its folder: it was the default
    const rules = path.join(store, 'watch-rules.json');
    await fs.writeFile(rules, (await fs.readFile(rules, 'utf-8')).replace(/\s*"outputDir":\s*"[^"]*",?/, ''));
    await fs.rm(path.join(store, 'watch-outputs.json'));

    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    await reopened.init();
    assert.equal((await reopened.list()).rules[0].outputDir, before);
    await fs.writeFile(path.join(dir, 'b.png'), png);
    assert.ok(await until(async () => (await count(before)) === 2));
    await sleep(1500);
    assert.deepEqual((await list(dir)).sort(), ['Morpho Output', 'a.png', 'b.png']);
    assert.deepEqual((await list(before)).sort(), ['a.webp', 'b.webp']);
  });

  it('counts and numbers every file of a large batch', async () => {
    const { watcher } = await openManager('many');
    const dir = await folder('many');
    await watcher.create({ name: 'many', watchDir: dir, targetFormat: 'webp', namingTemplate: '{name}_{seq}' });
    await Promise.all(Array.from({ length: 60 }, (_, i) => fs.writeFile(path.join(dir, `f${i}.png`), png)));
    await until(async () => (await watcher.list()).rules[0].processedCount >= 60, 60_000);
    assert.equal((await watcher.list()).rules[0].processedCount, 60);
    const numbers = (await list(path.join(dir, 'Mutabo Output'))).map((name) => name.match(/_(\d+)\./)[1]);
    assert.equal(new Set(numbers).size, 60);
  });

  it('uses a preset as it is now, and lets a rule be changed away from it', async () => {
    const { watcher, presets } = await openManager('preset');
    const dir = await folder('preset');
    const out = path.join(dir, 'Mutabo Output');
    const noise = await sharp({
      create: { width: 200, height: 200, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 60 } },
    })
      .png()
      .toBuffer();
    const preset = await presets.create({ name: 'p', sourceCategories: ['image'], targetFormat: 'webp', options: { quality: 90 } });
    const rule = await watcher.create({ name: 'preset', watchDir: dir, presetId: preset.id });
    await fs.writeFile(path.join(dir, 'fine.png'), noise);
    assert.ok(await until(async () => (await count(out)) === 1));
    await presets.update(preset.id, { options: { quality: 1 } });
    await fs.writeFile(path.join(dir, 'coarse.png'), noise);
    assert.ok(await until(async () => (await count(out)) === 2));
    const size = async (prefix) => (await fs.stat(path.join(out, (await list(out)).find((n) => n.startsWith(prefix))))).size;
    assert.ok((await size('coarse')) < (await size('fine')) / 2);

    assert.equal((await watcher.update(rule.id, { targetFormat: 'jpg' })).targetFormat, 'jpg');
    await fs.writeFile(path.join(dir, 'third.png'), noise);
    assert.ok(await until(async () => (await list(out)).some((n) => n.startsWith('third') && n.endsWith('.jpg'))));
  });
});
