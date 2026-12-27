// Use the .NET Framework compiler and Windows metadata already present on Windows 10 and 11.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const windows = process.env.SystemRoot || 'C:\\Windows';
const framework = path.join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319');

function compile(binary, sources, libraries, metadata = []) {
  const references = libraries.map((name) => path.join(framework, `${name}.dll`));
  if (metadata.length) {
    references.push(path.join(framework, 'System.Runtime.dll'), path.join(framework, 'System.Runtime.WindowsRuntime.dll'));
    for (const name of ['Foundation', ...metadata]) references.push(path.join(windows, 'System32', 'WinMetadata', `Windows.${name}.winmd`));
  }
  const args = ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', `/out:${path.resolve(binary)}`];
  const input = sources.map((file) => path.resolve(file));
  execFileSync(path.join(framework, 'csc.exe'), [...args, ...references.map((file) => `/reference:${file}`), ...input], { stdio: 'inherit' });
}

if (process.argv.includes('--store')) {
  compile('dist-electron/startup-task.exe', ['electron/startup-task.cs', 'electron/winrt.cs'], [], ['ApplicationModel']);
} else {
  compile('dist-electron/installed-menu.exe', ['electron/installed-menu.cs'], []);
  compile('dist-electron/explorer-helper.exe', ['electron/explorer-helper.cs', 'electron/explorer-requests.cs', 'electron/explorer-selection.cs'], [
    'Microsoft.CSharp', 'System.Web.Extensions', 'WPF/WindowsBase', 'WPF/UIAutomationClient', 'WPF/UIAutomationTypes',
  ]);
  compile('dist-server/server/engines/win-ocr.exe', ['server/engines/win-ocr.cs', 'electron/winrt.cs'], ['System.Web.Extensions'], [
    'Globalization', 'Graphics', 'Media', 'Storage',
  ]);
}
