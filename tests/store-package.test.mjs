// What the version for the Microsoft Store needs. Installing and starting it is up to scripts/test-store-package.mjs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createPackage } from '@electron/asar';
import JSZip from 'jszip';
import { load } from 'js-yaml';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { startMutaboServer } from '../dist-server/server/createApp.js';

const require = createRequire(import.meta.url);
const { parseStartupState, startupTask } = require('../dist-electron/startupTask.js');
const { build } = JSON.parse(await fs.readFile('package.json', 'utf-8'));

it('distinguishes WACK string matches from new executable names and native launch imports', async (t) => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-wack-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const appx = path.join(work, 'test.appx');
  const messages = path.join(work, 'messages.txt');
  const dir = path.join(work, 'source');
  await fs.mkdir(dir);
  const api = (file) => `File app\\${file} contains a reference to a "Launch Process" related API kernel32.dll!CreateProcessW`;
  const word = (name) => `File app.asar contains a blocked executable reference to "${name}".`;
  const check = async (code, findings, extraFile) => {
    await fs.writeFile(path.join(dir, 'app.js'), code);
    const asar = path.join(work, 'app.asar');
    await createPackage(dir, asar);
    const zip = new JSZip().file('app/resources/app.asar', await fs.readFile(asar));
    if (extraFile) zip.file(extraFile, 'cmd');
    await fs.writeFile(appx, await zip.generateAsync({ type: 'nodebuffer' }));
    await fs.writeFile(messages, findings.join('\r\n'));
    return spawnSync(process.execPath, ['scripts/trace-store.mjs', appx, messages], { encoding: 'utf8', timeout: 30_000 });
  };
  const reviewed = [api('Mutabo.exe'), word('cmd.exe'), word('cmd')];
  const normal = await check('const cmd = data.cmd; // colours in cmd.exe', reviewed);
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, /app\.js.+colours in cmd\.exe/);
  for (const extra of [word('pwsh'), word('PowerShell').replace('app.asar', 'another.dll'), word('cmd').replace('app.asar', 'other/app.asar')]) {
    const added = await check('const cmd = data.cmd', [...reviewed, extra]);
    assert.equal(added.status, 1, extra);
  }
  const duplicate = await check('const cmd = 1', [word('cmd')], 'another/app.asar');
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /Unexpected WACK source/);
  const bundle = new JSZip();
  const pdfium = 'app/resources/app.asar.unpacked/node_modules/%40embedpdf/pdfium/dist/index.cjs';
  const second = 'app/resources/app.asar.unpacked/node_modules/another/index.cjs';
  bundle.file(second, 'module.exports = 1').file(pdfium, 'let cmd = 0');
  await fs.writeFile(messages, word('cmd').replace('app.asar', 'index.cjs'));
  const trace = async () => {
    await fs.writeFile(appx, await bundle.generateAsync({ type: 'nodebuffer' }));
    return spawnSync(process.execPath, ['scripts/trace-store.mjs', appx, messages], { encoding: 'utf8', timeout: 30_000 });
  };
  const distinct = await trace();
  assert.equal(distinct.status, 0, distinct.stderr);
  assert.ok(distinct.stdout.includes(pdfium));
  for (const encoding of ['utf8', 'utf16le']) {
    bundle.file(second, Buffer.from('let cmd = 1', encoding));
    const collision = await trace();
    assert.equal(collision.status, 1);
    assert.ok(collision.stderr.includes(second), collision.stderr);
  }
  bundle.remove(pdfium).file(second, 'module.exports = 1');
  assert.match((await trace()).stderr, /Missing file for WACK result/);
  const shell = await check('const { spawn } = require("child_process"); spawn("PowerShell", args)', [word('PowerShell')]);
  assert.equal(shell.status, 1);
  assert.match(shell.stderr, /command shell/);
  const changed = await check('spawn("cmd.exe", args)', [...reviewed, api('new.dll'), word('powershell.exe')]);
  assert.equal(changed.status, 1);
  for (const error of ['app.js refers to cmd.exe', 'new.dll', 'powershell.exe']) assert.ok(changed.stderr.includes(error), changed.stderr);
});

