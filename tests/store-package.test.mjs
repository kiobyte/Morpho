// What the version for the Microsoft Store needs. Installing and starting it is up to scripts/test-store-package.mjs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { startMutaboServer } from '../dist-server/server/createApp.js';

const require = createRequire(import.meta.url);
const { parseStartupState } = require('../dist-electron/startupTask.js');
const { build } = JSON.parse(await fs.readFile('package.json', 'utf-8'));

describe('Microsoft Store package', () => {
  it('understands every state of the startup task', () => {
    assert.deepEqual(parseStartupState('Enabled\r\n'), { on: true, locked: false });
    assert.deepEqual(parseStartupState('Disabled\r\n'), { on: false, locked: false });
    // Turned off in the settings of Windows, where an app cannot turn it on again
    assert.deepEqual(parseStartupState('DisabledByUser'), { on: false, locked: true });
    assert.deepEqual(parseStartupState('DisabledByPolicy'), { on: false, locked: true });
    assert.deepEqual(parseStartupState('EnabledByPolicy'), { on: true, locked: true });
    assert.equal(parseStartupState(''), null);
  });

  it('asks for the startup task that the package declares, which is off at first', async () => {
    const manifest = await fs.readFile(path.join('build', build.appx.customManifestPath), 'utf-8');
    const source = await fs.readFile('electron/startup-task.cs', 'utf-8');
    const [, declared] = /<uap5:StartupTask TaskId="(\w+)" Enabled="false"/.exec(manifest);
    assert.ok(source.includes(`GetAsync("${declared}")`));
    assert.match(manifest, /uap10:Parameters="--hidden"/);
    assert.ok(build.asarUnpack.includes('dist-electron/startup-task.exe'), 'Windows cannot start a program inside app.asar');
  });

  it('has a picture for every tile', () => {
    for (const tile of ['StoreLogo', 'Square44x44Logo', 'Square150x150Logo', 'Wide310x150Logo', 'SmallTile']) {
      assert.ok(existsSync(`build/appx/${tile}.scale-200.png`), tile);
    }
  });

  it('puts results into the documents folder that the desktop app names', async () => {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-documents-'));
    const documents = path.join(work, 'OneDrive', 'Documents', 'Mutabo Output');
    const app = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: work, managedBinDir: path.join(work, 'bin'), defaultOutputDir: documents });
    try {
      const post = (url, body) =>
        fetch(app.url + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
      const { file } = await post('/api/upload-text', { content: '{"a":1}', filename: 'a.json' });
      const { result } = await post('/api/convert', { uploadId: file.id, targetFormat: 'yaml', outputMode: 'default' });
      assert.equal(path.dirname(result.savedPath), documents);
      assert.ok(existsSync(result.savedPath));
    } finally {
      await app.close();
      await fs.rm(work, { recursive: true, force: true });
    }
  });
});
