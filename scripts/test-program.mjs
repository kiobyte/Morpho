/**
 * Starts the finished program and converts a picture with it, which fails when something was left out of the package. Only for
 * CI: it changes the settings of the account it runs in.
 *
 *   node scripts/test-program.mjs release/win-unpacked/Mutabo.exe
 */
import { requireDisposableWindows } from './windows-test-account.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { powershell, reachMain, sleep, until } from './drive-window.mjs';

const [program] = process.argv.slice(2);
assert.ok(program && existsSync(program), 'Usage: node scripts/test-program.mjs <Mutabo.exe>');
requireDisposableWindows();

const DEBUG_PORT = 9341;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'program-'));
const started = Date.now();
const child = spawn(path.resolve(program), [`--remote-debugging-port=${DEBUG_PORT}`], { stdio: 'ignore' });
const gone = new Promise((resolve) => child.once('exit', () => resolve(true)));
const run = await reachMain(DEBUG_PORT);
if (process.platform === 'win32') {
  // Only a window that can be seen has a title there
  await until('a window to see', () => powershell(`(Get-Process Mutabo | Where-Object MainWindowTitle).MainWindowTitle`));
}
console.log(`On screen after ${((Date.now() - started) / 1000).toFixed(1)} s`);

const { file } = await run(`post('/api/sample/sample-poster-png')`);
const convert = async (uploadId, targetFormat) => {
  const { result, error } = await run(`post('/api/convert', ${JSON.stringify({ uploadId, targetFormat, outputMode: 'custom', customOutputDir: work })})`);
  assert.ok(result?.outputSize > 0, `No ${targetFormat}: ${error}`);
  return result;
};
await convert(file.id, 'webp');
const pdf = await convert(file.id, 'pdf');
const { files } = await run(`post('/api/register-paths', { paths: [${JSON.stringify(pdf.savedPath)}] })`);
await convert(files[0].id, 'png');

await run('app.updateBackgroundSettings({ keepWatching: false })');
run('app.close()').catch(() => {});
assert.ok(await Promise.race([gone, sleep(20_000)]), 'The program did not close');
await sleep(1500); // its helpers end a moment later
await fs.rm(work, { recursive: true, force: true });
console.log(`${path.basename(program)}: PASSED`);
