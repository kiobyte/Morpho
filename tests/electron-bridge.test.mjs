import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { isOfficeProgram, WindowsExplorerBridge } = require('../dist-electron/explorerBridge.js');

describe('Electron Windows Explorer Bridge IPC', { skip: process.platform !== 'win32' }, () => {
  it('matches the active tab only, discards stale snapshots and propagates COM errors', async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-tabs-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const exe = path.join(folder, 'test.exe');
    const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
    const refs = ['WindowsBase', 'UIAutomationClient', 'UIAutomationTypes'].map(name => '/reference:' + path.join(framework, 'WPF', name + '.dll'));
    execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/platform:x64', '/out:' + exe, ...refs,
      path.resolve('electron/explorer-helper.cs'), path.resolve('electron/explorer-selection.cs'), path.resolve('tests/helpers/explorer-selection.cs')]);
    execFileSync(exe);
  });

  it('starts resident C# helper and responds to keys-state & inspect', async () => {
    const bridge = new WindowsExplorerBridge();
    try {
      await bridge.start();
      const keys = await bridge.getKeysState([0x12, 0x51]);
      assert.equal(keys.ok, true);
      assert.ok(Array.isArray(keys.down));
      assert.equal(keys.anyDown, keys.down.length > 0);
      assert.equal(keys.allDown, keys.down.length === 2);

      const sel = await bridge.inspectSelection();
      assert.equal(sel.ok, true);
      assert.ok(['explorer', 'desktop', 'none'].includes(sel.source));
      assert.ok(Array.isArray(sel.files) && sel.files.length <= sel.totalSelected);
      assert.equal(sel.hasFoldersOnly, sel.totalSelected > 0 && !sel.files.length);
      assert.equal(sel.rects.length % 4, 0);
      assert.ok(Number.isInteger(sel.cursor.x) && Number.isInteger(sel.cursor.y));
    } finally {
      bridge.dispose();
    }
  });
});

/** Node takes the place of the Windows helper. */
const helper = (code) => ({ program: process.execPath, args: ['-e', code] });
const ANSWERS = `
  const say = (message) => console.log(JSON.stringify(message));
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, cmd } = JSON.parse(line);
    if (cmd === 'exit') process.exit(0);
    say(cmd === 'inspect' ? { id, ok: true, source: 'desktop', files: ['a.png'], rects: [] } : { id, ok: true, down: [18] });
  });
`;

describe('A helper that does not start as it should', () => {
  it('says that this computer does not let it run, and goes on', async () => {
    const absent = new WindowsExplorerBridge({ program: '/no/such/program', args: [] });
    await assert.rejects(absent.start(), /cannot run/);
    const missing = await absent.inspectSelection();
    assert.deepEqual([missing.ok, missing.trouble], [false, 'blocked']);

    // Node throws at once for some refusals
    const forbidden = new WindowsExplorerBridge({ program: path.join(process.execPath, 'nothing'), args: [] });
    assert.equal((await forbidden.inspectSelection()).trouble, 'blocked');

    const refused = new WindowsExplorerBridge(helper('process.exit(1)'));
    assert.equal((await refused.inspectSelection()).trouble, 'blocked');
  });

  it('has no selection to tell of when the helper answers with an error', async () => {
    const bridge = new WindowsExplorerBridge(helper(`${ANSWERS.replaceAll('ok: true', 'ok: false, error: "no desktop"')} say({ ready: true });`));
    try {
      const { ok, rects, error } = await bridge.inspectSelection();
      assert.deepEqual([ok, rects], [false, []]);
      assert.match(error, /no desktop/);
      assert.deepEqual((await bridge.getKeysState([18])).down, []);
    } finally {
      bridge.dispose();
    }
  });

  it('rejects incomplete or malformed selections and preserves keyboard failures', async () => {
    const invalid = new WindowsExplorerBridge(helper(`${ANSWERS.replace("files: ['a.png']", "files: [null]")} say({ ready: true });`));
    try {
      assert.match((await invalid.inspectSelection()).error, /Invalid Explorer selection/);
      const keys = await invalid.getKeysState([81]);
      assert.equal(keys.ok, false);
      assert.match(keys.error, /Invalid keyboard state/);
    } finally {
      invalid.dispose();
    }
    const broken = new WindowsExplorerBridge(helper(`console.log('malformed'); setInterval(() => {}, 5000);`));
    try {
      assert.match((await broken.inspectSelection()).error, /malformed JSON/);
    } finally {
      broken.dispose();
    }
  });

  it('knows the Office programs, whose own shortcuts have to go on working', () => {
    for (const name of ['WINWORD', 'excel.exe', 'olk']) assert.equal(isOfficeProgram(name), true, name);
    for (const name of [undefined, '', 'explorer', 'chrome']) assert.equal(isOfficeProgram(name), false, String(name));
  });

  it('asks for patience while the helper is still starting, and works once it is ready', async () => {
    const bridge = new WindowsExplorerBridge(helper(`${ANSWERS} setTimeout(() => say({ ready: true }), 1500);`));
    try {
      const early = await bridge.getKeysState([18]);
      assert.equal(early.ok, false);
      await bridge.start();
      const later = await bridge.inspectSelection();
      assert.deepEqual([later.ok, later.source, later.files], [true, 'desktop', ['a.png']]);
      assert.deepEqual((await bridge.getKeysState([18])).down, [18]);
    } finally {
      bridge.dispose();
    }
  });

  it('starts another one when the helper has ended', async () => {
    const bridge = new WindowsExplorerBridge(helper(`${ANSWERS} say({ ready: true }); setTimeout(() => process.exit(1), 400);`));
    try {
      assert.equal((await bridge.inspectSelection()).ok, true);
      await new Promise((done) => setTimeout(done, 700));
      assert.equal((await bridge.inspectSelection()).ok, true);
    } finally {
      bridge.dispose();
    }
  });
});
