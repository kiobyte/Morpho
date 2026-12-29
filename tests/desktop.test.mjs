import { it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import electron from 'electron';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { generateSampleFile } from '../dist-server/server/engines/sampleFactory.js';

const noScreen = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
const launch = (helper, dir) => promisify(execFile)(electron, [
  ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `tests/helpers/${helper}.cjs`, dir,
], { timeout: 120_000, killSignal: 'SIGKILL' });

it('uses an exclusive profile probe and preserves any pre-existing file', async t => {
  const { probeProfile } = createRequire(import.meta.url)('../dist-electron/profile.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-profile-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, `${process.pid}.tmp`);
  probeProfile(dir);
  assert.deepEqual(await fs.readdir(dir), []);
  await fs.writeFile(file, 'keep this document');
  assert.throws(() => probeProfile(dir), { code: 'EEXIST' });
  assert.equal(await fs.readFile(file, 'utf8'), 'keep this document');
});

it('diagnoses a failed profile write when the instance lock cannot be taken', { skip: noScreen }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-startup-'));
  try {
    await assert.rejects(launch('unwritable', dir), { code: 1 });
    const message = await fs.readFile(path.join(dir, 'dialog'), 'utf8');
    assert.match(message, /cannot write|写不进去/);
    assert.ok(message.includes(path.join(dir, 'Mutabo')), message);
    assert.match(message, /EISDIR|EPERM|EACCES/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

it('starts the desktop with a migrated profile and a busy port, runs the pipeline UI and quits cleanly', {
  skip: noScreen && 'Electron needs a screen',
  timeout: 130_000,
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-desktop-'));
  try {
    const old = path.join(dir, 'Morpho');
    await fs.mkdir(old);
    await fs.writeFile(path.join(old, 'morpho-quick-settings.json'), JSON.stringify({ enabled: false, shortcut: 'Alt+U' }));
    await fs.writeFile(path.join(old, 'morpho-background-settings.json'), JSON.stringify({ explained: true }));
    await sharp({ create: { width: 500, height: 400, channels: 3, background: 'white' } })
      .png().toFile(path.join(dir, 'a-long-file-name-on-a-narrow-screen.png'));
    await fs.copyFile('tests/fixtures/password.pdf', path.join(dir, 'password.pdf'));
    const audio = await generateSampleFile('sample-synth-wav', dir);
    await fs.rename(audio.filePath, path.join(dir, 'song.wav'));
    await launch('desktop', dir);
    assert.equal(await fs.readFile(path.join(dir, 'desktop-result'), 'utf8'), 'passed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

it('shows its window for a file from the menu, even while it is starting without one at login', {
  skip: noScreen && 'Electron needs a screen',
  timeout: 130_000,
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-hidden-'));
  try {
    await fs.writeFile(path.join(dir, 'orders.csv'), 'name,age\nAri,5');
    await launch('hidden-start', dir);
    assert.equal(await fs.readFile(path.join(dir, 'desktop-result'), 'utf8'), 'passed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
