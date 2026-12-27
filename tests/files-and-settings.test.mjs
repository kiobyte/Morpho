// Saving results and settings must never lose data: no overwritten names, no silent fallbacks, no wiped settings files.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { PipelineEngine } from '../dist-server/server/engines/pipelineEngine.js';
import { PresetStore } from '../dist-server/server/engines/presetStore.js';
import { WatchFolderManager } from '../dist-server/server/engines/watchFolderEngine.js';
import { copyWithoutOverwrite, JsonListFile, moveWithoutOverwrite } from '../dist-server/server/engines/safeFiles.js';
import { createConverter } from './helpers/convert.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, timeoutMs = 30_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(100)) if (await check()) return true;
  return false;
}
const list = (dir) => fs.readdir(dir).catch(() => []);
const exists = (file) => fs.access(file).then(() => true, () => false);

describe('Saving files and settings', { concurrency: true }, () => {
  let work;
  let png;
  let converter;
  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-files-'));
    converter = await createConverter('files');
    png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#36c' } }).png().toBuffer();
  });
  after(async () => {
    await converter.dispose();
    await fs.rm(work, { recursive: true, force: true });
  });

  it('keeps its address, and still starts when another program has it', async () => {
    const start = (port) => startMutaboServer({ projectRoot: work, port, anyPortIfTaken: true, serveDist: false, userDataDir: path.join(work, 'address') });
    const first = await start(0);
    const { port } = first;
    const second = await start(port);
    assert.notEqual(second.port, port);
    assert.equal((await fetch(`${second.url}/api/capabilities`)).status, 200);
    await Promise.all([first.close(), second.close()]);
    const again = await start(port);
    assert.equal(again.port, port);
    await again.close();
    const blocked = await start(port);
    await assert.rejects(startMutaboServer({ projectRoot: work, port, serveDist: false, userDataDir: path.join(work, 'address') }), /EADDRINUSE/);
    await blocked.close();
  });

  it('gives simultaneous results with the same name a file each', async () => {
    const dir = path.join(work, 'race');
    const sources = await Promise.all(
      Array.from({ length: 24 }, async (_, i) => {
        const src = path.join(work, `race-src-${i}`);
        await fs.writeFile(src, `content ${i}`);
        return src;
      })
    );
    const saved = await Promise.all(sources.map((src) => copyWithoutOverwrite(src, dir, 'a.tar.gz')));
    const contents = await Promise.all(saved.map((file) => fs.readFile(file, 'utf-8')));
    assert.equal(new Set(contents).size, 24);
    assert.ok(saved.some((file) => file.endsWith('a (1).tar.gz')));
  });

  it('gives a large copy its name only when it is complete', async () => {
    const dir = path.join(work, 'large');
    const src = path.join(work, 'large.bin');
    await fs.writeFile(src, Buffer.alloc(40 * 1024 * 1024, 7));
    let half = 0;
    let done = false;
    const look = (async () => {
      while (!done) {
        const st = await fs.stat(path.join(dir, 'large.bin')).catch(() => null);
        if (st && st.size > 0 && st.size < 40 * 1024 * 1024) half++;
        await new Promise((r) => setImmediate(r));
      }
    })();
    const saved = await Promise.all([1, 2, 3].map(() => copyWithoutOverwrite(src, dir, 'large.bin'))).finally(() => (done = true));
    await look;
    assert.equal(half, 0);
    assert.deepEqual(saved.map((file) => path.basename(file)).sort(), ['large (1).bin', 'large (2).bin', 'large.bin']);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['large (1).bin', 'large (2).bin', 'large.bin'], 'nothing else is left');
  });

  it('backs up a damaged settings file before writing a new one', async () => {
    const dir = path.join(work, 'damaged');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'presets.json');
    const damaged = '[{"id":"preset-1","name":"my preset","targetFor';
    await fs.writeFile(file, damaged);
    for (let start = 0; start < 2; start++) assert.deepEqual(await new PresetStore(dir).list(), []);

    const store = new PresetStore(dir);
    await store.create({ name: 'new', targetFormat: 'png' });
    const backups = (await list(dir)).filter((name) => name.includes('.broken-'));
    assert.equal(backups.length, 1, 'starting several times must not pile up backups');
    assert.equal(await fs.readFile(path.join(dir, backups[0]), 'utf-8'), damaged);
    assert.match(store.notice, /已备份/);
    assert.equal((await new PresetStore(dir).list()).length, 1);
  });

  it('keeps entries it cannot understand in a backup', async () => {
    const dir = path.join(work, 'unknown');
    await fs.mkdir(dir, { recursive: true });
    const good = { id: 'preset-1', name: 'ok', targetFormat: 'png' };
    const future = { id: 'preset-2', name: 'from a later version', targetFormat: 'some-new-format' };
    await fs.writeFile(path.join(dir, 'presets.json'), JSON.stringify([good, future]));
    assert.equal((await new PresetStore(dir).list()).length, 1);
    const [backup] = (await list(dir)).filter((name) => name.includes('.broken-'));
    assert.match(await fs.readFile(path.join(dir, backup), 'utf-8'), /some-new-format/);
  });

  it('does not show what could not be saved', async () => {
    const dir = path.join(work, 'unsaved');
    await fs.mkdir(path.join(dir, 'gone'), { recursive: true });
    for (const [store, input, all] of [
      [new PresetStore(path.join(dir, 'gone')), { name: 'a', targetFormat: 'webp' }, (s) => s.list()],
      [new PipelineEngine(path.join(dir, 'gone')), { name: 'a', steps: [{ id: 's1', type: 'pdf-compress' }] }, async (s) => (await s.list()).pipelines],
    ]) {
      const kept = await store.create(input);
      await fs.rm(path.join(dir, 'gone'), { recursive: true });
      await fs.writeFile(path.join(dir, 'gone'), 'a file where the folder was');
      await assert.rejects(store.create({ ...input, name: 'b' }));
      await assert.rejects(store.update(kept.id, { name: 'c' }));
      await assert.rejects(store.delete(kept.id));
      assert.deepEqual((await all(store)).map((entry) => entry.name), ['a']);
      await fs.rm(path.join(dir, 'gone'));
      await fs.mkdir(path.join(dir, 'gone'));
    }
  });

  it('waits while another program has the file open', async () => {
    const file = path.join(work, 'scanned', 'list.json');
    const store = new JsonListFile(file, '测试文件');
    const rename = fs.rename;
    let refused = 0;
    fs.rename = async (from, to) => {
      if (to === file && refused < 3) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM', tried: ++refused });
      return rename(from, to);
    };
    try {
      await store.save([1]);
    } finally {
      fs.rename = rename;
    }
    assert.equal(refused, 3);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf-8')), [1]);
    assert.deepEqual(await list(path.dirname(file)), ['list.json'], 'no temporary files left');
  });

  it('saves again after one failed save', async () => {
    const file = path.join(work, 'flaky', 'list.json');
    await fs.mkdir(file, { recursive: true }); // a folder in the way makes the first save fail
    const store = new JsonListFile(file, '测试文件');
    await assert.rejects(store.save([1]));
    await fs.rmdir(file);
    await store.save([2]);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf-8')), [2]);
    assert.deepEqual(await list(path.dirname(file)), ['list.json'], 'no temporary files left');
  });

  it('says where a result went when the chosen folder cannot be written to, closes despite open event streams, and cleans up', async () => {
    const userDataDir = path.join(work, 'server');
    const blocker = path.join(work, 'not-a-folder');
    await fs.writeFile(blocker, 'x');
    const handle = await startMutaboServer({ projectRoot: work, port: 0, serveDist: false, userDataDir });
    const post = (route, body) =>
      fetch(`${handle.url}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then((res) => res.json());
    let result;
    try {
      const { file } = await post('/api/upload-text', { content: '{"a":1}', filename: `p2-fallback-${process.pid}.json` });
      const chosen = path.join(blocker, 'out');
      ({ result } = await post('/api/convert', {
        uploadId: file.id,
        targetFormat: 'yaml',
        outputMode: 'custom',
        customOutputDir: chosen,
      }));
      assert.ok(result.warnings?.some((w) => w.includes(chosen)), JSON.stringify(result.warnings));
      assert.ok(await exists(result.savedPath));

      const stream = await fetch(`${handle.url}/api/watch/events`);
      const temporary = handle.manager.outputs.get(result.jobId).outputPath;
      assert.ok(await exists(temporary));
      const started = Date.now();
      await handle.close();
      assert.ok(Date.now() - started < 3000, 'closing must not wait for event streams');
      await stream.body.cancel().catch(() => {});
      assert.equal(await exists(temporary), false, 'temporary files are removed on close');
      assert.ok(await exists(result.savedPath), 'the saved result stays');
    } finally {
      if (result?.savedPath) await fs.rm(result.savedPath, { force: true });
    }
  });

  it('keeps one file while somebody tries settings on a result, unless it was changed meanwhile', async () => {
    const out = path.join(work, 'tries');
    const handle = await startMutaboServer({ projectRoot: work, port: 0, serveDist: false, userDataDir: path.join(work, 'tries-data') });
    const post = (route, body) =>
      fetch(`${handle.url}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((res) => res.json());
    try {
      const { file } = await post('/api/upload-text', { content: '{"b":1,"a":2}', filename: 'try.json' });
      const convert = (targetFormat, options, replaces) =>
        post('/api/convert', { uploadId: file.id, targetFormat, options, outputMode: 'custom', customOutputDir: out, replaces: replaces?.result.jobId });
      const first = await convert('yaml', {});
      assert.equal(first.replaced, false);

      const sorted = await convert('yaml', { sortKeys: true }, first);
      assert.deepEqual([sorted.replaced, sorted.result.savedPath], [true, first.result.savedPath]);
      assert.equal(await fs.readFile(sorted.result.savedPath, 'utf-8'), 'a: 2\nb: 1\n');

      const other = await convert('xml', {}, sorted);
      assert.equal(other.replaced, true);
      assert.deepEqual(await list(out), ['try.xml']);

      await fs.appendFile(other.result.savedPath, '<!-- mine -->');
      const last = await convert('xml', { pretty: false }, other);
      assert.equal(last.replaced, false);
      assert.deepEqual((await list(out)).sort(), ['try (1).xml', 'try.xml']);
      assert.match(await fs.readFile(path.join(out, 'try.xml'), 'utf-8'), /mine/);
    } finally {
      await handle.close();
    }
  });

  it('saves the new result next to the old one while that is open in another program', async (t) => {
    const out = path.join(work, 'open');
    const handle = await startMutaboServer({ projectRoot: work, port: 0, serveDist: false, userDataDir: path.join(work, 'open-data') });
    const post = async (route, body) => {
      const res = await fetch(`${handle.url}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(res.headers.get('cache-control'), 'private, no-store', 'the answer tells what is in the file');
      return res.json();
    };
    try {
      const { file } = await post('/api/upload-text', { content: '{"b":1,"a":2}', filename: 'open.json' });
      const convert = (options, replaces) =>
        post('/api/convert', { uploadId: file.id, targetFormat: 'yaml', options, outputMode: 'custom', customOutputDir: out, replaces });
      const first = await convert({});
      const { rename } = fs;
      t.mock.method(fs, 'rename', (from, to) =>
        to === first.result.savedPath ? Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })) : rename(from, to)
      );
      const second = await convert({ sortKeys: true }, first.result.jobId);
      assert.equal(path.dirname(second.result.savedPath), out);
      assert.equal(await fs.readFile(second.result.savedPath, 'utf-8'), 'a: 2\nb: 1\n');
      assert.deepEqual(second.result.warnings ?? [], []);
    } finally {
      await handle.close();
    }
  });

  it('reads its settings although another program has them open for a moment', async (t) => {
    const file = path.join(work, 'busy.json');
    await fs.writeFile(file, '[{"id":1}]');
    const { readFile } = fs;
    let refused = 0;
    t.mock.method(fs, 'readFile', (target, ...rest) =>
      target === file && refused++ < 3 ? Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })) : readFile(target, ...rest)
    );
    assert.deepEqual(await new JsonListFile(file).load(), [{ id: 1 }]);
    assert.deepEqual((await list(work)).filter((name) => name.startsWith('busy')), ['busy.json']);
  });

  it('frees old temporary files but keeps saved results and the user’s own files', async () => {
    const own = await createConverter('expiry');
    try {
      const { manager } = own;
      const source = path.join(own.work, 'mine.png');
      await fs.writeFile(source, png);
      const upload = await manager.registerUpload(source, 'mine.png', 'png', 'image/png');
      const [saved, unsaved] = [await manager.runConversion(upload.id, 'webp'), await manager.runConversion(upload.id, 'jpg')];
      saved.savedPath = path.join(own.work, 'mine.webp');
      await fs.copyFile(manager.outputs.get(saved.jobId).outputPath, saved.savedPath);
      await sleep(20);
      await manager.releaseOldFiles(0);
      assert.deepEqual(await list(manager.outputsDir), []);
      assert.equal(manager.outputs.get(saved.jobId)?.outputPath, saved.savedPath, 'preview and download go on working');
      assert.equal(manager.outputs.has(unsaved.jobId), false);
      assert.ok(await exists(source));
      assert.ok(manager.uploads.has(upload.id));
    } finally {
      await own.dispose();
    }
  });

  it('watch rules: catch up on files added while closed, keep subfolders, and leave no temporary copies', async () => {
    const store = path.join(work, 'watch-store');
    const dir = path.join(work, 'watch-in');
    const deep = path.join(dir, 'a', 'b', 'c', 'd', 'e', 'f');
    await fs.mkdir(deep, { recursive: true });
    await fs.mkdir(store, { recursive: true });
    await fs.writeFile(path.join(dir, 'before.png'), png);
    const start = async () => {
      const watcher = new WatchFolderManager(store, converter.manager, new PresetStore(store));
      await watcher.init();
      return watcher;
    };
    const out = path.join(dir, 'Mutabo Output');

    let watcher = await start();
    const rule = await watcher.create({ name: 'in', watchDir: dir, includeSubdirs: true, targetFormat: 'webp' });
    await fs.writeFile(path.join(dir, 'a', 'same.png'), png);
    await fs.writeFile(path.join(deep, 'same.png'), png);
    const deepOut = path.join(out, path.relative(dir, deep), 'same.webp');
    assert.ok(await until(async () => (await exists(path.join(out, 'a', 'same.webp'))) && (await exists(deepOut))));
    assert.ok(await until(async () => (await list(converter.manager.outputsDir)).length === 0), 'no temporary copies');
    watcher.dispose();

    await fs.writeFile(path.join(dir, 'while-closed.png'), png);
    const changed = path.join(dir, 'a', 'same.png');
    await fs.writeFile(changed, await sharp(png).resize(20).png().toBuffer());
    watcher = await start();
    assert.ok(await until(() => exists(path.join(out, 'while-closed.webp'))));
    assert.ok(await until(async () => (await sharp(await fs.readFile(path.join(out, 'a', 'same.webp'))).metadata()).width === 20));
    assert.ok((await watcher.list()).activity.some((ev) => /关闭期间有 2 个新文件/.test(ev.error ?? '')));
    assert.deepEqual((await list(out)).sort(), ['a', 'while-closed.webp'], 'files from before the rule stay untouched');
    assert.deepEqual((await list(path.join(out, 'a'))).sort(), ['b', 'same.webp'], 'a changed source replaces its result');

    // Whatever arrives while a rule is paused is not converted behind the user's back
    await watcher.update(rule.id, { enabled: false });
    await fs.writeFile(path.join(dir, 'while-paused.png'), png);
    watcher.dispose();
    watcher = await start();
    await watcher.update(rule.id, { enabled: true });
    await sleep(4000);
    watcher.dispose();
    assert.equal(await exists(path.join(out, 'while-paused.webp')), false);
  });
});

// These tests simulate Windows sharing violations and delayed writes outside the concurrent suite.
it('numbers a new result when another file takes its place during a busy rename retry', async (t) => {
  const converter = await createConverter('busy-output');
  const { work, manager } = converter;
  const watcher = new WatchFolderManager(work, manager, new PresetStore(work));
  t.after(async () => {
    await watcher.dispose();
    await converter.dispose();
  });
  await watcher.init();
  const out = path.join(work, 'out');
  const rule = await watcher.create({ name: 'busy', watchDir: work, outputDir: out, targetFormat: 'json', enabled: false });
  const source = path.join(work, 'table.csv');
  const result = path.join(out, 'table.json');
  const artifact = path.join(work, 'artifact.json');
  const save = () => watcher.saveArtifact(rule, source, artifact, out, 'table.json', 1, [rule.id]);
  watcher.markHandled(rule, source, { size: 10, mtimeMs: 1000, identity: 'source' });
  await fs.writeFile(artifact, 'original');
  await save();
  await fs.writeFile(artifact, 'updated');
  const { rename } = fs;
  let attempts = 0;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === result && ++attempts === 1) {
      await fs.writeFile(result + '.new', 'userdata');
      await rename(result + '.new', result);
      throw Object.assign(new Error('file busy'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  const saved = await save();
  assert.equal(attempts, 1);
  assert.equal(await fs.readFile(result, 'utf8'), 'userdata');
  assert.equal(await fs.readFile(saved, 'utf8'), 'updated');
  assert.deepEqual((await list(out)).sort(), ['table (1).json', 'table.json']);
});

it('goes on with its results after an update, after a backup, and on a disk that numbers no files', async (t) => {
  const converter = await createConverter('known-results');
  const { work, manager } = converter;
  t.after(() => converter.dispose());
  const run = async (name, between, numbered = true) => {
    const store = path.join(work, name);
    const dir = path.join(store, 'in');
    const out = path.join(store, 'out');
    const input = path.join(dir, 'a.csv');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(input, 'x\n1\n');
    const open = async () => {
      const watcher = new WatchFolderManager(store, manager, new PresetStore(store));
      await watcher.init();
      return watcher;
    };
    let watcher = await open();
    const { id } = await watcher.create({ name, watchDir: dir, outputDir: out, targetFormat: 'json' });
    await watcher.scanRuleNow(id);
    assert.deepEqual(await list(out), ['a.json'], name);
    await watcher.dispose();
    await between(store, path.join(out, 'a.json'));
    watcher = await open();
    const becomes = async (file, rows) => {
      for (let i = 0; i < 60; i++) {
        await watcher.pollRule(id);
        await sleep(100);
        const text = await fs.readFile(path.join(out, file), 'utf8').catch(() => '[]');
        if (JSON.parse(text || '[]').length === rows) break;
      }
      assert.deepEqual(await list(out), [file], `${name}: ${file}`);
      assert.equal(JSON.parse(await fs.readFile(path.join(out, file), 'utf8')).length, rows, `${name}: ${file}`);
    };
    if (numbered) {
      await fs.rename(input, path.join(dir, 'b.csv'));
      await becomes('b.json', 1);
      await fs.rename(path.join(dir, 'b.csv'), input);
      await becomes('a.json', 1);
    }
    await fs.writeFile(input, 'x\n1\n2\n');
    await becomes('a.json', 2);
    await watcher.dispose();
  };

  await run('older-version', async (store) => {
    for (const file of ['watch-files.json', 'watch-outputs.json']) {
      const drop = (key, value) => {
        if (value && typeof value === 'object' && 'savedPath' in value && 'mtimeMs' in value) delete value.identity;
        if (value && typeof value === 'object' && 'ruleIds' in value) delete value.identity;
        return value;
      };
      const at = path.join(store, file);
      const text = await fs.readFile(at, 'utf8').catch(() => null);
      if (text) await fs.writeFile(at, JSON.stringify(JSON.parse(text, drop)));
    }
  });
  await run('backup', async (_, result) => {
    const before = await fs.stat(result);
    await sleep(20);
    if (process.platform === 'win32') execFileSync('attrib', ['-A', result]);
    else await fs.chmod(result, 0o600);
    const { mtimeMs, ctimeMs } = await fs.stat(result);
    assert.equal(mtimeMs, before.mtimeMs);
    assert.notEqual(ctimeMs, before.ctimeMs);
  });
  for (const name of ['stat', 'lstat']) {
    const real = fs[name];
    t.mock.method(fs, name, async (...args) => Object.assign(await real(...args), { ino: 0 }));
  }
  await run('no-numbers', async () => {}, false);
});

it('leaves user files in place if either end of a move is replaced during a retry', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-busy-move-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const from = path.join(dir, 'old');
  const to = path.join(dir, 'new');
  const { rename } = fs;
  for (const changed of [from, to]) {
    await fs.writeFile(from, 'original');
    const { ino } = await fs.stat(from);
    const attempt = t.mock.method(fs, 'rename', async (src, dest) => {
      await fs.writeFile(changed + '.new', 'userdata');
      await rename(changed + '.new', changed);
      throw Object.assign(new Error('file busy'), { code: 'EBUSY' });
    }, { times: 1 });
    await assert.rejects(moveWithoutOverwrite(from, dir, 'new', async () => (await fs.stat(from)).ino === ino), { code: 'EBUSY' });
    assert.equal(attempt.mock.callCount(), 1);
    assert.equal(await fs.readFile(changed, 'utf8'), 'userdata');
    if (changed === from) assert.equal(await exists(to), false);
    else assert.equal(await fs.readFile(from, 'utf8'), 'original');
  }
});

it('finishes a pending rule edit before closing and refuses to confirm an abandoned write', async (t) => {
  const converter = await createConverter('closing-rules');
  const { work, manager } = converter;
  t.after(() => converter.dispose());
  const watcher = new WatchFolderManager(work, manager, new PresetStore(work));
  await watcher.init();
  const { id } = await watcher.create({ name: 'old', watchDir: work, targetFormat: 'json', enabled: false });
  const { writeFile } = fs;
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.mock.method(fs, 'writeFile', async (file, ...args) => {
    if (String(file).startsWith(watcher.filePath + '.')) {
      started.resolve();
      await resume.promise;
    }
    return writeFile(file, ...args);
  });
  const editing = watcher.update(id, { name: 'new' });
  await started.promise;
  const closing = watcher.dispose();
  resume.resolve();
  const [updated] = await Promise.all([editing, closing]);
  assert.equal(updated.name, 'new');
  assert.equal(JSON.parse(await fs.readFile(watcher.filePath, 'utf8'))[0].name, 'new');
  const file = new JsonListFile(path.join(work, 'closed.json'));
  file.saveSync(['final']);
  await assert.rejects(file.save(['late']), /未保存/);
  assert.deepEqual(JSON.parse(await fs.readFile(file.filePath, 'utf8')), ['final']);
});
