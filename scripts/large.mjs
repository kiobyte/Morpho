// The part of "goes through a large folder in turns and misses nothing" that failed, many times, with what happened. node scripts/large.mjs <minutes>
import fs from 'node:fs/promises'; import path from 'node:path'; import sharp from 'sharp';
import { PresetStore } from '../dist-server/server/engines/presetStore.js'; import { WatchFolderManager } from '../dist-server/server/engines/watchFolderEngine.js'; import { createConverter } from '../tests/helpers/convert.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const end = Date.now() + Number(process.argv[2] ?? 3) * 60_000; const label = process.argv[3] ?? '';
const refused = {}; for (const name of ['copyFile', 'rename', 'open', 'readFile', 'unlink', 'writeFile']) { const real = fs[name]; fs[name] = async (...a) => { try { return await real(...a); } catch (err) { if (!['ENOENT', 'EEXIST'].includes(err.code)) { const k = `${name} ${err.code}`; refused[k] = (refused[k] ?? 0) + 1; } throw err; } }; }
const conv = await createConverter('large'); const noise = await sharp({ create: { width: 1500, height: 1500, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
let runs = 0, bad = 0, slowest = 0; const notes = []; const N = 2500;
async function once(i) {
  const store = path.join(conv.work, `s${i}`), dir = path.join(conv.work, `d${i}`), deep = path.join(dir, 'deep'), file = (k) => path.join(deep, `${k}.csv`); await fs.mkdir(store, { recursive: true }); await fs.mkdir(deep, { recursive: true });
  for (let k = 0; k < N; k += 250) await Promise.all(Array.from({ length: 250 }, (_, j) => fs.writeFile(file(k + j), 'a\n1\n')));
  const w = new WatchFolderManager(store, conv.manager, new PresetStore(store)); await w.init(); const rule = await w.create({ name: 'l', watchDir: dir, includeSubdirs: true, targetFormat: 'json' }); clearInterval(w.pollTimers.get(rule.id));
  const log = []; w.events.on('activity', (a) => log.push(`${a.fileName} ${a.status} ${a.error ?? ''}`)); const poll = () => w.pollRule(rule.id);
  for (let k = 0; k < 4; k++) await poll();
  await fs.rm(file(7)); await poll(); await fs.writeFile(file(7), 'a\n1\n2\n'); await fs.writeFile(file('new'), 'a\n1\n'); await poll(); await fs.writeFile(file(1234), 'a\n1\n2\n');
  const out = path.join(dir, 'Mutabo Output', 'deep'); const t = Date.now(); let there = []; let polls = 0;
  while (Date.now() - t < 20_000) { await poll(); polls++; there = await fs.readdir(out).catch(() => []); if (there.length === 3) break; await sleep(200); }
  runs++; slowest = Math.max(slowest, Date.now() - t);
  if (there.length !== 3) { bad++; if (notes.length < 8) { const m = w.memories.get(rule.id); const what = {}; for (const k of [7, 'new', 1234]) { const st = await fs.stat(file(k)).catch((e) => e.code); what[k] = { size: st.size ?? st, mtime: st.mtimeMs, known: m?.files.get(file(k))?.fingerprint, unchanged: w.unchangedFiles.get(rule.id)?.has(file(k)), flying: w.inFlightFiles.has(`${rule.id}::${file(k)}`) }; } notes.push(JSON.stringify({ there, polls, log, what })); } }
  await w.dispose(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}
let i = 0; const load = async () => { while (Date.now() < end) { await sharp(noise).webp({ effort: 5 }).toBuffer(); await sleep(5); } };
await Promise.all([load(), load(), ...Array.from({ length: 4 }, async () => { while (Date.now() < end) await once(i++); })]);
console.log(`LARGE ${label} ${process.platform}: ${runs} runs, ${bad} failed, slowest ${slowest} ms, refused ${JSON.stringify(refused)}`); for (const n of notes) console.log('LARGE', n); process.exit(0);
