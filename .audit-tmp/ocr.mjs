import { execFileSync } from 'node:child_process'; import fs from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const sharp = createRequire(path.resolve('package.json'))('sharp'); const o = await import('../dist-server/server/engines/ocrEngine.js');
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log('AUDIT', c ? 'ok  ' : 'FAIL', n, x); };
console.log('AUDIT script', execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'server/engines/win-ocr.ps1', '-Mode', 'probe'], { encoding: 'utf8' }).trim());
const caps = await o.detectOcrCapabilities(); console.log('AUDIT caps', JSON.stringify(caps)); const T = await fs.mkdtemp(path.join(os.tmpdir(), 'ocr-')); let n = 0;
const go = async (file, sf, opt = {}) => { const out = path.join(T, `o${n++}.txt`); const t = Date.now(); const r = await o.ocrImageToDocument(file, sf, 'txt', out, opt, T); return { t: await fs.readFile(out, 'utf8'), w: r.warnings, ms: Date.now() - t }; };
const svg = (w, h, inner) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fff"/><g font-family="Arial" font-size="34">${inner}</g></svg>`);
const words = ['Order', 'A new message', 'Total amount', 'See', 'Delivery address', 'Monday'];
const long = path.join(T, 'long.png'); await sharp(svg(900, 24000, Array.from({ length: 398 }, (_, i) => `<text x="30" y="${(i + 1) * 60}">${words[i % 6]} ${1000 + i} is ready</text>`).join(''))).png().toFile(long);
let q = await go(long, 'png'); const found = Array.from({ length: 398 }, (_, i) => q.t.includes(String(1000 + i))).filter(Boolean).length; ok('24000 px tall', found > 380, `${found}/398 ${q.ms} ms`);
const wide = path.join(T, 'wide.png'); await sharp(svg(12000, 600, `<text x="4000" y="300" font-size="90">WIDE PICTURE 2026</text>`)).png().toFile(wide); q = await go(wide, 'png'); ok('12000 px wide', /WIDE PICTURE 2026/.test(q.t), JSON.stringify(q.t));
if (!caps.languages.some((l) => /^zh/i.test(l))) { const e = await go(wide, 'png', { ocrLanguage: 'zh-Hans' }).then(() => null, (x) => x.message); ok('missing Chinese is an error', /没有安装简体中文/.test(e ?? ''), e); ok('auto says so', /没有安装中文/.test(q.w.join()), q.w); }
const blank = path.join(T, 'b.png'); await sharp({ create: { width: 800, height: 400, channels: 3, background: '#fff' } }).png().toFile(blank); q = await go(blank, 'png'); ok('blank', /没有识别到/.test(q.w[0]), q.w);
console.log(bad ? `AUDIT ${bad} FAILED` : 'AUDIT ALL OK'); process.exit(bad ? 1 : 0);
