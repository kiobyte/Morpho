/**
 * Installs the latest release on this Windows computer, changes some settings in it, installs the new version over it, and
 * checks that it took the place of the old one with everything in it. Only for CI: it starts by deleting the settings of the
 * account it runs in.
 *
 *   node scripts/test-upgrade.mjs release/Mutabo-Setup-….exe
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [newSetup] = process.argv.slice(2);
assert.ok(newSetup && existsSync(newSetup), 'Usage: node scripts/test-upgrade.mjs <new setup.exe>');
assert.equal(process.platform, 'win32', 'The installer only runs on Windows');
assert.ok(process.env.CI, 'This would delete your own settings');

const NAMES = /^(Morpho|Mutabo)\b/;
const DEBUG_PORT = 9339;
const SHORTCUT = 'Alt+Shift+F9';
const NET_LOG = path.join(os.tmpdir(), 'upgrade-test-net.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, timeoutMs = 60_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(300)) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const powershell = (script) => execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf-8' }).trim();

async function fetchLatestSetup() {
  const headers = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  const release = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/releases/latest`, { headers });
  assert.ok(release.ok, `No latest release: HTTP ${release.status}`);
  const { tag_name: tag, assets } = await release.json();
  const setup = assets.find(({ name }) => /Setup.*\.exe$/.test(name));
  assert.ok(setup, `${tag} has no installer`);
  const file = path.join(os.tmpdir(), setup.name);
  const download = await fetch(setup.browser_download_url);
  assert.ok(download.ok, `Download failed: HTTP ${download.status}`);
  await fs.writeFile(file, Buffer.from(await download.arrayBuffer()));
  console.log(`Latest release: ${tag}`);
  return file;
}

function install(setup) {
  const { status, error } = spawnSync(path.resolve(setup), ['/S', '/currentuser'], { timeout: 240_000 });
  assert.equal(status, 0, `${path.basename(setup)} ended with ${error ?? status}`);
}

/** What Windows lists under “installed apps”, and the shortcuts. */
function installed() {
  const entries = JSON.parse(
    powershell(
      `ConvertTo-Json @(Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | Where-Object DisplayName | Select-Object DisplayName, DisplayVersion, DisplayIcon)`
    ) || '[]'
  ).filter(({ DisplayName }) => NAMES.test(DisplayName));
  assert.equal(entries.length, 1, `Expected one installed version: ${JSON.stringify(entries)}`);
  const exe = entries[0].DisplayIcon.replace(/,\d+$/, '').replace(/^"|"$/g, '');
  assert.ok(existsSync(exe), `Missing program: ${exe}`);
  const shortcuts = powershell(
    `Get-ChildItem -Recurse -Filter *.lnk ([Environment]::GetFolderPath('Desktop')), ([Environment]::GetFolderPath('Programs')) | ForEach-Object { $_.Name + '|' + (New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName).TargetPath }`
  )
    .split(/\r?\n/)
    .filter((line) => NAMES.test(line));
  return { name: entries[0].DisplayName, version: entries[0].DisplayVersion, exe, shortcuts };
}

