// Watch rules must not feed on their own output, must survive missing folders, and must follow their preset.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

import { needsReview, withActivity } from '../dist-server/shared/watchActivity.js';
import { onlyWhatMatters } from '../dist-server/server/engines/mediaStreams.js';
import { ocrWarnings } from '../dist-server/server/engines/ocrEngine.js';
import { PresetStore } from '../dist-server/server/engines/presetStore.js';
import { replaceWithCopy } from '../dist-server/server/engines/safeFiles.js';
import { WatchFolderManager } from '../dist-server/server/engines/watchFolderEngine.js';
import { createConverter } from './helpers/convert.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, timeoutMs = 30_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(200)) if (await check()) return true;
  return false;
}
const list = (dir) => fs.readdir(dir).catch(() => []);
const count = async (dir) => (await list(dir)).length;
const exists = (file) => fs.access(file).then(() => true, () => false);

// Simulate a crash without flushing the watcher. A live save can rename a .tmp between readdir and
// copyFile. Only committed files survive a restart. Read the journal before a snapshot can replace it.
async function copyWatchState(store, target) {
  await fs.mkdir(target, { recursive: true });
  for (const suffix of ['.jsonl', '.json']) {
    for (const name of await fs.readdir(store)) {
      if (name.endsWith(suffix)) await fs.copyFile(path.join(store, name), path.join(target, name));
    }
  }
}

