/** Compiles electron/startup-task.cs for the Store version, with the compiler and the libraries that every Windows 10 and 11 has. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const windows = process.env.SystemRoot || 'C:\\Windows';
const framework = path.join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const references = [
  path.join(windows, 'System32', 'WinMetadata', 'Windows.ApplicationModel.winmd'),
  path.join(windows, 'System32', 'WinMetadata', 'Windows.Foundation.winmd'),
  path.join(framework, 'System.Runtime.dll'),
  path.join(framework, 'System.Runtime.WindowsRuntime.dll'),
];
const out = path.resolve('dist-electron', 'startup-task.exe');
// A program without a console of its own, so that no window flashes up
const args = ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', `/out:${out}`, ...references.map((file) => `/reference:${file}`)];
execFileSync(path.join(framework, 'csc.exe'), [...args, path.resolve('electron', 'startup-task.cs')], { stdio: 'inherit' });
