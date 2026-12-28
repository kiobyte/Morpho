// WACK gives a basename and a string, even for a whole ASAR. Find examples for human review.
// A short byte sequence by itself cannot tell us that a program was started.
import { extractFile, listPackage, statFile } from '@electron/asar';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import ts from 'typescript';
import { lintModules } from './lint.mjs';

// These are actual imports in the upstream Electron and sharp distributions. Never allow an
// additional process launcher just because the total number of WACK messages went down.
const processImports = new Set([
  'app/mutabo.exe',
  'app/resources/app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
]);
// Reviewed (file, token) pairs in docs/STORE-CERTIFICATION.md, including findings without an extension.
// Never grant an exception to another path or to a second occurrence in a report.
const reviewed = new Map(Object.entries({
  'chrome_100_percent.pak': ['CSi'],
  'chrome_200_percent.pak': ['ReG', 'CSi'],
  'd3dcompiler_47.dll': ['reg', 'cmd'],
  'dxcompiler.dll': ['BasH', 'Csi', 'reg', 'dnx'],
  'icudtl.dat': ['Reg'],
  'mutabo.exe': ['rEG', 'dnX', 'CSI', 'cmD', 'cmd.exe', 'bash', 'CDB'],
  'resources.pak': ['CDB', 'reG', 'dnX', 'CSi', 'cmd', 'BASh', '\\rEg'],
  'vk_swiftshader.dll': ['reg'],
  'zh-cn.pak': ['Cmd'],
  'app.asar': ['REG', 'cmd.exe', 'cmd', 'PowerShell', 'DnX', 'cSi'],
  'explorer-helper.exe': ['cmd'],
  'index.cjs': ['cmd'],
  'pdfium.wasm': ['Reg', 'CDB'],
  'libvips-42.dll': ['reg'],
}));
const unpacked = 'app/resources/app.asar.unpacked/';
const sourcePaths = new Map(Object.entries({
  'zh-cn.pak': 'app/locales/zh-cn.pak',
  'app.asar': 'app/resources/app.asar',
  'explorer-helper.exe': unpacked + 'dist-electron/explorer-helper.exe',
  'index.cjs': unpacked + 'node_modules/@embedpdf/pdfium/dist/index.cjs',
  'pdfium.wasm': unpacked + 'node_modules/@embedpdf/pdfium/dist/pdfium.wasm',
  'libvips-42.dll': unpacked + 'node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
}));
const review = new Set();

function examples(data, token) {
  const contexts = [];
  for (const encoding of ['latin1', 'utf16le']) {
    const needle = Buffer.from(token, encoding);
    const width = encoding === 'utf16le' ? 2 : 1;
    for (let pos = data.indexOf(needle); pos >= 0; pos = data.indexOf(needle, pos + needle.length)) {
      const start = Math.max(pos % width, pos - 48 * width);
      const sample = data.toString(encoding, start, pos + needle.length + 48 * width);
      const at = (pos - start) / width;
      if (/\w/.test(sample.charAt(at - 1) + sample.charAt(at + token.length))) continue;
      contexts.push([pos, sample.replace(/[^\x20-\x7e]/g, '.')]);
      if (contexts.length === 3) return contexts;
    }
  }
  return contexts;
}

function report(name, data, tokens) {
  for (const token of tokens) {
    const hits = examples(data, token);
    if (hits.length) console.log(JSON.stringify({ name, token, hits }));
  }
}

// An executable in a library comment is informational. A new string literal merits review.
function mentionsCmd(name, code) {
  if (!/\bcmd\.exe\b/i.test(code)) return false;
  const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const contains = (node) => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && /\bcmd\.exe\b/i.test(node.text)) return true;
    return ts.forEachChild(node, contains);
  };
  return contains(source);
}

function traceAsar(file, tokens) {
  for (const entry of listPackage(file)) {
    const name = entry.slice(1);
    const info = statFile(file, name, false);
    if (info.unpacked || !('offset' in info)) continue;
    const data = extractFile(file, name);
    report(name, data, tokens);
    if (!/\.[cm]?js$/i.test(name)) continue;
    const code = data.toString();
    if (mentionsCmd(name, code)) review.add(name + ' refers to cmd.exe');
    if (/child_process/.test(code) && !/^node_modules[\\/]/.test(name)) {
      for (const finding of lintModules([name], () => code)) review.add(finding);
    }
  }
}

const [, , appx, messages] = process.argv;
const findings = new Map();
for (const line of (await fs.readFile(messages, 'utf8')).split(/\r?\n/).filter(Boolean)) {
  const api = /^File (.+?) contains a reference to a "Launch Process" related API (.+)$/i.exec(line);
  if (api) {
    if (!processImports.delete(api[1].replaceAll('\\', '/').toLowerCase()) || !/^kernel32\.dll!CreateProcessW$/i.test(api[2])) review.add(line);
    continue;
  }
  const match = /^File (.+?) contains a blocked executable reference to "([^"]+)"/i.exec(line);
  if (!match) {
    review.add(line);
    continue;
  }
  const [, file, token] = match;
  const key = path.win32.basename(file).toLowerCase();
  if (!reviewed.get(file.toLowerCase())?.includes(token) || findings.get(key)?.has(token)) review.add(line);
  if (!findings.has(key)) findings.set(key, new Set());
  findings.get(key).add(token);
}
if (findings.size) {
  const archive = await JSZip.loadAsync(await fs.readFile(appx));
  const seen = new Set();
  for (const entry of Object.values(archive.files)) {
    const base = path.win32.basename(entry.name).toLowerCase();
    const tokens = findings.get(base);
    if (!tokens || entry.dir) continue;
    const origin = entry.name.replaceAll('\\', '/').replaceAll('%40', '@').toLowerCase();
    const expected = sourcePaths.get(base) ?? 'app/' + base;
    const data = await entry.async('nodebuffer');
    // A basename alone is ambiguous (several packages ship index.cjs). Attribute a finding to
    // every candidate that contains the reported bytes. Never parse another ASAR as trusted input.
    if (origin !== expected && ![...tokens].some(token =>
      ['latin1', 'utf16le'].some(encoding => data.includes(Buffer.from(token, encoding))))) continue;
    if (seen.has(base) || origin !== expected) {
      review.add('Unexpected WACK source: ' + entry.name);
      continue; // a mismatched entry is a failure and must not be parsed as trusted ASAR input
    }
    seen.add(base);
    if (base !== 'app.asar') {
      report(entry.name, data, tokens);
      continue;
    }
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-trace-'));
    try {
      const file = path.join(work, base);
      await fs.writeFile(file, data);
      traceAsar(file, tokens);
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  }
  for (const name of findings.keys()) if (!seen.has(name)) review.add('Missing file for WACK result: ' + name);
}
if (review.size) {
  for (const finding of review) console.error('Review this executable reference:', finding);
  process.exitCode = 1;
}
