/**
 * Installs the latest release on this Windows computer, changes some settings in it, installs the new version over it, and
 * checks that it took the place of the old one with everything in it. Runs in an isolated Windows account and preserves earlier profiles.
 *
 *   node scripts/test-upgrade.mjs release/Mutabo-Setup-….exe
 */
import { requireDisposableWindows, withCleanProfiles } from './windows-test-account.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { powershell, reachMain, sleep, until } from './drive-window.mjs';

const [newSetup, from] = process.argv.slice(2);
assert.ok(newSetup && existsSync(newSetup), 'Usage: node scripts/test-upgrade.mjs <new setup.exe>');
assert.equal(process.platform, 'win32', 'The installer only runs on Windows');
requireDisposableWindows();

const NAMES = /^(Morpho|Mutabo)\b/;
const DEBUG_PORT = 9339;
const SHORTCUT = 'Alt+Shift+F9';
const NET_LOG = path.join(os.tmpdir(), 'upgrade-test-net.json');

async function fetchPreviousSetup() {
  if (from === '--from-morpho') {
    // Later releases already have the new executable name. Keep one real rename in CI.
    const name = 'Morpho-Setup-2.2.0-win-x64.exe';
    const download = await fetch(`https://github.com/kiobyte/Morpho/releases/download/v2.2.0/${name}`);
    assert.ok(download.ok, `Download failed: HTTP ${download.status}`);
    const data = Buffer.from(await download.arrayBuffer());
    assert.equal(createHash('sha256').update(data).digest('hex'), '94689c09c60ebf946ad2af9c80eb7f5c2cf8ae6ed560e6d06f185ae974414120');
    const file = path.join(os.tmpdir(), name);
    await fs.writeFile(file, data);
    return file;
  }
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
  const run = await reachMain(DEBUG_PORT);
  const close = async () => {
    const gone = child.exitCode !== null || new Promise((resolve) => child.once('exit', () => resolve(true)));
    run('app.close()').catch(() => {});
    assert.ok(await Promise.race([gone, sleep(20_000)]), 'The program did not close');
    await sleep(1500); // its helpers let go of the settings folder
  };
  return { run, close };
}

const loginEntries = () =>
  powershell(`
    $key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
    if (Test-Path -LiteralPath $key) {
      (Get-Item -LiteralPath $key).GetValueNames() | ForEach-Object { (Get-ItemProperty -LiteralPath $key).$_ }
    }
  `)
    .split(/\r?\n/)
    .filter((line) => /(Morpho|Mutabo)\.exe/.test(line));

/** What "Convert with Mutabo" in the menu of files starts; empty if it is not there. */
const menuCommand = () => powershell(`
  $key = 'HKCU:\\Software\\Classes\\*\\shell\\Mutabo\\command'
  if (Test-Path -LiteralPath $key) { (Get-ItemProperty -LiteralPath $key).'(default)' }
`);

assert.equal(loginEntries().length, 0, 'Refusing to overwrite an existing login item');
assert.equal(menuCommand(), '', 'Refusing to overwrite an existing menu');
await withCleanProfiles(process.env.APPDATA, async () => {
  install(await fetchPreviousSetup());
  const before = installed();
  console.log('Before:', before);
  let app = await open(before.exe);
  await app.run(`app.updateQuickSettings({ shortcut: '${SHORTCUT}' })`);
  await app.run(`app.updateBackgroundSettings({ openAtLogin: true, keepWatching: false })`);
  await app.close();
  const oldLogin = loginEntries();
  assert.equal(oldLogin.length, 1);
  assert.ok(oldLogin[0].toLowerCase().includes(before.exe.toLowerCase()), oldLogin[0]);
  if (from === '--from-morpho') assert.match(before.exe, /[\\/]Morpho\.exe$/i);
  console.log('Opens at login:', oldLogin);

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
  await until('the entry in the menu of files', () => menuCommand() === `"${after.exe}" "%1"`);
  await app.run('app.updateBackgroundSettings({ explorerMenu: false })');
  assert.equal(menuCommand(), '');
  await app.run('app.updateBackgroundSettings({ explorerMenu: true })');
  assert.notEqual(menuCommand(), '');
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
  await app.run('app.updateBackgroundSettings({ openAtLogin: false })');
  await app.close();
  spawnSync(path.join(path.dirname(after.exe), 'Uninstall Mutabo.exe'), ['/S', '/currentuser']);
  await until('everything to be uninstalled', () => !existsSync(after.exe) && menuCommand() === '');
  console.log(`${before.name} ${before.version} -> ${after.name} ${after.version}: PASSED`);
});
