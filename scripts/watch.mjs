// node watch.mjs <first version> <second version>: makes a result with the first, then goes on with the second
import fs from 'node:fs/promises'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
const [first, second] = process.argv.slice(2); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = async (root) => { const imp = (p) => import(pathToFileURL(path.resolve(root, p)).href); const { PresetStore } = await imp('dist-server/server/engines/presetStore.js'); const { WatchFolderManager } = await imp('dist-server/server/engines/watchFolderEngine.js'); const { createConverter } = await imp('tests/helpers/convert.mjs'); return { conv: await createConverter('pr14'), PresetStore, WatchFolderManager }; };
const A = await load(first), B = first === second ? A : await load(second);
const real = { stat: fs.stat, lstat: fs.lstat }; const noIds = (on) => { for (const k of ['stat', 'lstat']) fs[k] = on ? async (...a) => { const st = await real[k](...a); st.ino = 0; return st; } : real[k]; };
const work = A.conv.work; const open = async (v, store) => { const w = new v.WatchFolderManager(store, v.conv.manager, new v.PresetStore(store)); await w.init(); return w; };
const list = async (d) => { const out = {}; for (const n of (await fs.readdir(d).catch(() => [])).sort()) out[n] = JSON.parse(await fs.readFile(path.join(d, n), 'utf8')).length; return JSON.stringify(out); };
const settle = async (d) => { let last = ''; for (let i = 0; i < 24; i++) { await sleep(500); const now = await list(d); if (i > 9 && now === last) return now; last = now; } return last; };
const touch = async (file) => { const a = await real.stat(file); await sleep(20); execFileSync('attrib', [...(process.env.ATTR ?? '-A').split(' '), file]); const b = await real.stat(file); if (a.mtimeMs !== b.mtimeMs || a.ctimeMs === b.ctimeMs) console.log('   (attrib: mtime same', a.mtimeMs === b.mtimeMs, 'ctime changed', a.ctimeMs !== b.ctimeMs, ')'); };
async function scenario(name, { restart = first !== second, ids = true, before, then }) {
  if (!ids) noIds(true); const id = name.replace(/\W+/g, '-'); const store = path.join(work, 's' + id), dir = path.join(work, 'd' + id), out = path.join(dir, 'Mutabo Output'); await fs.mkdir(store); await fs.mkdir(dir);
  let w = await open(A, store); await w.create({ name: 'r', watchDir: dir, targetFormat: 'json' }); await fs.writeFile(path.join(dir, 'a.csv'), 'x\n1\n'); await settle(out);
  if (restart) { await w.dispose(); await sleep(50); w = await open(B, store); await sleep(1500); }
  await before?.({ dir, out }); await then({ dir, out }); console.log(`${name.padEnd(62)} ${await settle(out)}`); await w.dispose(); if (!ids) noIds(false);
}
const edit = ({ dir }) => fs.writeFile(path.join(dir, 'a.csv'), 'x\n1\n2\n'); const rename = ({ dir }) => fs.rename(path.join(dir, 'a.csv'), path.join(dir, 'b.csv'));
await scenario('source edited', { then: edit });
await scenario('source renamed', { then: rename });
await scenario('result touched by backup/sync, then source edited', { before: ({ out }) => touch(path.join(out, 'a.json')), then: edit });
await scenario('result touched by backup/sync, then source renamed', { before: ({ out }) => touch(path.join(out, 'a.json')), then: rename });
if (first === second) { await scenario('no file numbers (network drive), source edited', { ids: false, then: edit }); await scenario('no file numbers (network drive), edited twice', { ids: false, before: async (x) => { await edit(x); await settle(x.out); }, then: ({ dir }) => fs.writeFile(path.join(dir, 'a.csv'), 'x\n1\n2\n3\n') }); await scenario('restarted, source edited', { restart: true, then: edit }); await scenario('restarted, source renamed', { restart: true, then: rename }); }
const probe = path.join(work, 'probe.txt'); await fs.writeFile(probe, 'x'); const p1 = await real.stat(probe); await sleep(4000); const p2 = await real.stat(probe); console.log('left alone for 4 s: ctime changed', p1.ctimeMs !== p2.ctimeMs, '| number', p1.ino, '| created', p1.birthtimeMs);
process.exit(0);
