/** Compiles electron/explorer-menu.cpp for the Store version. Needs the C++ tools of Visual Studio, and `pnpm run build` before. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CONVERSION_MAP, FORMAT_REGISTRY } from '../dist-server/server/registry/formats.js';

const vswhere = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
const wanted = ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'];
const studio = execFileSync(vswhere, wanted, { encoding: 'utf-8' }).trim();
if (!studio) throw new Error('The C++ tools of Visual Studio are not installed');

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'explorer-menu-'));
try {
  const endings = FORMAT_REGISTRY.filter(({ id }) => CONVERSION_MAP[id]?.length).flatMap(({ ext, aliases = [] }) => [ext, ...aliases]);
  const known = [...new Set(endings.map((ending) => ending.toLowerCase().split('.').pop()))];
  const { build: { appx: { applicationId } } } = JSON.parse(await fs.readFile('package.json', 'utf8'));
  await fs.writeFile(path.join(work, 'known-files.h'), `#define APPLICATION_ID L"${applicationId}"\n#define KNOWN_FILES L".${known.join('.')}."\n`);

  const source = path.resolve('electron', 'explorer-menu.cpp');
  const out = path.resolve('dist-electron', 'explorer-menu.dll');
  const libraries = ['shlwapi.lib', 'ole32.lib', 'shell32.lib', 'user32.lib', 'uuid.lib'];
  const build = path.join(work, 'build.cmd');
  await fs.writeFile(
    build,
    [
      '@echo off',
      `call "${path.join(studio, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')}" >nul || exit /b 1`,
      // /MT: nothing else has to be installed for it to run
      `cl /nologo /std:c++17 /utf-8 /W4 /WX /EHsc /O1 /MT /guard:cf /DUNICODE /D_UNICODE /LD /I "${work}" /Fo"${work}\\\\" "${source}" ${libraries.join(' ')} ^`,
      `  /link /OUT:"${out}" /IMPLIB:"${path.join(work, 'menu.lib')}" /GUARD:CF /EXPORT:DllGetClassObject,PRIVATE /EXPORT:DllCanUnloadNow,PRIVATE || exit /b 1`,
    ].join('\r\n')
  );
  execFileSync('cmd.exe', ['/d', '/c', build], { stdio: 'inherit' });
} finally {
  await fs.rm(work, { recursive: true, force: true });
}