/** Starts the program and hands over a function that runs a piece of script in its window. */
async function open(exe) {
  const child = spawn(exe, [`--remote-debugging-port=${DEBUG_PORT}`, `--log-net-log=${NET_LOG}`], { stdio: 'ignore' });
  const target = await until('the window', async () => {
    const targets = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json(), () => []);
    return targets.find(({ type, url }) => type === 'page' && url.startsWith('http') && !url.includes('mode='));
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }));
  let last = 0;
  const run = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      socket.addEventListener('message', function answer({ data }) {
        const message = JSON.parse(data);
        if (message.id !== id) return;
        socket.removeEventListener('message', answer);
        const failure = message.error ?? message.result.exceptionDetails;
        if (failure) reject(new Error(`${expression}: ${JSON.stringify(failure)}`));
        else resolve(message.result.result.value);
      });
      // The object the window talks to the desktop through is named after the app
      const app = `window[Object.keys(window).find((key) => /^(morpho|mutabo)Desktop$/.test(key))]`;
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(async (app) => (${expression}))(${app})`, awaitPromise: true, returnByValue: true } }));
    });
  await until('the page', () => run(`Boolean(app && document.querySelector('nav'))`));
  const close = async () => {
    const gone = child.exitCode !== null || new Promise((resolve) => child.once('exit', () => resolve(true)));
    run('app.close()').catch(() => {});
    assert.ok(await Promise.race([gone, sleep(20_000)]), 'The program did not close');
    await sleep(1500); // its helpers let go of the settings folder
  };
  return { run, close };
}

const loginEntries = () =>
  powershell(`(Get-Item HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run).GetValueNames() | ForEach-Object { (Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run).$_ }`)
    .split(/\r?\n/)
    .filter((line) => /(Morpho|Mutabo)\.exe/.test(line));

for (const name of ['Morpho', 'Mutabo']) await fs.rm(path.join(process.env.APPDATA, name), { recursive: true, force: true });
install(await fetchLatestSetup());
const before = installed();
console.log('Before:', before);
let app = await open(before.exe);
await app.run(`app.updateQuickSettings({ shortcut: '${SHORTCUT}' })`);
await app.run(`app.updateBackgroundSettings({ openAtLogin: true, keepWatching: false })`);
await app.close();
console.log('Opens at login:', loginEntries());

install(newSetup);
const after = installed();
console.log('After:', after);
assert.notEqual(after.version, before.version);
assert.ok(after.shortcuts.length >= 2, 'No shortcuts');
for (const shortcut of after.shortcuts) assert.ok(shortcut.toLowerCase().endsWith(after.exe.toLowerCase()), `Leads nowhere: ${shortcut}`);

app = await open(after.exe);
assert.equal((await app.run('app.getQuickSettings()')).shortcut, SHORTCUT);
const background = await app.run('app.getBackgroundSettings()');
assert.equal(background.keepWatching, false);
assert.equal(background.openAtLogin, true);
const login = loginEntries();
assert.equal(login.length, 1, `Expected one entry: ${login}`);
assert.ok(login[0].toLowerCase().includes(after.exe.toLowerCase()), `Opens something else at login: ${login}`);
await app.run(`localStorage.setItem('upgrade-test', 'kept')`);
await sleep(4000);
await app.close();
const asked = (await fs.readFile(NET_LOG, 'utf-8')).match(/\bhttps?:\/\/[^"\\ ]+/g) ?? [];
assert.ok(asked.length > 0, 'Nothing was recorded');
const outside = [...new Set(asked)].filter((url) => !/^http:\/\/(127\.0\.0\.1|localhost)\b/.test(url));
assert.deepEqual(outside, [], 'The program went online by itself');

app = await open(after.exe);
assert.equal(await app.run(`localStorage.getItem('upgrade-test')`), 'kept', 'The window forgets everything when the program is closed');
await app.run(`localStorage.removeItem('upgrade-test')`);

// Only for the trial build: printing and watching in the packaged program
const printed = await app.run(`(async () => {
  const form = new FormData();
  form.append('files', new File(['# Title\\n\\nhello 你好'], 'note.md'));
  const { files } = await (await fetch('/api/upload', { method: 'POST', body: form })).json();
  const response = await fetch('/api/convert', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId: files[0].id, targetFormat: 'pdf', outputMode: 'download' }) });
  return JSON.stringify(await response.json());
})()`);
assert.equal(JSON.parse(printed).result?.engineUsed, 'Chromium PDF', printed);
const watched = await fs.mkdtemp(path.join(os.tmpdir(), 'watched-'));
const put = (name, text) => fs.writeFile(path.join(watched, `${name}.csv`), `v\n${text}\n`);
for (let i = 0; i < 300; i++) await put(`old${i}`, i);
const rule = JSON.stringify({ name: 'trial', watchDir: watched, includeSubdirs: true, targetFormat: 'json' });
console.log('Rule:', await app.run(`(async () => { const r = await fetch('/api/watch/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(rule)} }); return r.status + ' ' + (await r.text()).slice(0, 300); })()`));
await sleep(3000);
for (let i = 0; i < 25; i++) await put(`new${i}`, `first${i}`);
const results = async () => (await fs.readdir(path.join(watched, 'Mutabo Output')).catch(() => [])).sort();
await until('the new files', async () => (await results()).length >= 25);
await put('new3', 'changed-text');
await until('the changed file', async () => (await fs.readFile(path.join(watched, 'Mutabo Output', 'new3.json'), 'utf8')).includes('changed-text'));
// Renamed after it was converted: that is no new file, and its result gets the new name
await fs.rename(path.join(watched, 'new5.csv'), path.join(watched, 'another-name.csv'));
await sleep(8000);
assert.deepEqual(await results(), Array.from({ length: 25 }, (_, i) => (i === 5 ? 'another-name.json' : `new${i}.json`)).sort(), 'Something was left out or converted twice');
// TRIAL END
console.log('TRIAL: the packaged program prints with its own browser, and watches a folder without leaving out or repeating a file');
await app.run('app.updateBackgroundSettings({ openAtLogin: false })');
await app.close();
// Back to the released version: the rule is still there, and nothing is converted a second time
install(await fetchLatestSetup());
const back = installed();
assert.equal(back.version, before.version);
await put('while-closed', 'x');
app = await open(back.exe);
const rules = await app.run(`fetch('/api/watch/rules').then((r) => r.text())`);
assert.ok(JSON.parse(rules).rules.some(({ name }) => name === 'trial'), rules);
await put('after-going-back', 'y');
await until('the file added afterwards', async () => (await results()).includes('after-going-back.json'));
await sleep(8000);
const last = await results();
console.log('Results after going back:', last.length, last.filter((name) => !/^new\d+\.json$/.test(name)));
assert.ok(last.every((name) => /^(new\d+|another-name|while-closed|after-going-back)\.json$/.test(name)), 'Something was converted a second time');
await app.close();
console.log('TRIAL: the released version goes on with the same rule');
console.log(`${before.name} ${before.version} -> ${after.name} ${after.version}: PASSED`);
