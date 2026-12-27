// "Convert with Mutabo" in the menu of files: how Mutabo gets the files, and the entry of the installed version.
import { requireDisposableWindows, withCleanProfiles } from '../scripts/windows-test-account.mjs';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { filesToOpen, clearExpiredSelections } = require('../dist-electron/explorerMenu.js');
const { addToMenu, isInMenu, removeFromMenu } = require('../dist-electron/installedMenu.js');

let work;
before(async () => (work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-menu-'))));
after(() => fs.rm(work, { recursive: true, force: true }));

describe('The files Mutabo is started with', () => {
  it('are those that exist, not switches or anything else', async () => {
    const file = path.join(work, '照片 1.png');
    await fs.writeFile(file, 'x');
    assert.deepEqual(filesToOpen(['--hidden', '--remote-debugging-port=1', file, path.join(work, 'gone.png'), 'relative.png', '.']), [file]);
    assert.deepEqual(filesToOpen([]), []);
  });

  it('come in a list when there are many, which is deleted', async () => {
    const dir = path.join(work, 'ExplorerInbox');
    await fs.mkdir(dir);
    const token = randomUUID();
    const list = path.join(dir, token + '.lst');
    const paths = Array.from({ length: 2000 }, (_, i) => path.join(work, `照片 ${i}, 副本.png`));
    for (let i = 0; i < paths.length; i += 50) await Promise.all(paths.slice(i, i+50).map(file => fs.writeFile(file, 'x')));
    await fs.writeFile(list, `Mutabo/1 ${token}\n${paths.join('\n')}\n`, 'utf16le');
    assert.deepEqual(filesToOpen([`--selection=${token}`], work), paths);
    assert.ok(!existsSync(list));
    assert.throws(() => filesToOpen([`--selection=${token}`], work), /ENOENT/);
  });

  it('rejects paths, wrong IDs, stale selections, aliases and malformed records', async () => {
    const dir = path.join(work, 'ExplorerInbox');
    await fs.mkdir(dir, { recursive: true });
    const token = randomUUID();
    const list = path.join(dir, token + '.lst');
    const take = () => filesToOpen(['--selection=' + token], work);
    const note = path.join(work, 'keep.txt');
    await fs.writeFile(note, 'keep');
    assert.throws(() => filesToOpen(['--selection=' + list], work));
    for (const text of ['a note\n', `Mutabo/1 ${randomUUID()}\n${note}\n`, `Mutabo/1 ${token}\nrelative\n`]) {
      await fs.writeFile(list, text, 'utf16le');
      assert.throws(take);
      assert.ok(existsSync(list));
    }
    await fs.unlink(list);
    await fs.link(note, list);
    assert.throws(take);
    assert.ok(existsSync(list));
    await fs.unlink(list);
    await fs.writeFile(list, `Mutabo/1 ${token}\n${note}\n`, 'utf16le');
    await fs.utimes(list, 100, 100);
    clearExpiredSelections(work);
    assert.ok(!existsSync(list));
    assert.equal(await fs.readFile(note, 'utf8'), 'keep');
  });

  it('continues cleaning owned expired lists if another record is damaged, and reports it', async () => {
    const root = await fs.mkdtemp(path.join(work, 'profile-'));
    const dir = path.join(root, 'ExplorerInbox');
    await fs.mkdir(dir);
    const token = randomUUID();
    const bad = path.join(dir, '00000000-0000-0000-0000-000000000000.lst');
    const list = path.join(dir, token + '.lst');
    await fs.writeFile(bad, 'unrelated');
    await fs.writeFile(list, `Mutabo/1 ${token}\n${path.join(root, 'gone.png')}\n`, 'utf16le');
    await fs.utimes(list, 100, 100);
    assert.throws(() => clearExpiredSelections(root), AggregateError);
    assert.equal(await fs.readFile(bad, 'utf8'), 'unrelated');
    assert.ok(!existsSync(list));
    await fs.writeFile(list, `Mutabo/1 ${token}\n${path.join(root, 'gone.png')}\n`, 'utf16le');
    assert.throws(() => filesToOpen(['--selection=' + token], root), /ENOENT/);
    assert.ok(!existsSync(list), 'do not leave paths behind when a file has gone away');
  });

  it('never consumes an ordinary document even with the old temporary basename', async () => {
    const doc = path.join(work, 'mutabo-files-123-456.txt');
    await fs.writeFile(doc, 'a note\n', 'utf16le');
    assert.deepEqual(filesToOpen([`--files=${doc}`]), []);
    assert.equal(await fs.readFile(doc, 'utf16le'), 'a note\n');
  });

  it('are not taken from any other file', async () => {
    const other = path.join(work, 'notes.txt');
    await fs.writeFile(other, 'C:\\a.png\n', 'utf16le');
    assert.deepEqual(filesToOpen([`--files=${other}`]), []);
    assert.ok(existsSync(other));
  });
});

describe('The entry of the installed version', { skip: process.platform !== 'win32' || !process.env.CI }, () => {
  /** What File Explorer offers for a file. `press` presses the entry with that name. */
  const verbs = (file, press = '') =>
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `[Console]::OutputEncoding = [Text.Encoding]::UTF8
         $item = (New-Object -ComObject Shell.Application).NameSpace('${path.dirname(file)}').ParseName('${path.basename(file)}')
         $item.Verbs() | ForEach-Object { $_.Name; if ('${press}' -and $_.Name -eq '${press}') { $_.DoIt(); Start-Sleep 2 } }`,
      ],
      { encoding: 'utf-8', env: { ...process.env, PSModulePath: undefined } }
    ).split(/\r?\n/);
  const TITLE = 'Convert with Mutabo test';
  let owned = false;
  after(async () => { if (owned) await removeFromMenu(); });

  it('is there for files, starts the program with them, and goes away again', async () => {
    // Node takes the place of Mutabo, and the file is a script that says what it was started with
    const script = path.join(work, 'a file.js');
    const said = path.join(work, 'said.txt');
    await fs.writeFile(script, `require('fs').writeFileSync(${JSON.stringify(said)}, process.argv[1])`);
    const program = path.join(work, 'tool.exe');
    await fs.writeFile(program, 'MZ');

    requireDisposableWindows();
    assert.equal(await isInMenu(), false);
    owned = true;
    assert.ok(await addToMenu(process.execPath, TITLE));
    assert.ok(await isInMenu());
    assert.ok(!verbs(program).includes(TITLE), 'nobody converts programs');
    assert.ok(verbs(script, TITLE).includes(TITLE));
    for (let i = 0; i < 50 && !existsSync(said); i++) await new Promise((r) => setTimeout(r, 200));
    assert.equal(await fs.realpath(await fs.readFile(said, 'utf-8')), await fs.realpath(script)); // the folder of the tests has a short name as well

    assert.ok(await removeFromMenu());
    owned = false;
    assert.equal(await isInMenu(), false);
    assert.ok(!verbs(script).includes(TITLE));
  });
});