it('retains WACK diagnostics, checks the tracer exit code and always uploads the raw report', async () => {
  const workflow = await fs.readFile('.github/workflows/store-windows.yml', 'utf8');
  assert.match(workflow, /if \(\$result -eq 'FAIL'\) \{ \$failures \+= \$test\.NAME \}/);
  assert.match(workflow, /::warning::WACK reported/);
  assert.match(workflow, /node scripts\/trace-store\.mjs \$package \$messages\s+if \(\$LASTEXITCODE\) \{ throw/);
  assert.match(workflow, /if: always\(\)[\s\S]*certification-report\.xml/);
});

it('allows only reviewed, optional Blocked executables failures when WACK passes', async (t) => {
  if (process.platform !== 'win32' && spawnSync('pwsh', ['-Version']).error?.code === 'ENOENT') return t.skip('requires PowerShell 7');
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-certification-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const { steps } = load(await fs.readFile('.github/workflows/store-windows.yml', 'utf8')).jobs['store-package'];
  const step = steps.find(s => s.name === 'Windows App Certification Kit');
  const start = step.run.indexOf('[xml]$xml = Get-Content $report');
  assert.ok(start >= 0);
  // Supply the kit's XML and exit code. Run the actual verdict logic and trace-store.mjs.
  const script = path.join(work, 'check.ps1');
  await fs.writeFile(script, `param([int]$exitCode)
$ErrorActionPreference = 'Stop'
$report = Join-Path $PSScriptRoot 'report.xml'
$package = Join-Path $PSScriptRoot 'test.appx'
${step.run.slice(start)}`);
  const zip = new JSZip().file('app/Mutabo.exe', 'cmd.exe');
  await fs.writeFile(path.join(work, 'test.appx'), await zip.generateAsync({ type: 'nodebuffer' }));
  const known = '<MESSAGE TEXT="File Mutabo.exe contains a blocked executable reference to &quot;cmd.exe&quot;."/>';
  const check = async ({ overall = 'PASS', optional = 'TRUE', result = 'FAIL', messages = known, extra = '', exit = 0 } = {}) => {
    const test = `<TEST NAME="Blocked executables" OPTIONAL="${optional}"><MESSAGES>${messages}</MESSAGES><RESULT><![CDATA[${result}]]></RESULT></TEST>`;
    const xml = `<REPORT OVERALL_RESULT="${overall}">${test}${extra}</REPORT>`;
    const report = path.join(work, 'report.xml');
    await fs.writeFile(report, xml);
    const run = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', script, String(exit)], {
      encoding: 'utf8', timeout: 30_000, env: { ...process.env, RUNNER_TEMP: work },
    });
    assert.ifError(run.error);
    assert.equal(await fs.readFile(report, 'utf8'), xml);
    return run;
  };
  const reviewed = await check();
  assert.equal(reviewed.status, 0, reviewed.stderr);
  assert.match(reviewed.stdout, /FAIL  Blocked executables/);
  assert.match(reviewed.stdout, /::warning::WACK reported 1/);
  assert.match(reviewed.stdout, /app\/Mutabo\.exe.+cmd\.exe/);
  assert.equal((await check({ result: 'PASS', messages: '' })).status, 0);
  for (const options of [
    { messages: known + known.replace('cmd.exe', 'powershell.exe') },
    { optional: 'FALSE' }, { messages: '' }, { messages: '<MESSAGE TEXT=" "/>' },
    { overall: 'FAIL' }, { exit: 1 }, { extra: '<TEST NAME="Other"><RESULT>FAIL</RESULT></TEST>' },
  ]) assert.equal((await check(options)).status, 1, JSON.stringify(options));
});

it('keeps production JavaScript chunks within the 500 kB Vite warning threshold', async () => {
  const dir = path.join('dist', 'assets');
  const chunks = (await fs.readdir(dir, { recursive: true })).filter((file) => file.endsWith('.js'));
  assert.ok(chunks.length > 0);
  for (const file of chunks) {
    const { size } = await fs.stat(path.join(dir, file));
    assert.ok(size <= 500_000, `${file} is ${size} bytes after minification`);
  }
});

