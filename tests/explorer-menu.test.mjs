// "Convert with Mutabo" in the menu of files: how Mutabo gets the files, and the entry of the installed version.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { filesToOpen } = require('../dist-electron/explorerMenu.js');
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
    const list = path.join(work, 'mutabo-files-12-3456.txt');
    const paths = Array.from({ length: 2000 }, (_, i) => path.join(work, `照片 ${i}, 副本.png`));
    await fs.writeFile(list, `${paths.join('\n')}\n`, 'utf16le');
    assert.deepEqual(filesToOpen([`--files=${list}`]), paths);
    assert.ok(!existsSync(list));
    assert.deepEqual(filesToOpen([`--files=${list}`]), []);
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
  after(() => removeFromMenu());

  it('is there for files, starts the program with them, and goes away again', async () => {
    // Node takes the place of Mutabo, and the file is a script that says what it was started with
    const script = path.join(work, 'a file.js');
    const said = path.join(work, 'said.txt');
    await fs.writeFile(script, `require('fs').writeFileSync(${JSON.stringify(said)}, process.argv[1])`);
    const program = path.join(work, 'tool.exe');
    await fs.writeFile(program, 'MZ');

    assert.equal(await isInMenu(), false);
    assert.ok(await addToMenu(process.execPath, TITLE));
    assert.ok(await isInMenu());
    assert.ok(!verbs(program).includes(TITLE), 'nobody converts programs');
    assert.ok(verbs(script, TITLE).includes(TITLE));
    for (let i = 0; i < 50 && !existsSync(said); i++) await new Promise((r) => setTimeout(r, 200));
    assert.equal(await fs.realpath(await fs.readFile(said, 'utf-8')), await fs.realpath(script)); // the folder of the tests has a short name as well

    assert.ok(await removeFromMenu());
    assert.equal(await isInMenu(), false);
    assert.ok(!verbs(script).includes(TITLE));
  });
});