const { setMenu, storeMenu } = require('../dist-electron/menuSettings.js');

it('reports registry refusal, wrong readback and marker errors and retries the same operation', async () => {
  let calls = 0;
  let actual = true;
  const menu = { read: async () => actual, write: async enabled => {
    if (++calls === 1) return false;
    if (calls > 2) actual = enabled;
    return true;
  } };
  await assert.rejects(setMenu(menu, false), /did not apply/);
  await assert.rejects(setMenu(menu, false), /did not apply/);
  await setMenu(menu, false);
  assert.equal(actual, false);
  assert.equal(calls, 3);
  const root = path.join(work, 'settings');
  const store = storeMenu(path.join(root, 'no-explorer-menu'));
  await assert.rejects(setMenu(store, false), { code: 'ENOENT' });
  assert.equal(await store.read(), true);
  await fs.mkdir(root);
  await setMenu(store, false);
  assert.equal(await store.read(), false);
  await setMenu(store, true);
  assert.equal(await store.read(), true);
});

it('rejects a generic CI account and restores original profiles on a failed upgrade', async () => {
  assert.throws(() => requireDisposableWindows({ CI: 'true' }), /disposable/);
  const root = path.join(work, 'account');
  const profile = path.join(root, 'Morpho');
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'keep'), 'original');
  await assert.rejects(withCleanProfiles(root, async () => {
    assert.ok(!existsSync(profile));
    await fs.mkdir(path.join(root, 'Mutabo'));
    throw new Error('failed upgrade');
  }), /failed upgrade/);
  assert.equal(await fs.readFile(path.join(profile, 'keep'), 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(root), ['Morpho']);
});
