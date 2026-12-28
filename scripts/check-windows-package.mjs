// Check the real win-unpacked directory in both Windows CI and the release workflow.
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { listPackage } from '@electron/asar';

const { build } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
export const required = [
  'assets/icon.ico', ...build.asarUnpack.filter(name => name.endsWith('.exe') && !name.endsWith('/startup-task.exe')),
  'node_modules/sharp/package.json', 'node_modules/@embedpdf/pdfium/package.json',
];

export function verifyResources(unpacked, resources = required) {
  assert.deepEqual(resources.map(p => p.replaceAll('\\', '/')).sort(), [...required].sort(), 'Release manifest diverged from desktop packaging');
  for (const name of required) {
    const file = path.join(unpacked, name);
    assert.ok(fs.statSync(file, { throwIfNoEntry: false })?.isFile() && fs.statSync(file).size > 0, 'Missing unpacked resource: ' + name);
  }
  for (const name of fs.readdirSync(unpacked, { recursive: true })) {
    assert.doesNotMatch(name.replaceAll('\\', '/'), /^dist-(electron|server)\/.*\.ps1$/i);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve('release/win-unpacked');
  const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  assert.ok(files.length <= 400, `Too many loose files (${files.length}) in win-unpacked`);
  const asar = path.join(root, 'resources/app.asar');
  const packed = listPackage(asar).map(name => name.replaceAll('\\', '/'));
  assert.ok(packed.includes('/dist-electron/installedMenu.js'));
  for (const name of packed) assert.doesNotMatch(name, /^\/dist-(electron|server)\/.*\.ps1$/i);
  verifyResources(asar + '.unpacked', process.argv.length > 2 ? process.argv.slice(2) : required);
  console.log(`Checked ${files.length} loose files, ASAR and ${required.length} required resources`);
}
