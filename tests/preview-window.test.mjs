// The preview and the command palette both own the keyboard. Only the front one may run a command.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { startMutaboServer } from '../dist-server/server/createApp.js';

const noScreen = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;

it('keeps the preview on screen and Ctrl+K away from the queue', { skip: noScreen && 'Electron needs a screen', timeout: 90_000 }, async (t) => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-preview-'));
  const server = await startMutaboServer({ projectRoot: process.cwd(), port: 0, userDataDir: work, defaultOutputDir: work });
  t.after(async () => {
    await server.close();
    await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const script = fileURLToPath(new URL('./helpers/preview-in-electron.cjs', import.meta.url));
  const args = [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), script, work, server.url];
  const child = spawn(electron, args, { stdio: 'ignore', timeout: 75_000 });
  await new Promise((resolve, reject) => child.once('exit', resolve).once('error', reject));
  const result = JSON.parse(await fs.readFile(path.join(work, 'report.json'), 'utf8'));
  assert.deepEqual(result, { overflow: 0, canFocus: true, wrapped: true, inside: true, hiddenSearch: false, restored: true });
  assert.equal(server.manager.outputs.size, 0);
  assert.equal(server.manager.activeJobs.size, 0);
});
