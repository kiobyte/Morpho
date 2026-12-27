// WACK gives a basename and a string, even for a whole ASAR. Find examples for human review.
// A short byte sequence by itself cannot tell us that a program was started.
import { extractFile, listPackage, statFile } from '@electron/asar';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import ts from 'typescript';

// These are actual imports in the upstream Electron and sharp distributions. Never allow an
// additional process launcher just because the total number of WACK messages went down.
const processImports = new Set([
  'app/mutabo.exe',
  'app/resources/app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
]);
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
    if (/\.[cm]?js$/i.test(name) && mentionsCmd(name, data.toString())) review.add(name + ' refers to cmd.exe');
  }
}

const [, , appx, messages] = process.argv;
const findings = new Map();
for (const line of (await fs.readFile(messages, 'utf8')).split(/\r?\n/).filter(Boolean)) {
  const api = /^File (.+?) contains a reference to a "Launch Process" related API (.+)$/i.exec(line);
  if (api) {
    if (!processImports.has(api[1].replaceAll('\\', '/').toLowerCase()) || !/^kernel32\.dll!CreateProcessW$/i.test(api[2])) review.add(line);
    continue;
  }
  const match = /^File (.+?) contains a blocked executable reference to "([^"]+)"/i.exec(line);
  if (!match) {
    review.add(line);
    continue;
  }
  const [, file, token] = match;
  const key = path.win32.basename(file).toLowerCase();
  if (/\.exe$/i.test(token) && !(token.toLowerCase() === 'cmd.exe' && ['app.asar', 'mutabo.exe'].includes(key))) review.add(line);
  if (!findings.has(key)) findings.set(key, new Set());
  findings.get(key).add(token);
}
if (findings.size) {
  const archive = await JSZip.loadAsync(await fs.readFile(appx));
  for (const entry of Object.values(archive.files)) {
    const base = path.win32.basename(entry.name).toLowerCase();
    const tokens = findings.get(base);
    if (!tokens || entry.dir) continue;
    const data = await entry.async('nodebuffer');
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
}
if (review.size) {
  for (const finding of review) console.error('Review this executable reference:', finding);
  process.exitCode = 1;
}
