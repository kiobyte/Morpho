import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PresetStore } from '../dist-server/server/engines/presetStore.js';
import { createConverter } from './helpers/convert.mjs';

async function setup(t, cores) {
  // The implementation reads the available parallelism when the module is loaded.
  const probe = t.mock.method(os, 'availableParallelism', () => cores);
  const { WatchFolderManager } = await import(`../dist-server/server/engines/watchFolderEngine.js?cores=${cores}`);
  probe.mock.restore();
  const { work, manager, dispose } = await createConverter('limits');
  const watcher = new WatchFolderManager(work, manager, new PresetStore(work));
  t.after(async () => {
    await watcher.dispose();
    await dispose();
  });
  await watcher.init();
  const rule = async (name, enabled = false) => {
    const watchDir = path.join(work, name);
    await fs.mkdir(watchDir);
    return watcher.create({ name, watchDir, enabled, targetFormat: 'json' });
  };
  return { watcher, manager, rule };
}

for (const [cores, limit] of [[1, 1], [3, 3], [32, 8]]) {
  it(`limits watch rules to ${limit} simultaneous conversions with ${cores} available CPUs`, { timeout: 30_000 }, async (t) => {
    const { watcher, manager, rule } = await setup(t, cores);
    const rules = [await rule('first'), await rule('second')];
    let active = 0;
    let peak = 0;
    const convert = manager.runConversion.bind(manager);
    const gate = Promise.withResolvers();
    t.mock.method(manager, 'runConversion', async (...args) => {
      peak = Math.max(peak, ++active);
      if (active === limit) setTimeout(gate.resolve, 150);
      try {
        await gate.promise;
        return await convert(...args);
      } finally {
        active--;
      }
    });
    for (const { watchDir } of rules) {
      for (let i = 0; i < 6; i++) await fs.writeFile(path.join(watchDir, i + '.csv'), `name,id\nAri,${i}`);
    }
    const scans = Promise.all(rules.map(({ id }) => watcher.scanRuleNow(id)));
    // Let other waiting jobs reach the same barrier before the first worker can finish.
    const timer = setTimeout(() => gate.resolve(), 10_000);
    try {
      const results = (await scans).flat();
      assert.equal(results.filter(e => e.status === 'done').length, 12);
      assert.equal(peak, limit);
    } finally {
      clearTimeout(timer);
      gate.resolve();
    }
  });
}

it('waits for an exclusive Windows writer even after the file size has settled', {
  skip: process.platform !== 'win32', timeout: 45_000,
}, async (t) => {
  const { watcher, rule } = await setup(t, 2);
  const { id, watchDir } = await rule('locked', true);
  const file = path.join(watchDir, 'late.csv');
  const events = [];
  watcher.events.on('activity', e => events.push(e));
  const writer = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $stream = [IO.File]::Open($env:TEST_CSV, 'CreateNew', 'Write', 'None')
    try {
      $bytes = [Text.Encoding]::UTF8.GetBytes("name,id" + [Environment]::NewLine + "Ari,5")
      $stream.Write($bytes, 0, $bytes.Length)
      $stream.Flush()
      [Console]::WriteLine('locked')
      [Console]::ReadLine() | Out-Null
    } finally { $stream.Dispose() }
  `], { env: { ...process.env, TEST_CSV: file }, timeout: 25_000, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(writer, 'close');
  try {
    const ready = await Promise.race([once(writer.stdout, 'data'), closed]);
    assert.match(String(ready[0]), /locked/);
    await assert.rejects(fs.open(file, 'r+'), { code: 'EBUSY' });
    // Force a scan as well, so a late fs.watch notification cannot give a false pass.
    const scan = watcher.scanRuleNow(id);
    await sleep(4500);
    assert.deepEqual(events, []);
    writer.stdin.end('\n');
    assert.equal((await closed)[0], 0);
    await scan;
    for (let i = 0; i < 100 && !events.some(e => e.status === 'done'); i++) await sleep(100);
    assert.deepEqual(events.map(e => e.status), ['converting', 'done']);
    assert.match(await fs.readFile(path.join(watchDir, 'Mutabo Output', 'late.json'), 'utf8'), /Ari/);
  } finally {
    if (writer.exitCode === null) writer.kill();
    await closed;
  }
});
