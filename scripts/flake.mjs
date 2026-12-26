// The failed test, many times at once, with what happened when it fails. node scripts/flake.mjs <minutes>
import fs from 'node:fs/promises'; import path from 'node:path'; import sharp from 'sharp';
import { PresetStore } from '../dist-server/server/engines/presetStore.js'; import { WatchFolderManager } from '../dist-server/server/engines/watchFolderEngine.js'; import { createConverter } from '../tests/helpers/convert.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const end = Date.now() + Number(process.argv[2] ?? 3) * 60_000;
const failedRenames = {}; const real = fs.rename; let renames = 0; const broken = new Set();
fs.rename = async (a, b) => { renames++; try { return await real(a, b); } catch (err) { const k = `${path.basename(String(b))} ${err.code}`; failedRenames[k] = (failedRenames[k] ?? 0) + 1; broken.add(String(b)); throw err; } };
const conv = await createConverter('flake'); const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#36c' } }).png().toBuffer();
let runs = 0; const bad = { 'not converted': 0, 'converted twice': 0, 'not noted': 0, 'not noted after a failed rename': 0 }; const notes = [];
async function once(i) {
  const store = path.join(conv.work, `s${i}`); const dir = path.join(conv.work, `d${i}`); const out = path.join(dir, 'Morpho Output'); await fs.mkdir(store, { recursive: true }); await fs.mkdir(dir, { recursive: true });
  const w = new WatchFolderManager(store, conv.manager, new PresetStore(store)); await w.init(); await w.create({ name: 'old', watchDir: dir, outputDir: out, includeSubdirs: true, targetFormat: 'webp' }); await fs.writeFile(path.join(dir, 'a.png'), png);
  const memory = path.join(store, 'watch-files.json'); let there = []; let noted = false; const t = Date.now();
  while (Date.now() - t < 15_000) { there = await fs.readdir(out).catch(() => []); noted = /a\.webp/.test(await fs.readFile(memory, 'utf-8').catch(() => '')); if (there.length === 1 && noted) break; await sleep(200); }
  runs++;
  if (there.length !== 1 || !noted) { const why = there.length === 0 ? 'not converted' : there.length > 1 ? 'converted twice' : broken.has(memory) ? 'not noted after a failed rename' : 'not noted'; bad[why]++; if (notes.length < 6) notes.push(JSON.stringify({ why, there, memory: (await fs.readFile(memory, 'utf-8').catch((e) => e.code)).slice(0, 200), log: (await w.list()).activity?.map((a) => `${a.status} ${a.error ?? ''}`) })); }
  await w.dispose();
}
let i = 0; await Promise.all(Array.from({ length: 24 }, async () => { while (Date.now() < end) await once(i++); }));
console.log(`FLAKE ${process.platform}: ${runs} runs, failures ${JSON.stringify(bad)}, renames ${renames}, failed ${JSON.stringify(failedRenames)}`); for (const n of notes) console.log('FLAKE', n); process.exit(0);