it('keeps the upgrade identity and packages native helpers outside ASAR', () => {
  assert.equal(build.appId, 'com.morpho.desktop', 'the installer must find releases from before the rename');
  assert.equal(build.asar, true);
  for (const helper of ['dist-electron/explorer-helper.exe', 'dist-server/server/engines/win-ocr.exe']) {
    assert.ok(build.asarUnpack.includes(helper), helper);
    if (process.platform === 'win32') assert.ok(existsSync(helper), helper);
  }
});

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

  it('reports an unreachable startup task instead of returning the disabled state', async () => {
    const missing = path.resolve('tests/fixtures/absent-startup-task.exe');
    for (const mode of ['read', 'on', 'off']) await assert.rejects(startupTask(missing, mode), { code: 'ENOENT' });
  });

  it('asks for the startup task that the package declares, which is off at first', async () => {
    const manifest = await fs.readFile(path.join('build', build.appx.customManifestPath), 'utf-8');
    const source = await fs.readFile('electron/startup-task.cs', 'utf-8');
    const [, declared] = /<uap5:StartupTask TaskId="(\w+)" Enabled="false"/.exec(manifest);
    assert.ok(source.includes(`GetAsync("${declared}")`));
    assert.match(manifest, /uap10:Parameters="--hidden"/);
    assert.ok(build.asarUnpack.includes('dist-electron/startup-task.exe'), 'Windows cannot start a program inside app.asar');
  });

  it('has the library for the menu of files where the package looks for it', async () => {
    const manifest = await fs.readFile(path.join('build', build.appx.customManifestPath), 'utf-8');
    const source = await fs.readFile('electron/explorer-menu.cpp', 'utf-8');
    const [, id, library] = /<com:Class Id="([\da-f-]+)" Path="([^"]+)"/.exec(manifest);
    assert.ok(manifest.includes(`<desktop5:Verb Id="MutaboConvert" Clsid="${id}" />`));
    const numbers = /CLSID MENU = (.+);/.exec(source)[1].match(/0x[\da-f]+/g).map((n) => n.slice(2));
    assert.equal(numbers.join(''), id.replaceAll('-', ''));
    const unpacked = build.asarUnpack.find((file) => file.endsWith('explorer-menu.dll'));
    assert.equal(library, `app\\resources\\app.asar.unpacked\\${unpacked.replaceAll('/', '\\')}`);
  });

  it('leaves nothing out of the package that the engine loads', () => {
    const libraries = ['docx', 'docx/html', 'xlsx', 'xlsx/dist/cpexcel.full.mjs', 'pdf-lib', '@pdf-lib/fontkit', 'mammoth', 'svgo'];
    const script = `
      import { registerHooks } from 'node:module';
      const loaded = [];
      registerHooks({ load: (url, context, next) => (loaded.push(decodeURIComponent(url)), next(url, context)) });
      for (const name of ${JSON.stringify(libraries)}) await import(name);
      console.log(JSON.stringify(loaded));`;
    const loaded = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf-8' }));
    const inPackage = loaded.filter((url) => url.includes('/node_modules/')).map((url) => url.slice(url.lastIndexOf('/node_modules/') + 1));
    assert.ok(inPackage.length > 20);
    const leftOut = build.files.filter((pattern) => pattern.startsWith('!node_modules/')).map((pattern) => pattern.slice(1));
    for (const file of inPackage) {
      const pattern = leftOut.find((glob) => path.posix.matchesGlob(file, glob));
      assert.equal(pattern, undefined, `${file} is needed`);
    }
    // The other way round, so that a pattern that matches nothing is noticed
    assert.ok(leftOut.some((glob) => path.posix.matchesGlob('node_modules/docx/dist/index.umd.cjs', glob)));
    assert.ok(leftOut.some((glob) => path.posix.matchesGlob('node_modules/xlsx/dist/xlsx.full.min.js', glob)));
    assert.ok(leftOut.some((glob) => path.posix.matchesGlob('node_modules/pdf-lib/es/index.js', glob)));
  });

  it('keeps the languages that decide whether Chinese is shown', () => {
    // Without zh-TW, Electron takes Windows in Traditional Chinese for English
    for (const language of ['zh-CN', 'zh-TW', 'en-US']) assert.ok(build.electronLanguages.includes(language), language);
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

it('uses the same release and CI preflight and rejects missing helpers and old scripts', async t => {
  const { required, verifyResources } = await import('../scripts/check-windows-package.mjs');
  const workflow = await fs.readFile('.github/workflows/release-windows.yml', 'utf8');
  const names = [...workflow.match(/\$requiredUnpacked = @\(([\s\S]+?)\)/)[1].matchAll(/'([^']+)'/g)].map(([, name]) => name);
  assert.match(workflow, /node scripts\/check-windows-package.mjs @requiredUnpacked/);
  assert.match(await fs.readFile('.github/workflows/ci-windows.yml', 'utf8'), /node scripts\/check-windows-package.mjs/);
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-release-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  for (const file of required) {
    await fs.mkdir(path.dirname(path.join(work, file)), { recursive: true });
    await fs.writeFile(path.join(work, file), 'sample');
  }
  verifyResources(work, names);
  for (const file of ['dist-electron/explorer-helper.exe', 'dist-electron/installed-menu.exe', 'dist-server/server/engines/win-ocr.exe']) {
    await fs.unlink(path.join(work, file));
    assert.throws(() => verifyResources(work, names), /Missing unpacked resource/);
    await fs.writeFile(path.join(work, file), 'sample');
  }
  await fs.writeFile(path.join(work, 'dist-electron/explorer-helper.ps1'), 'legacy');
  assert.throws(() => verifyResources(work, names));
});

it('checks the generated Store capabilities and refuses extra privileges, login and other handlers', async () => {
  const { checkStorePermissions } = await import('../scripts/check-store-permissions.mjs');
  const template = await fs.readFile('build/appxmanifest.xml', 'utf8');
  const manifest = template.replace('${capabilities}', '<Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>')
    .replaceAll('${executable}', 'app\\Mutabo.exe').replaceAll('${applicationId}', 'Mutabo');
  checkStorePermissions(manifest);
  for (const changed of [
    manifest.replace('</Capabilities>', '<DeviceCapability Name="webcam" /></Capabilities>'),
    manifest.replace('</Capabilities>', '<rescap:Capability Name="allowElevation" /></Capabilities>'),
    manifest.replace('Enabled="false"', 'Enabled="true"'),
    manifest.replace('</Extensions>', '<uap:Extension Category="windows.protocol" /></Extensions>'),
    manifest.replace('explorer-menu.dll', 'another.dll'),
    manifest.replace('Id="MutaboConvert"', 'Id="OtherCommand"'),
  ]) assert.throws(() => checkStorePermissions(changed));
  const workflow = await fs.readFile('.github/workflows/store-windows.yml', 'utf8');
  assert.match(workflow, /mutabo-certification-evidence[\s\S]*installed-AppxManifest\.xml[\s\S]*certification-report\.xml/);
});
