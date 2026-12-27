// WACK gives a basename and a string, even for a whole ASAR. Find examples for human review.
// This is diagnostic only. A byte sequence by itself cannot tell us that a program was started.
import { extractFile, listPackage, statFile } from '@electron/asar';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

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

async function traceAsar(file, tokens) {
  for (const entry of listPackage(file)) {
    const name = entry.slice(1);
    const info = statFile(file, name, false);
    if (info.unpacked || !('offset' in info)) continue;
    report(name, extractFile(file, name), tokens);
  }
}

const [, , appx, messages] = process.argv;
const findings = new Map();
for (const [, file, token] of (await fs.readFile(messages, 'utf8')).matchAll(/File (.+?) contains a blocked executable reference to "([^"]+)"/g)) {
  const key = path.win32.basename(file).toLowerCase();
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
      await traceAsar(file, tokens);
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  }
}
