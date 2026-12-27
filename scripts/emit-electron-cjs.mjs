import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('dist-electron');
await fs.mkdir(outDir, { recursive: true });
await fs.writeFile(
  path.join(outDir, 'package.json'),
  JSON.stringify({ type: 'commonjs' }, null, 2) + '\n',
  'utf-8'
);

if (process.platform === 'win32') await import('./build-windows-helpers.mjs');

const icoSrc = path.resolve('assets', 'icon.ico');
if (existsSync(icoSrc)) {
  await fs.copyFile(icoSrc, path.join(outDir, 'icon.ico'));
}

const pngSrc = path.resolve('assets', 'icon.png');
if (existsSync(pngSrc)) {
  await fs.copyFile(pngSrc, path.join(outDir, 'icon.png'));
}
