/**
 * Installs the package for the Microsoft Store on this Windows computer, starts it the way the Start menu does, and checks what
 * works differently inside a package. Only for CI: it makes Windows trust a certificate of its own, since the Store is the one
 * that signs the real package.
 *
 *   node scripts/test-store-package.mjs release/Mutabo-Store-….appx
 */
import { checkStorePermissions } from './check-store-permissions.mjs';
import { requireDisposableWindows } from './windows-test-account.mjs';
import assert from 'node:assert/strict';
import { extractFile, listPackage } from '@electron/asar';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { powershell, reach, reachMain, until } from './drive-window.mjs';

const [appx] = process.argv.slice(2);
assert.ok(appx && existsSync(appx), 'Usage: node scripts/test-store-package.mjs <package.appx>');
assert.equal(process.platform, 'win32', 'The package only installs on Windows');
requireDisposableWindows();

const { build, version } = JSON.parse(await fs.readFile('package.json', 'utf-8'));
const { identityName, publisher, applicationId } = build.appx;
const DEBUG_PORT = 9340;

// A signed copy: the package itself goes to the Store without a signature
assert.equal(powershell(`Get-AppxPackage -Name '${identityName}' | Select-Object -ExpandProperty PackageFullName`), '', 'Refusing to overwrite an installed package');
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'store-package-'));
const signed = path.join(work, 'signed.appx');
try {
  await fs.copyFile(appx, signed);
  await exercisePackage();
} finally {
  try {
    powershell(`
      try {
        Get-AppxPackage -Name '${identityName}' | Remove-AppxPackage
      } finally {
        if (Test-Path '${work}\\thumbprint') {
          $id = (Get-Content -Raw '${work}\\thumbprint').Trim()
          if ($id -notmatch '^[0-9A-F]{40}$') { throw 'Unexpected certificate thumbprint' }
          $trusted = "Cert:\\LocalMachine\\TrustedPeople\\$id"
          $mine = "Cert:\\CurrentUser\\My\\$id"
          try { if (Test-Path $trusted) { Remove-Item -LiteralPath $trusted } }
          finally { if (Test-Path $mine) { Remove-Item -LiteralPath $mine -DeleteKey } }
          if ((Test-Path $trusted) -or (Test-Path $mine)) { throw 'Certificate cleanup failed' }
        }
      }
    `);
  } finally {
    await fs.rm(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function exercisePackage() {
powershell(`
  $cert = New-SelfSignedCertificate -Type Custom -Subject '${publisher}' -KeyUsage DigitalSignature -CertStoreLocation Cert:\\CurrentUser\\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  $cert.Thumbprint | Set-Content -Encoding ASCII -Path '${work}\\thumbprint'
  Export-Certificate -Cert $cert -FilePath '${work}\\test.cer' | Out-Null
  Import-Certificate -FilePath '${work}\\test.cer' -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople | Out-Null
  $signtool = Get-ChildItem "\${env:ProgramFiles(x86)}\\Windows Kits\\10\\bin\\*\\x64\\signtool.exe" | Sort-Object FullName | Select-Object -Last 1
  & $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint '${signed}' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Signing failed' }
  Add-AppxPackage -Path '${signed}'
`);
const installed = JSON.parse(powershell(`Get-AppxPackage -Name '${identityName}' | Select-Object PackageFamilyName, InstallLocation, @{ n = 'Version'; e = { [string]$_.Version } } | ConvertTo-Json`));
console.log('Installed:', installed);
assert.equal(installed.Version, `${version}.0`);
const manifest = await fs.readFile(path.join(installed.InstallLocation, 'AppxManifest.xml'));
await fs.writeFile(path.join(path.dirname(appx), 'installed-AppxManifest.xml'), manifest);
checkStorePermissions(manifest.toString('utf8'));
console.log('Verified the installed manifest: runFullTrust, startup off, Explorer COM and file menu only');
for (const file of ['THIRD_PARTY_NOTICES.txt', 'LICENSE.txt']) assert.ok(existsSync(path.join(installed.InstallLocation, 'app', file)), `Missing ${file}`);

// Check the installed files, including leftovers from older builds. WACK reports the entire ASAR as one file.
const asar = path.join(installed.InstallLocation, 'app', 'resources', 'app.asar');
const unpacked = asar + '.unpacked';
for (const entry of listPackage(asar)) {
  const file = entry.slice(1);
  const name = file.replaceAll('\\', '/');
  if (!/^dist(?:-electron|-server)?\//.test(name)) continue;
  assert.doesNotMatch(name, /(?:\.ps1|\/installedMenu\.js|\/installed-menu\.exe)$/i, name);
  if (/\.[cm]?js$/.test(name)) {
    assert.doesNotMatch(extractFile(asar, file).toString(), /\b(?:powershell|pwsh|cmd|reg)\.exe\b/i, name);
  }
}
for (const helper of ['dist-electron/startup-task.exe', 'dist-electron/explorer-helper.exe', 'dist-server/server/engines/win-ocr.exe']) {
  assert.ok(existsSync(path.join(unpacked, helper)), helper);
}

assert.ok(!existsSync(path.join(unpacked, 'dist-electron/installed-menu.exe')));

const pid = Number(
  powershell(`
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
  int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint pid);
}
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ApplicationActivationManager {}
public static class Starter {
  public static uint Start(string id, string arguments) {
    uint pid;
    Marshal.ThrowExceptionForHR(((IApplicationActivationManager)new ApplicationActivationManager()).ActivateApplication(id, arguments, 0, out pid));
    return pid;
  }
}
'@
    [Starter]::Start('${installed.PackageFamilyName}!${applicationId}', '--remote-debugging-port=${DEBUG_PORT}')
  `)
);
console.log('Process:', pid);

const run = await reachMain(DEBUG_PORT);

// Only a process inside the installed package may start its helpers. Exercise the app's own switch.
const hasExplorerHelper = () => powershell(
  `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='explorer-helper.exe'" | Select-Object -ExpandProperty ProcessId`
);
assert.equal((await run('app.getQuickSettings()')).enabled, false, 'The global shortcut needs opt-in');
assert.ok(!hasExplorerHelper());
await run('app.updateQuickSettings({ enabled: false })');
await until('the Explorer helper to stop', () => !hasExplorerHelper(), 15_000);
await run('app.updateQuickSettings({ enabled: true })');
await until('the packaged Explorer helper to start', hasExplorerHelper, 15_000);

// Opening at login: off to begin with, and the switch reaches Windows
const login = ({ canOpenAtLogin, openAtLogin, loginLocked }) => ({ canOpenAtLogin, openAtLogin, loginLocked });
const states = [
  await run('app.getBackgroundSettings()'),
  await run('app.updateBackgroundSettings({ openAtLogin: true })'),
  await run('app.getBackgroundSettings()'),
  await run('app.updateBackgroundSettings({ openAtLogin: false })'),
].map(login);
console.log('Opens at login:', states);
const expected = (openAtLogin) => ({ canOpenAtLogin: true, openAtLogin, loginLocked: false });
assert.deepEqual(states, [expected(false), expected(true), expected(true), expected(false)]);

// "Convert with Mutabo" in the menu of files. Its library is asked the way File Explorer does it
const [, menuId] = /<com:Class Id="([^"]+)"/.exec(await fs.readFile('build/appxmanifest.xml', 'utf-8'));
function menuOf(files, press = false) {
  const [title, icon, state, denied] = JSON.parse(
    powershell(`
      Add-Type -TypeDefinition @'
using System;
using System.Linq;
using System.Runtime.InteropServices;
[ComImport, Guid("a08ce4d0-fa25-44ab-b57c-c7b1c323e0b9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IExplorerCommand {
  void GetTitle(IntPtr items, [MarshalAs(UnmanagedType.LPWStr)] out string title);
  void GetIcon(IntPtr items, [MarshalAs(UnmanagedType.LPWStr)] out string icon);
  void GetToolTip(IntPtr items, out IntPtr tip);
  void GetCanonicalName(out Guid name);
  void GetState(IntPtr items, [MarshalAs(UnmanagedType.Bool)] bool slow, out uint state);
  void Invoke(IntPtr items, IntPtr context);
}
public static class Menu {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHParseDisplayName(string name, IntPtr context, out IntPtr id, uint ask, out uint answer);
  [DllImport("shell32.dll", PreserveSig = false)]
  static extern void SHCreateShellItemArrayFromIDLists(uint count, IntPtr[] ids, out IntPtr items);
  static IntPtr Parse(string file) {
    IntPtr id;
    uint ignored;
    SHParseDisplayName(file, IntPtr.Zero, out id, 0, out ignored);
    return id;
  }
  public static object[] Ask(string menu, string[] files, bool press) {
    IntPtr items;
    SHCreateShellItemArrayFromIDLists((uint)files.Length, files.Select(Parse).ToArray(), out items);
    IExplorerCommand command = (IExplorerCommand)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(menu), true));
    string title, icon;
    uint state;
    command.GetTitle(items, out title);
    command.GetIcon(items, out icon);
    command.GetState(items, true, out state);
    bool denied = false;
    if (press) {
      try { command.Invoke(items, IntPtr.Zero); }
      catch (UnauthorizedAccessException) { denied = true; }
    }
    return new object[] { title, icon, state, denied };
  }
}
'@
      ConvertTo-Json -Compress ([Menu]::Ask('${menuId}', @(${files.map((file) => `'${file}'`).join(', ')}), $${press}))
    `)
  );
  return { title, icon, shown: state === 0, denied };
}
const chosen = [path.join(work, 'first one.json'), path.join(work, '第二个文件.csv')];
const program = path.join(work, 'tool.exe');
for (const file of [...chosen, program]) await fs.writeFile(file, '{"a": 1}');
const entry = menuOf(chosen);
console.log('Menu of files:', entry);
assert.equal(entry.title, 'Convert with Mutabo');
assert.ok(existsSync(entry.icon.replace(/,0$/, '')), 'The entry has no icon');
assert.ok(entry.shown);
assert.ok(!menuOf([program]).shown, 'It offers to convert programs');
const unsupported = Array.from({ length: 51 }, (_, i) => path.join(work, 'unsupported-' + i + '.exe'));
await Promise.all(unsupported.map(file => fs.writeFile(file, 'test')));
assert.ok(menuOf([...unsupported, chosen[0]]).shown, 'The first supported file may follow 50 others');
await run('app.updateBackgroundSettings({ explorerMenu: false })');
assert.ok(!menuOf(chosen).shown, 'The switch in the settings does not reach the menu');
assert.equal(menuOf(chosen, true).denied, true, 'A stale menu command must refuse to send files while disabled');
await run('app.updateBackgroundSettings({ explorerMenu: true })');
const invoked = menuOf([...chosen, program], true);
assert.ok(invoked.shown);
assert.equal(invoked.denied, false);
const listed = await until('the files from the menu', async () => {
  const rows = await run(`[...document.querySelectorAll('[data-file]')].map((row) => row.textContent)`);
  return rows.length > 1 && rows;
});
assert.ok(listed.length === chosen.length && chosen.every((file, i) => listed[i].includes(path.basename(file))), `Not the files that were chosen: ${listed}`);

// The Windows helpers, native libraries and programs that are fetched later all have to run from inside the package
const caps = await run(`fetch('/api/capabilities').then((r) => r.json())`);
assert.equal(caps.ocrEngine, 'windows-ocr');
const { file } = await run(`post('/api/sample/sample-poster-png')`);
const { result, error } = await run(`post('/api/convert', { uploadId: '${file.id}', targetFormat: 'webp', outputMode: 'default' })`);
assert.ok(result?.outputSize > 0, `Conversion failed: ${error}`);
assert.ok(existsSync(result.savedPath), `Not visible outside the package: ${result.savedPath}`);
const answer = await run(`post('/api/engines/install-7zip')`);
const { sevenZipSource } = await run(`fetch('/api/capabilities').then((r) => r.json())`);
assert.equal(sevenZipSource, 'managed', `7-Zip was not installed: ${JSON.stringify(answer)}`);

const installedFfmpeg = await run(`post('/api/engines/install-ffmpeg')`);
const { ffmpegSource } = await run(`fetch('/api/capabilities').then((r) => r.json())`);
assert.equal(ffmpegSource, 'managed', `FFmpeg was not installed: ${JSON.stringify(installedFfmpeg)}`);
const silence = Buffer.alloc(44 + 16_000);
silence.write('RIFF');
silence.writeUInt32LE(36 + 16_000, 4);
silence.write('WAVEfmt ', 8);
[[16, 16, 4], [20, 1, 2], [22, 1, 2], [24, 8000, 4], [28, 16_000, 4], [32, 2, 2], [34, 16, 2]].forEach(([at, value, bytes]) => silence.writeUIntLE(value, at, bytes));
silence.write('data', 36);
silence.writeUInt32LE(16_000, 40);
await fs.writeFile(path.join(work, 'silence.wav'), silence);
const { files: sounds } = await run(`post('/api/register-paths', { paths: [${JSON.stringify(path.join(work, 'silence.wav'))}] })`);
const sound = await run(`post('/api/convert', { uploadId: '${sounds[0].id}', targetFormat: 'mp3', outputMode: 'default' })`);
assert.ok(sound.result?.outputSize > 0, `FFmpeg did not convert: ${sound.error}`);

// Windows reads the words in a picture
const words = await run(`(async () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 900, height: 200 });
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, 900, 200);
  pen.fillStyle = 'black';
  pen.font = '64px Arial';
  pen.fillText('Words in a picture', 60, 120);
  const form = new FormData();
  form.append('files', await new Promise((done) => canvas.toBlob(done)), 'words.png');
  const { files } = await fetch('/api/upload', { method: 'POST', body: form }).then((r) => r.json());
  return post('/api/convert', { uploadId: files[0].id, targetFormat: 'txt', outputMode: 'default' });
})()`);
assert.match(words.result?.textPreview ?? '', /Words in a picture/, `The words were not read: ${JSON.stringify(words)}`);

// The quick wheel shows what a file can become
await run(`app.testQuickOverlay([${JSON.stringify(chosen[0])}])`);
const inWheel = await reach(DEBUG_PORT, 'the wheel', (url) => url.includes('mode='));
await until('its formats', () => inWheel(`document.querySelectorAll('[role=menuitem]').length > 2`));

assert.ok(hasExplorerHelper(), 'Explorer helper exited while the wheel was enabled');

// With the quick wheel on, closing the window would leave the program in the tray
await run('app.updateBackgroundSettings({ keepWatching: false })');
run('app.close()').catch(() => {});
await until('the program to close', () => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
});
powershell(`Get-AppxPackage -Name '${identityName}' | Remove-AppxPackage`);
assert.ok(existsSync(result.savedPath), 'Uninstalling took the results along');
console.log(`Store package ${installed.Version}: PASSED`);
}
