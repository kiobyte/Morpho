import { it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import electron from 'electron';

const noScreen = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;

it('starts the desktop with a migrated profile and a busy port, runs the pipeline UI and quits cleanly', {
  skip: noScreen && 'Electron needs a screen',
  timeout: 100_000,
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-desktop-'));
  try {
    const old = path.join(dir, 'Morpho');
    await fs.mkdir(old);
    await fs.writeFile(path.join(old, 'morpho-quick-settings.json'), JSON.stringify({ enabled: false, shortcut: 'Alt+U' }));
    const args = [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'tests/helpers/desktop.cjs', dir];
    await promisify(execFile)(electron, args, { timeout: 90_000, killSignal: 'SIGKILL' });
    assert.equal(await fs.readFile(path.join(dir, 'desktop-result'), 'utf8'), 'passed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