/** Watches the watcher: `calls` holds every file or folder below `dir` it asks about, and `answer` lets it have to wait. */
const observed = new Map();
for (const name of ['stat', 'readdir']) {
  const real = fs[name];
  fs[name] = async (target, ...rest) => {
    for (const [dir, seen] of observed) {
      if (!String(target).startsWith(dir)) continue;
      seen.calls.push(String(target));
      await seen.answer;
    }
    return real(target, ...rest);
  };
}
const observe = (dir, answer) => {
  observed.set(dir, { calls: [], answer });
  return observed.get(dir);
};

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
    await Promise.all(open.map((watcher) => watcher.dispose()));
    await converter.dispose();
  });

  it('keeps all notices together on the final entry while filtering out failures and stale progress', () => {
    const plan = onlyWhatMatters([{ type: 'audio', isDefault: true, label: 'eng' }, { type: 'audio', label: 'zho' }]);
    assert.match(plan.warnings.join(' '), /zho/);
    const notices = ocrWarnings([{ text: 'one' }], 5, [...plan.warnings, 'over the size limit']);
    assert.equal(notices.length, 3);
    const item = { ruleId: 'a', sourcePath: 'a.pdf' };
    const activity = withActivity([
      { ...item, id: 'old', status: 'converting' },
      { ...item, id: 'failed', status: 'error', warnings: notices },
      { ...item, id: 'clean', status: 'done', warnings: [] },
    ], { ...item, id: 'end', status: 'done', warnings: notices }, 40);
    assert.deepEqual(activity.map((e) => e.id), ['end', 'failed', 'clean']);
    assert.deepEqual(activity.filter(needsReview).map((e) => e.warnings), [notices]);
  });

  it('keeps the converter warnings on both the scan result and the recent activity', async () => {
    const { watcher } = await openManager('review');
    const watchDir = await folder('review-in');
    const options = { targetSizeKB: 10 };
    const rule = await watcher.create({ name: 'review', watchDir, enabled: false, targetFormat: 'webp', options });
    const noisy = await sharp({ create: { width: 900, height: 600, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
    const direct = await converter.convert('noise.png', noisy, 'webp', options);
    assert.match(direct.warnings.join(' '), /缩小/);
    await fs.writeFile(path.join(watchDir, 'noise.png'), noisy);
    await fs.writeFile(path.join(watchDir, 'plain.png'), png);
    const live = [];
    watcher.events.on('activity', (event) => live.push(event));
    const events = await watcher.scanRuleNow(rule.id);
    for (const list of [live, events, (await watcher.list()).activity]) {
      const finished = list.filter((e) => e.status === 'done');
      assert.equal(finished.length, 2);
      assert.deepEqual(finished.find((e) => e.fileName === 'noise.png').warnings, direct.warnings);
      assert.deepEqual(finished.find((e) => e.fileName === 'plain.png').warnings ?? [], []);
    }
  });

  it('refuses two rules that would convert each other’s results forever', async () => {
    const { watcher } = await openManager('loop');
    const [a, b] = [await folder('loop-a'), await folder('loop-b')];
    await watcher.create({ name: 'there', watchDir: a, outputDir: b, targetFormat: 'webp' });
    await assert.rejects(watcher.create({ name: 'back', watchDir: b, outputDir: a, targetFormat: 'png' }));
  });

  it('keeps rules, watchers and memory unchanged when a create, pause or delete fails to save', async () => {
    const { watcher } = await openManager('failed-edits');
    const watchDir = await folder('failed-edits');
    const input = { name: 'original', watchDir, targetFormat: 'webp' };
    const { id } = await watcher.create(input);
    const memory = watcher.memories.get(id);
    const timer = watcher.pollTimers.get(id);
    assert.ok(memory && timer);
    const disk = await fs.readFile(watcher.filePath, 'utf8');
    const save = watcher.rulesFile.save;
    watcher.rulesFile.save = async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
    try {
      for (const action of [
        () => watcher.create({ ...input, name: 'extra' }),
        () => watcher.update(id, { name: 'changed', enabled: false }),
        () => watcher.delete(id),
      ]) {
        await assert.rejects(action, { code: 'ENOSPC' });
        assert.deepEqual((await watcher.list()).rules.map((r) => [r.name, r.enabled, r.state]), [['original', true, 'watching']]);
        assert.equal(watcher.memories.get(id), memory);
        assert.equal(memory.current, true);
        assert.equal(watcher.pollTimers.get(id), timer);
        assert.equal(await fs.readFile(watcher.filePath, 'utf8'), disk);
      }
    } finally {
      watcher.rulesFile.save = save;
    }
    await fs.writeFile(path.join(watchDir, 'still.png'), png);
    assert.ok(await until(() => exists(path.join(watchDir, 'Mutabo Output', 'still.webp'))));
    await Promise.all([watcher.update(id, { name: 'recovered' }), watcher.update(id, { enabled: false })]);
    const rules = JSON.parse(await fs.readFile(watcher.filePath, 'utf8'));
    assert.deepEqual(rules.map((r) => [r.name, r.enabled, r.processedCount]), [['recovered', false, 1]]);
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

  it('does not convert a file again that was only renamed or moved, and lets its result follow', async () => {
    const { watcher, presets, store } = await openManager('moved');
    const dir = await folder('moved');
    const out = path.join(dir, 'Mutabo Output');
    const at = (...parts) => path.join(dir, ...parts);
    const color = (background) => sharp({ create: { width: 40, height: 40, channels: 3, background } }).png().toBuffer();
    const red = async (file) => (await sharp(await fs.readFile(file)).raw().toBuffer())[0] > 128;
    const tree = async () => (await fs.readdir(out, { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile()).map((e) => path.relative(out, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
    const settled = async (expected, why) => {
      await until(async () => (await tree()).join() === expected.join(), 12_000);
      await sleep(3000);
      assert.deepEqual(await tree(), expected, why);
    };
    const conversions = [];
    const watchConversions = (manager) => manager.events.on('activity', (e) => e.status === 'done' && conversions.push(e.fileName));
    watchConversions(watcher);
    const rule = await watcher.create({ name: 'moved', watchDir: dir, includeSubdirs: true, targetFormat: 'webp' });
    await sleep(1500);
    await fs.mkdir(at('trip', 'day1'), { recursive: true });
    for (const name of ['a', 'b', 'edited', 'late', 'mine', 'both', 'taken', 'trip/day1/x', 'trip/day1/y']) await fs.writeFile(at(`${name}.png`), name === 'both' ? await color('#f00') : png);
    await settled(['a.webp', 'b.webp', 'both.webp', 'edited.webp', 'late.webp', 'mine.webp', 'taken.webp', 'trip/day1/x.webp', 'trip/day1/y.webp']);
    assert.equal(conversions.splice(0).length, 9);

    await fs.writeFile(path.join(out, 'mine.webp'), 'changed by the user');
    await fs.writeFile(path.join(out, 'free.webp'), 'of the user');
    await Promise.all([
      fs.rename(at('a.png'), at('假期.png')),
      fs.rename(at('b.png'), at('trip', 'b.png')),
      fs.rename(at('mine.png'), at('yours.png')),
      fs.rename(at('taken.png'), at('free.png')),
      fs.rename(at('trip', 'day1'), at('trip', 'day2')),
      color('#f00').then((red) => fs.writeFile(at('edited.png'), red)).then(() => fs.rename(at('edited.png'), at('edited2.png'))),
      fs.copyFile(at('both.png'), at('copy.png')),
    ]);
    const after = ['both.webp', 'copy.webp', 'edited2.webp', 'free (1).webp', 'free.webp', 'late.webp', 'mine.webp', 'trip/b.webp', 'trip/day2/x.webp', 'trip/day2/y.webp', '假期.webp'];
    await settled(after, 'every result follows its source, a changed one stays, and nothing is replaced');
    assert.deepEqual(conversions.splice(0).sort(), ['copy.png', 'edited2.png'], 'only what is new or changed is converted');
    assert.ok(await red(path.join(out, 'edited2.webp')));
    assert.equal(await fs.readFile(path.join(out, 'free.webp'), 'utf8'), 'of the user');
    assert.equal(await exists(path.join(out, 'trip', 'day1')), false, 'no empty folder is left');
    assert.equal((await watcher.list()).rules[0].processedCount, 10);

    // A name that is used again belongs to the new file, also when the whole row moves up by one
    await fs.rename(at('both.png'), at('late.png'));
    await fs.writeFile(at('a.png'), await color('#f00'));
    await settled(['a.webp', ...after].sort());
    assert.deepEqual(conversions.splice(0).sort(), ['a.png', 'late.png']);
    assert.ok((await red(path.join(out, 'a.webp'))) && (await red(path.join(out, 'late.webp'))));

    await sleep(1500);
    watcher.dispose();
    await fs.rename(at('假期.png'), at('closed.png'));
    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    watchConversions(reopened);
    await reopened.init();
    await settled(['a.webp', 'closed.webp', ...after.slice(0, -1)].sort(), 'renamed while Mutabo was closed');
    assert.deepEqual(conversions, []);

    await fs.writeFile(at('closed.png'), await color('#f00'));
    assert.ok(await until(() => red(path.join(out, 'closed.webp')).catch(() => false)), 'the result is still replaced when the file changes');
    await reopened.scanRuleNow(rule.id);
    assert.equal((await tree()).length, 13);
  });

  it('tries again by itself when what stood in the way is gone, and says so once', async () => {
    const { watcher } = await openManager('obstacle');
    const dir = await folder('obstacle', 'in');
    const out = path.join(converter.work, 'obstacle', 'out');
    await fs.writeFile(out, 'a file where the folder for the results should be');
    await watcher.create({ name: 'obstacle', watchDir: dir, outputDir: out, targetFormat: 'webp' });
    await fs.writeFile(path.join(dir, 'a.png'), png);
    await fs.writeFile(path.join(dir, 'damaged.png'), png.subarray(0, 60));
    const errors = async () => (await watcher.list()).activity.filter((e) => e.status === 'error');
    assert.ok(await until(async () => (await errors()).length === 2));
    await sleep(9000);
    assert.deepEqual((await errors()).map((e) => e.fileName).sort(), ['a.png', 'damaged.png'], 'told more than once');
    const [rule] = (await watcher.list()).rules;
    assert.equal(rule.waiting?.count, 1, 'only the file that has a chance is tried again');
    assert.match(rule.waiting.reason, /自动再试/);

    await fs.unlink(out);
    assert.ok(await until(async () => (await list(out)).join() === 'a.webp', 40_000));
    await sleep(500);
    assert.equal((await watcher.list()).rules[0].waiting, undefined);
  });

  describe('while files are on their way', { concurrency: true }, () => {
    const numbered = (n) => Array.from({ length: n }, (_, i) => `f${String(i).padStart(2, '0')}`);
    const drop = (dir, files) => Promise.all(files.map((name) => fs.writeFile(path.join(dir, `${name}.png`), png)));
    const webp = (files) => files.map((name) => `${name}.webp`);
    const sorted = async (dir) => (await list(dir)).sort();
    const shown = async (watcher) => (await watcher.list()).rules[0].processedCount;

    it('converts them when the rule is given another place for its results', async () => {
      const { watcher } = await openManager('touched-output');
      const [watchDir, there] = [await folder('touched-output'), await folder('touched-output-there')];
      await drop(watchDir, ['old']);
      const rule = await watcher.create({ name: 'r', watchDir, targetFormat: 'webp' });
      const files = numbered(6);
      await drop(watchDir, files);
      await sleep(600);
      await watcher.update(rule.id, { outputDir: there });
      assert.ok(await until(async () => (await count(there)) >= files.length), `${await list(there)}`);
      await sleep(1000);
      assert.deepEqual(await sorted(there), webp(files), 'all new ones, and not the one from before');
    });

    it('stops when the rule is paused or deleted, and goes on where it was', async () => {
      const { watcher } = await openManager('touched-pause');
      const watchDir = await folder('touched-pause');
      const out = path.join(watchDir, 'Mutabo Output');
      const rule = await watcher.create({ name: 'r', watchDir, targetFormat: 'webp', namingTemplate: '{seq}' });
      const files = numbered(60);
      await drop(watchDir, files);
      assert.ok(await until(() => count(out)));
      await watcher.update(rule.id, { enabled: false });
      await sleep(1500);
      const [paused, atPause] = [await count(out), await shown(watcher)];
      assert.ok(paused < files.length, 'there is a queue to stop');
      assert.equal(atPause, paused);
      await drop(watchDir, ['meanwhile']);
      await sleep(1500);
      assert.equal(await count(out), paused, 'nothing is converted during the pause');
      await watcher.update(rule.id, { enabled: true });
      assert.ok(await until(async () => (await count(out)) >= files.length));
      await sleep(1500);
      assert.deepEqual((await list(out)).map((name) => parseInt(name, 10)).sort((a, b) => a - b), files.map((_, i) => i + 1), 'each once, with a number of its own');
      assert.equal(await shown(watcher), files.length);
    });

    it('keeps the count when the rule is renamed in the middle', async () => {
      const { watcher } = await openManager('touched-name');
      const watchDir = await folder('touched-name');
      const out = path.join(watchDir, 'Mutabo Output');
      const rule = await watcher.create({ name: 'r', watchDir, targetFormat: 'webp' });
      const files = numbered(40);
      await drop(watchDir, files);
      assert.ok(await until(() => count(out)));
      for (const name of ['a', 'b', 'c']) await watcher.update(rule.id, { name });
      assert.ok(await until(async () => (await shown(watcher)) >= files.length), `${await shown(watcher)}`);
      assert.deepEqual(await sorted(out), webp(files));
    });

    it('notices changes from just before a pause', async () => {
      const { watcher } = await openManager('touched-edit');
      const watchDir = await folder('touched-edit');
      const out = path.join(watchDir, 'Mutabo Output');
      await drop(watchDir, ['a', 'b']);
      const rule = await watcher.create({ name: 'r', watchDir, targetFormat: 'webp' });
      await fs.writeFile(path.join(watchDir, 'a.png'), await sharp({ create: { width: 60, height: 60, channels: 3, background: '#c63' } }).png().toBuffer());
      await sleep(50);
      await watcher.update(rule.id, { enabled: false });
      await sleep(300);
      await watcher.update(rule.id, { enabled: true });
      assert.ok(await until(() => count(out)));
      assert.deepEqual(await list(out), ['a.webp']);
    });
  });

  it('converts a file that is dropped in once more after its result was deleted, but not one that only comes back', async () => {
    let { watcher, store } = await openManager('again');
    const [watchDir, away] = [await folder('again'), await folder('again-away')];
    const out = path.join(watchDir, 'Mutabo Output');
    await watcher.create({ name: 'r', watchDir, targetFormat: 'webp' });
    const date = new Date(Date.now() - 86_400_000);
    const drop = async (name) => {
      await fs.writeFile(path.join(away, name), png);
      await fs.utimes(path.join(away, name), date, date);
      await fs.cp(path.join(away, name), path.join(watchDir, name), { preserveTimestamps: true }); // as the Explorer does
    };
    await drop('a.png');
    await drop('b.png');
    assert.ok(await until(async () => (await count(out)) === 2));
    await sleep(1000);
    await fs.rm(path.join(watchDir, 'a.png'));
    await fs.rm(path.join(out, 'a.webp'));
    await fs.rename(path.join(watchDir, 'b.png'), path.join(away, 'b.png'));
    await sleep(4000);
    await watcher.dispose();
    ({ watcher } = await openManager('again'));
    assert.equal(store, path.dirname(watcher.filePath));
    await sleep(1000);
    await drop('a.png');
    await fs.rename(path.join(away, 'b.png'), path.join(watchDir, 'b.png'));
    assert.ok(await until(() => exists(path.join(out, 'a.webp'))));
    assert.ok(await until(async () => (await watcher.list()).activity.some((e) => e.fileName === 'b.png' && e.error === '这个文件转换过，结果还在')));
    assert.deepEqual((await list(out)).sort(), ['a.webp', 'b.webp']);
  });

  it('knows its results after a sudden end, down to the last one', async () => {
    const { watcher, store } = await openManager('sudden');
    const watchDir = await folder('sudden');
    const out = path.join(watchDir, 'Mutabo Output');
    await watcher.create({ name: 'r', watchDir, targetFormat: 'webp' });
    await Promise.all(Array.from({ length: 20 }, (_, i) => fs.writeFile(path.join(watchDir, `${i}.png`), png)));
    let done = 0;
    await new Promise((resolve) => watcher.events.on('activity', (e) => e.status === 'done' && ++done === 20 && resolve()));
    await copyWatchState(store, path.join(path.dirname(store), 'sudden-later'));
    await watcher.dispose();
    const { watcher: next } = await openManager('sudden-later');
    await sleep(5000);
    assert.equal(await count(out), 20, `${await list(out)}`);
    assert.equal((await next.list()).rules[0].processedCount, 20);
  });

  it('makes one result from a file, not another one from the result of its neighbour', async () => {
    const { watcher } = await openManager('neighbours');
    const [watchDir, there] = [await folder('neighbours'), await folder('neighbours-there')];
    await watcher.create({ name: 'webp', watchDir, targetFormat: 'webp' });
    await watcher.create({ name: 'avif', watchDir, includeSubdirs: true, outputDir: there, targetFormat: 'avif' });
    await fs.writeFile(path.join(watchDir, 'a.png'), png);
    assert.ok(await until(async () => (await exists(path.join(watchDir, 'Mutabo Output', 'a.webp'))) && (await exists(path.join(there, 'a.avif')))));
    await sleep(7000);
    assert.deepEqual(await fs.readdir(there, { recursive: true }), ['a.avif']);
  });

  it('says about each file only what became of it', async () => {
    const { watcher } = await openManager('said');
    const watchDir = await folder('said');
    await watcher.create({ name: 'r', watchDir, targetFormat: 'webp', filterMode: 'extensions', extensions: ['png'] });
    await fs.writeFile(path.join(watchDir, 'a.png'), png);
    await fs.writeFile(path.join(watchDir, 'broken.png'), png.subarray(0, 40));
    await fs.writeFile(path.join(watchDir, 'note.txt'), 'not for this rule');
    assert.ok(await until(async () => (await watcher.list()).activity.filter((e) => e.status !== 'converting').length === 2));
    await sleep(500);
    const { activity } = await watcher.list();
    assert.deepEqual(activity.map((e) => `${e.fileName} ${e.status}`).sort(), ['a.png done', 'broken.png error']);
  });

  it('is told by the system about changes in the folders below', { skip: process.platform === 'linux' && 'Linux has no such watcher' }, async () => {
    const { watcher } = await openManager('below');
    const watchDir = await folder('below');
    const deep = await folder('below', 'one', 'two');
    await fs.writeFile(path.join(deep, 'a.png'), png);
    await watcher.create({ name: 'r', watchDir, includeSubdirs: true, targetFormat: 'webp' });
    for (const timer of watcher.pollTimers.values()) clearInterval(timer);
    await fs.writeFile(path.join(deep, 'a.png'), await sharp({ create: { width: 50, height: 50, channels: 3, background: '#3c6' } }).png().toBuffer());
    assert.ok(await until(() => exists(path.join(watchDir, 'Mutabo Output', 'one', 'two', 'a.webp'))));
  });

  it('starts with a memory that has been tampered with', async () => {
    const { watcher, store } = await openManager('tampered');
    const watchDir = await folder('tampered');
    const rule = await watcher.create({ name: 'r', watchDir, targetFormat: 'webp' });
    await watcher.dispose();
    const odd = [{ ruleId: rule.id, watchDir, files: [] }, { ruleId: rule.id, watchDir, outputDir: watchDir, current: true, files: [['a.png', 5], [1], ['b.png', '1:1', { savedPath: 3 }]], gone: 7 }, 'x', null];
    await fs.writeFile(path.join(store, 'watch-files.json'), JSON.stringify(odd));
    await fs.writeFile(path.join(store, 'watch-outputs.json'), JSON.stringify([['k', { ruleIds: [], source: 4 }], 5, null]));
    const { watcher: next } = await openManager('tampered');
    assert.equal((await next.list()).rules.length, 1);
  });

  it('gives another file with the name of an earlier one a result of its own', async () => {
    const { watcher, presets, store } = await openManager('same-name');
    const dir = await folder('same-name');
    const out = path.join(dir, 'Mutabo Output');
    const away = await folder('same-name-away');
    const scan = path.join(dir, 'scan.png');
    await watcher.create({ name: 'scans', watchDir: dir, includeSubdirs: true, targetFormat: 'webp' });
    await fs.writeFile(scan, png);
    assert.ok(await until(async () => (await count(out)) === 1));
    const first = await fs.readFile(path.join(out, 'scan.webp'));

    // Saving over a file replaces its result, also when a program does it by way of another file
    await sleep(3000);
    await fs.writeFile(path.join(dir, 'scan.png.tmp'), await sharp(png).negate().png().toBuffer());
    await fs.rename(path.join(dir, 'scan.png.tmp'), scan);
    assert.ok(await until(async () => !first.equals(await fs.readFile(path.join(out, 'scan.webp')))));
    assert.deepEqual(await list(out), ['scan.webp']);
    const second = await fs.readFile(path.join(out, 'scan.webp'));

    await sleep(3000);
    await fs.rename(scan, path.join(away, 'scan.png'));
    await sleep(6000);
    await fs.writeFile(scan, png);
    assert.ok(await until(async () => (await count(out)) === 2));
    assert.ok(second.equals(await fs.readFile(path.join(out, 'scan.webp'))), 'the result of the first scan is lost');

    // Moved away and back is not new, and neither is what lies in the bin of a drive
    await sleep(3000);
    await fs.rename(scan, path.join(away, 'later.png'));
    await sleep(6000);
    await fs.rename(path.join(away, 'later.png'), scan);
    await fs.mkdir(path.join(dir, '$RECYCLE.BIN'));
    await fs.writeFile(path.join(dir, '$RECYCLE.BIN', '$R1.png'), png);
    await sleep(6000);
    assert.equal(await count(out), 2);

    // Ended without a chance to save: what was converted last is still known
    await fs.writeFile(path.join(dir, 'last.png'), png);
    assert.ok(await until(async () => (await list(out)).includes('last.webp')));
    await sleep(700);
    const copy = await folder('store', 'same-name-killed');
    await copyWatchState(store, copy);
    const memory = JSON.parse(await fs.readFile(path.join(copy, 'watch-files.json'), 'utf8'));
    memory[0].files = memory[0].files.filter(([name]) => name !== 'last.png');
    await fs.writeFile(path.join(copy, 'watch-files.json'), JSON.stringify(memory));
    watcher.dispose();
    const reopened = new WatchFolderManager(copy, converter.manager, presets);
    open.push(reopened);
    await reopened.init();
    await sleep(6000);
    assert.equal(await count(out), 3);
  });

  it('protects a user replacement with the same size and timestamp, including after restart', async () => {
    let { watcher } = await openManager('replaced-result');
    const watchDir = await folder('replaced-result');
    const outputDir = await folder('replaced-result-out');
    const input = path.join(watchDir, 'table.csv');
    const result = path.join(outputDir, 'table.json');
    await fs.writeFile(input, 'sku,qty\nA01,1\n');
    const { id } = await watcher.create({ name: 'result', watchDir, outputDir, targetFormat: 'json' });
    await watcher.scanRuleNow(id);
    const original = await fs.readFile(result, 'utf8');
    const replacement = original.replace('A01', 'A02');
    assert.notEqual(original, replacement);
    // Model a volume that timestamps both files to the same whole second.
    const stamp = 1720000000;
    await fs.utimes(result, stamp, stamp);
    const { mtimeMs, ctimeMs } = await fs.stat(result);
    Object.assign(watcher.memories.get(id).files.get(input).output, { mtimeMs, ctimeMs });
    await watcher.dispose();
    const other = path.join(outputDir, 'user.json');
    await fs.writeFile(other, replacement);
    await fs.utimes(other, stamp, stamp);
    await fs.rename(other, result);
    ({ watcher } = await openManager('replaced-result'));
    await fs.writeFile(input, 'sku,qty\nA03,3\n');
    assert.ok(await until(() => exists(path.join(outputDir, 'table (1).json'))));
    assert.equal(await fs.readFile(result, 'utf8'), replacement);
    assert.match(await fs.readFile(path.join(outputDir, 'table (1).json'), 'utf8'), /A03/);
  });

  it('detects an atomic replacement with the same source size and mtime through polling alone', async () => {
    const { watcher } = await openManager('replaced-source');
    const watchDir = await folder('replaced-source');
    const outputDir = await folder('replaced-source-out');
    const input = path.join(watchDir, 'table.csv');
    const drop = async (sku) => {
      const tmp = path.join(outputDir, 'temp.csv');
      await fs.writeFile(tmp, `sku,qty\n${sku},1\n`);
      await fs.utimes(tmp, 1720000000, 1720000000);
      await fs.rename(tmp, input);
    };
    await drop('A01');
    const { id } = await watcher.create({ name: 'source', watchDir, outputDir, targetFormat: 'json' });
    watcher.stopRuleWatcher(id);
    watcher.unchangedFiles.set(id, new Set());
    await watcher.scanRuleNow(id);
    await drop('A02');
    const found = [];
    await watcher.findNewFiles(watcher.rules[0], [input], (file) => found.push(file));
    assert.deepEqual(found, [input]);
    assert.equal((await watcher.processFileForRule(id, input)).status, 'done');
    assert.deepEqual(await list(outputDir), ['table.json']);
    assert.match(await fs.readFile(path.join(outputDir, 'table.json'), 'utf8'), /A02/);
  });

  it('bounds the identity index when paths disappear or are repeatedly reused', async () => {
    const { watcher } = await openManager('identity-limit');
    const watchDir = await folder('identity-limit');
    const rule = await watcher.create({ name: 'index', watchDir, targetFormat: 'json', enabled: false });
    for (let i = 0; i < 5100; i++) watcher.markHandled(rule, path.join(watchDir, String(i)), { size: 1, mtimeMs: 1, identity: String(i) });
    watcher.forgetMissing(rule, []);
    const memory = watcher.memories.get(rule.id);
    assert.equal(memory.gone.size, 5000);
    assert.equal(memory.byIdentity.size, memory.gone.size);
    for (let i = 0; i < 100; i++) watcher.markHandled(rule, path.join(watchDir, '5099'), { size: 1, mtimeMs: 2, identity: 'new-' + i });
    assert.equal(memory.byIdentity.size, memory.files.size + memory.gone.size);
    assert.ok(memory.byIdentity.has('new-99'));
    assert.ok(!memory.byIdentity.has('5099'));
  });

  it('remembers two different files alternating at one path without retaining stale index entries', async () => {
    const { watcher } = await openManager('alternating');
    const watchDir = await folder('alternating');
    const out = await folder('alternating-out');
    const rule = await watcher.create({ name: 'cards', watchDir, outputDir: out, targetFormat: 'json', enabled: false });
    const input = path.join(watchDir, 'same.csv');
    const artifact = path.join(converter.work, 'alternating.json');
    const source = (identity) => ({ identity, size: 10, mtimeMs: 4000 });
    for (const id of ['first', 'second']) {
      watcher.markHandled(rule, input, source(id));
      await fs.writeFile(artifact, id);
      await watcher.saveArtifact(rule, input, artifact, out, 'same.json', 1, [rule.id]);
      watcher.forgetMissing(rule, []);
    }
    assert.equal(watcher.memories.get(rule.id).byIdentity.size, 1);
    assert.ok(await watcher.takeOverFromBefore(rule, input, source('first')));
    const previous = watcher.memories.get(rule.id).files.get(input).output;
    assert.equal(await fs.readFile(previous.savedPath, 'utf8'), 'first');
  });

  it('keeps an earlier result until the new one is complete', async () => {
    const dir = await folder('replace');
    const result = path.join(dir, 'a.webp');
    await fs.writeFile(result, 'earlier');
    await assert.rejects(replaceWithCopy(path.join(dir, 'missing'), result));
    assert.equal(await fs.readFile(result, 'utf8'), 'earlier');
    await fs.writeFile(path.join(dir, 'new'), 'new');
    await replaceWithCopy(path.join(dir, 'new'), result);
    assert.equal(await fs.readFile(result, 'utf8'), 'new');
    assert.deepEqual((await list(dir)).sort(), ['a.webp', 'new']);
  });

  it('knows a result of its own that the user has renamed', async () => {
    const { watcher } = await openManager('own-renamed');
    const dir = await folder('own-renamed');
    await watcher.create({ name: 'own', watchDir: dir, outputDir: dir, targetFormat: 'webp' });
    await fs.writeFile(path.join(dir, 'a.png'), png);
    assert.ok(await until(async () => (await count(dir)) === 2));
    await sleep(3000);
    await fs.rename(path.join(dir, 'a.webp'), path.join(dir, 'b.webp'));
    await sleep(5000);
    assert.deepEqual((await list(dir)).sort(), ['a.png', 'b.webp']);
    await fs.rename(path.join(dir, 'a.png'), path.join(dir, 'c.png'));
    await sleep(5000);
    assert.deepEqual((await list(dir)).sort(), ['b.webp', 'c.png']);
    await fs.utimes(path.join(dir, 'b.webp'), new Date(), new Date());
    await sleep(5000);
    assert.deepEqual((await list(dir)).sort(), ['b.webp', 'c.png'], 'only its time has changed');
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

  it('notes what it has converted also when that could not be saved at first', async () => {
    const { watcher, store } = await openManager('unsaved');
    const dir = await folder('unsaved');
    await watcher.create({ name: 'unsaved', watchDir: dir, targetFormat: 'webp' });
    const memory = path.join(store, 'watch-files.json');
    const rename = fs.rename;
    let full = 1;
    fs.rename = async (from, to) => {
      if (to === memory && full && /a\.webp/.test(await fs.readFile(from, 'utf-8'))) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC', tried: (full = 0) });
      return rename(from, to);
    };
    await fs.writeFile(path.join(dir, 'a.png'), png);
    const noted = await until(async () => /a\.webp/.test(await fs.readFile(memory, 'utf-8').catch(() => '')));
    fs.rename = rename;
    assert.equal(full, 0);
    assert.ok(noted);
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

  it('starts at once and serves the other rules while a folder does not answer', async () => {
    const { watcher, presets, store } = await openManager('asleep');
    const [asleep, awake] = [await folder('asleep'), await folder('awake')];
    for (const watchDir of [awake, asleep]) await watcher.create({ name: 'r', watchDir, targetFormat: 'webp' });
    watcher.dispose();
    await fs.writeFile(path.join(asleep, 'while-closed.png'), png);

    let wake;
    const { calls } = observe(asleep, new Promise((r) => (wake = r)));
    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    const started = reopened.init().then(() => true);
    assert.ok(await Promise.race([started, sleep(5000)]), 'the window would not open');
    const state = async (dir) => (await reopened.list()).rules.find((r) => r.watchDir === dir).state;
    assert.equal(await state(asleep), 'starting');
    assert.ok(await until(async () => (await state(awake)) === 'watching'));
    await fs.writeFile(path.join(awake, 'a.png'), png);
    assert.ok(await until(() => exists(path.join(awake, 'Mutabo Output', 'a.webp'))));
    assert.equal(calls.length, 1, 'polls must not pile up');

    wake();
    assert.ok(await until(() => exists(path.join(asleep, 'Mutabo Output', 'while-closed.webp'))));
    assert.equal(await state(asleep), 'watching');
  });

  it('leaves a thread to the rest of the app when many folders do not answer, and still closes', async () => {
    const { watcher, presets, store } = await openManager('many-asleep');
    const root = await folder('many-asleep');
    for (let i = 0; i < 6; i++) await watcher.create({ name: 'r', watchDir: await folder('many-asleep', `${i}`), targetFormat: 'webp' });
    watcher.dispose();
    let wake;
    const { calls } = observe(root, new Promise((r) => (wake = r)));
    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    assert.ok(await Promise.race([reopened.init().then(() => true), sleep(5000)]));
    await sleep(3000);
    assert.ok(calls.length <= 3, `${calls.length} calls are waiting, and Node has four threads`);
    reopened.dispose();
    const before = calls.length;
    wake();
    await sleep(300);
    assert.equal(calls.length, before, 'nothing goes on after closing, also not for the folders that were waiting for their turn');
  });

  it('follows a change of the rule while its folder is still being looked at', async () => {
    const { watcher, presets, store } = await openManager('edit');
    const [first, second] = [await folder('edit-first'), await folder('edit-second')];
    const rule = await watcher.create({ name: 'edit', watchDir: first, targetFormat: 'webp' });
    watcher.dispose();
    await fs.writeFile(path.join(first, 'late.png'), png);
    await fs.writeFile(path.join(second, 'old.png'), png);

    let wake;
    observe(first, new Promise((r) => (wake = r)));
    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    assert.ok(await Promise.race([reopened.init().then(() => true), sleep(5000)]));
    const edited = reopened.update(rule.id, { watchDir: second });
    await sleep(200);
    wake();
    assert.equal((await edited).state, 'watching');
    await fs.writeFile(path.join(second, 'new.png'), png);
    assert.ok(await until(() => exists(path.join(second, 'Mutabo Output', 'new.webp'))));
    await sleep(3000);
    assert.deepEqual(await list(path.join(second, 'Mutabo Output')), ['new.webp'], 'what was there before stays untouched');
    assert.equal(await exists(path.join(first, 'Mutabo Output')), false);
  });

  it('converts a new file however often its folder is checked', async () => {
    const { watcher } = await openManager('often');
    const dir = await folder('often');
    const rule = await watcher.create({ name: 'often', watchDir: dir, targetFormat: 'json' });
    await fs.writeFile(path.join(dir, 'new.csv'), 'a\n1\n');
    let checking = true;
    const checks = (async () => {
      for (; checking; await sleep(50)) await watcher.pollRule(rule.id);
    })();
    const converted = await until(async () => (await count(path.join(dir, 'Mutabo Output'))) === 1, 15_000);
    checking = false;
    await checks;
    assert.ok(converted);
  });

  it('goes through a large folder in turns and misses nothing', async () => {
    const { watcher, presets, store } = await openManager('large');
    const dir = await folder('large');
    const deep = await folder('large', 'deep'); // changes in here are only found by polling
    const file = (i) => path.join(deep, `${i}.csv`);
    const FILES = 2500;
    for (let i = 0; i < FILES; i += 250) await Promise.all(Array.from({ length: 250 }, (_, k) => fs.writeFile(file(i + k), 'a\n1\n')));
    const seen = observe(dir);
    const during = async (work) => {
      seen.calls = [];
      await work();
      return seen.calls;
    };
    const lookedAt = (calls) => calls.filter((target) => target.endsWith('.csv')).length;
    const stopTimer = (manager) => clearInterval(manager.pollTimers.get(rule.id)); // polls only happen when the test asks for one

    let rule;
    const atFirst = await during(async () => {
      rule = await watcher.create({ name: 'l', watchDir: dir, includeSubdirs: true, targetFormat: 'json' });
      stopTimer(watcher);
    });
    assert.equal(lookedAt(atFirst), FILES, 'every file is looked at once');
    const covered = new Set();
    let total = 0;
    for (let i = 0; i < 20 && covered.size < FILES; i++) {
      const calls = await during(() => watcher.pollRule(rule.id));
      assert.ok(lookedAt(calls) <= 1000, `${lookedAt(calls)} files in one poll`);
      total += lookedAt(calls);
      for (const target of calls) if (target.endsWith('.csv')) covered.add(target);
    }
    assert.equal(covered.size, FILES, 'every file gets its turn');
    assert.ok(total < FILES + 1000, 'no file has a second turn before all had one');

    // What is new, or has been away, does not have to wait for its turn
    await fs.rm(file(7));
    await watcher.pollRule(rule.id);
    await fs.writeFile(file(7), 'a\n1\n2\n');
    await fs.writeFile(file('new'), 'a\n1\n');
    const next = await during(() => watcher.pollRule(rule.id));
    assert.ok(next.includes(file(7)) && next.includes(file('new')));
    await fs.writeFile(file(1234), 'a\n1\n2\n');
    const out = path.join(dir, 'Mutabo Output', 'deep');
    assert.ok(await until(async () => (await watcher.pollRule(rule.id), (await count(out)) === 3)));

    watcher.dispose();
    await fs.writeFile(file('while-closed'), 'a\n1\n');
    await fs.writeFile(file(2345), 'a\n1\n2\n');
    const reopened = new WatchFolderManager(store, converter.manager, presets);
    open.push(reopened);
    await reopened.init();
    assert.ok(await until(async () => (await count(out)) === 5));
    assert.deepEqual((await list(out)).sort(), ['1234.json', '2345.json', '7.json', 'new.json', 'while-closed.json']);

    // Another disk with the same names may come back
    stopTimer(reopened);
    await reopened.pollRule(rule.id);
    seen.answer = Promise.reject(new Error('unplugged'));
    seen.answer.catch(() => {});
    await reopened.pollRule(rule.id);
    assert.equal((await reopened.list()).rules[0].state, 'folder-missing');
    seen.answer = undefined;
    assert.ok(lookedAt(await during(() => reopened.pollRule(rule.id))) >= FILES);
  });

  it('shares the turns between rules, and leaves small folders their full check', async () => {
    const { watcher } = await openManager('shared');
    const seen = [];
    for (const [name, files] of [['shared-a', 700], ['shared-b', 700], ['shared-small', 20]]) {
      const dir = await folder(name);
      await Promise.all(Array.from({ length: files }, (_, i) => fs.writeFile(path.join(dir, `${i}.csv`), 'a\n1\n')));
      const { id } = await watcher.create({ name, watchDir: dir, targetFormat: 'json' });
      clearInterval(watcher.pollTimers.get(id));
      seen.push({ id, ...observe(dir) });
    }
    for (const { id } of seen) await watcher.pollRule(id);
    const [a, b, small] = seen.map(({ calls }) => calls.filter((target) => target.endsWith('.csv')).length);
    assert.ok(a <= 500 && b <= 500, `${a} and ${b} files in one round`);
    assert.equal(small, 20);
  });
});
