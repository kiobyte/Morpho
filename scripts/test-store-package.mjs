/**
 * Installs the package for the Microsoft Store on this Windows computer, starts it the way the Start menu does, and checks what
 * works differently inside a package. Only for CI: it makes Windows trust a certificate of its own, since the Store is the one
 * that signs the real package.
 *
 *   node scripts/test-store-package.mjs release/Mutabo-Store-….appx
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [appx] = process.argv.slice(2);
assert.ok(appx && existsSync(appx), 'Usage: node scripts/test-store-package.mjs <package.appx>');
assert.equal(process.platform, 'win32', 'The package only installs on Windows');
assert.ok(process.env.CI, 'This would change which certificates your computer trusts');

const { build, version } = JSON.parse(await fs.readFile('package.json', 'utf-8'));
const { identityName, publisher, applicationId } = build.appx;
const DEBUG_PORT = 9340;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, timeoutMs = 90_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(300)) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`Timed out waiting for ${what}`);
}
// Started from PowerShell 7, Windows PowerShell would look for its modules in the wrong place
const env = { ...process.env, PSModulePath: undefined };
const powershell = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; ${script}`], { encoding: 'utf-8', env }).trim();

// A signed copy: the package itself goes to the Store without a signature
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'store-package-'));
const signed = path.join(work, 'signed.appx');
await fs.copyFile(appx, signed);
powershell(`
  $cert = New-SelfSignedCertificate -Type Custom -Subject '${publisher}' -KeyUsage DigitalSignature -CertStoreLocation Cert:\\CurrentUser\\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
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
for (const file of ['THIRD_PARTY_NOTICES.txt', 'LICENSE.txt']) assert.ok(existsSync(path.join(installed.InstallLocation, 'app', file)), `Missing ${file}`);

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

const target = await until('the window', async () => {
  const targets = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json(), () => []);
  return targets.find(({ type, url }) => type === 'page' && url.startsWith('http') && !url.includes('mode='));
});
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }));
let last = 0;
/** Runs a piece of script in the window, where `app` is the desktop and `post` asks the engine for something. */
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
    const post = `(url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then((r) => r.json())`;
    const wrapped = `(async (app, post) => (${expression}))(window.mutaboDesktop, ${post})`;
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: wrapped, awaitPromise: true, returnByValue: true } }));
  });
await until('the page', () => run(`Boolean(app && document.querySelector('nav'))`));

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

// The PowerShell helper, native libraries and programs that are fetched later all have to run from inside the package
const caps = await run(`fetch('/api/capabilities').then((r) => r.json())`);
assert.equal(caps.ocrEngine, 'windows-ocr');
const { file } = await run(`post('/api/sample/sample-poster-png')`);
const { result, error } = await run(`post('/api/convert', { uploadId: '${file.id}', targetFormat: 'webp', outputMode: 'default' })`);
assert.ok(result?.outputSize > 0, `Conversion failed: ${error}`);
assert.ok(existsSync(result.savedPath), `Not visible outside the package: ${result.savedPath}`);
const answer = await run(`post('/api/engines/install-7zip')`);
const { sevenZipSource } = await run(`fetch('/api/capabilities').then((r) => r.json())`);
assert.equal(sevenZipSource, 'managed', `7-Zip was not installed: ${JSON.stringify(answer)}`);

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
