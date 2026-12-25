// Drives the packaged app: sandbox, navigation, bridge access, previews and the overlay.
import fs from 'node:fs/promises'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const { _electron } = createRequire(path.resolve('.audit-pw/package.json'))('playwright');
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log('AUDIT', c ? 'ok  ' : 'FAIL', n, x); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = []; const srv = http.createServer((q, r) => { hits.push(q.url); r.setHeader('content-type', 'text/html'); r.end('<h1>OUTSIDE</h1>'); }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const P = srv.address().port;
const T = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-'));
const app = await _electron.launch({ executablePath: path.resolve('release/win-unpacked/Morpho.exe'), env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
const logs = []; await app.firstWindow(); await sleep(6000);
let main, overlay; for (const p of app.windows()) (p.url().includes('quick-overlay') ? (overlay = p) : (main = p));
ok('both windows loaded', main && overlay, app.windows().map((p) => p.url()).join());
for (const p of [main, overlay]) { p.on('console', (m) => logs.push(m.text())); p.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message)); }
const reload = async (p) => { await p.reload(); await p.waitForLoadState(); await sleep(2500); }; await reload(main); await reload(overlay);
ok('no policy violations or page errors', !logs.some((l) => /Content Security Policy|PAGEERROR|Refused|preload/i.test(l)), logs.slice(0, 6).join(' | '));
const prefs = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => { const p = w.webContents.getLastWebPreferences(); return [p.sandbox, p.contextIsolation, p.nodeIntegration]; }));
ok('renderers are sandboxed', prefs.every(([s, c, n]) => s && c && !n), JSON.stringify(prefs));
const api = await main.evaluate(async () => { const d = window.morphoDesktop; return { n: Object.keys(d).length, info: await d.getInfo(), max: await d.isMaximized(), quick: await d.getQuickSettings(), bg: await d.getBackgroundSettings(), rendered: document.getElementById('root').innerText.length, native: d.getPathForFile(new File(['x'], 'x.txt')) }; });
ok('bridge works in the sandbox', api.info.isElectron && api.rendered > 50 && api.native === '', JSON.stringify(api).slice(0, 300));
// open-path
await app.evaluate(({ shell }) => { global.__opened = []; shell.openPath = async (p) => { global.__opened.push(p); return ''; }; });
const exe = path.join(T, 'x.exe'); await fs.writeFile(exe, 'x'); const res = await main.evaluate(async ([a, b, c, d]) => { const o = window.morphoDesktop.openPath; return [await o(a), await o(b), await o(c), await o(d), await o('relative'), await o('C:\\Windows\\System32\\calc.exe')]; }, [exe, T, path.join(T, 'missing'), api.info.defaultOutputDir]);
ok('opens folders only', JSON.stringify(res) === JSON.stringify([false, true, false, true, false, false]), JSON.stringify(res) + JSON.stringify(await app.evaluate(() => global.__opened)));
ok('creates no folders on request', !(await fs.stat(path.join(T, 'missing')).catch(() => null)));
// navigation
const origin = new URL(main.url()).origin; const before = main.url(); 
for (const target of [`${origin}@127.0.0.1:${P}/nav`, `${origin.replace('http://', 'http://')}@localhost:${P}/nav2`, `http://127.0.0.1:${P}/nav3`, `${origin}/api/capabilities`]) { await main.evaluate((u) => { location.href = u; }, target).catch(() => {}); await sleep(900); ok(`stays put: ${target.replace(/\d{4,5}/g, 'N')}`, main.url() === before, main.url()); }
await main.evaluate((u) => { window.open(u); }, `http://127.0.0.1:${P}/popup`); await sleep(700);
// previews of a hostile page and of a PDF
const up = async (name, content, target) => main.evaluate(async ([n, c, t]) => { const j = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json(); const f = (await j('/api/upload-text', { filename: n, content: c })).file; const r = await j('/api/convert', { uploadId: f.id, targetFormat: t, outputMode: 'custom', customOutputDir: localStorage.auditDir }); return { file: f, result: r.result, error: r.error }; }, [name, content, target]);
await main.evaluate((d) => { localStorage.auditDir = d; }, path.join(T, 'out'));
const evil = `# Hi\n\n<meta http-equiv="refresh" content="0;url=http://127.0.0.1:${P}/refresh">\n\n<img src="http://127.0.0.1:${P}/img">\n\n<script>parent.morphoDesktop.close()</script>`;
const page = await up('evil.md', evil, 'html'); const pdf = await up('evil.md', evil, 'pdf'); ok('converts to HTML and PDF', page.result && pdf.result, JSON.stringify([page.error, pdf.error, pdf.result?.engineUsed, page.result?.warnings]));
await main.evaluate(([a, b, c]) => { for (const u of [a, b, c]) { const f = document.createElement('iframe'); f.src = u; f.style.cssText = 'width:400px;height:300px'; f.dataset.audit = '1'; if (!u.includes(b)) f.setAttribute('sandbox', 'allow-same-origin'); document.body.append(f); } }, [page.result.previewUrl, pdf.result.previewUrl, `/api/preview/upload/${page.file.id}`]); await sleep(3500);
const frames = main.frames().map((f) => f.url().replace(/\d{4,5}/, 'N')); ok('PDF preview shows', frames.some((u) => u.startsWith('chrome-extension://')) || frames.some((u) => u.includes('/api/preview/output/')), frames.join(' , '));
await main.screenshot({ path: 'audit-main.png' });
ok('no request reached the outside', hits.length === 0, hits.join());
// the packaged app has the code pages for old workbooks
{ const X = createRequire(path.resolve('package.json'))('xlsx'); const b = X.utils.book_new(); X.utils.book_append_sheet(b, X.utils.aoa_to_sheet([['AAAA'], ['BBBB']]), 'S'); const f = X.write(b, { type: 'buffer', bookType: 'biff5' }); Buffer.from('d0d5c3fb', 'hex').copy(f, f.indexOf('AAAA')); Buffer.from('d5c5c8fd', 'hex').copy(f, f.indexOf('BBBB')); f.writeUInt16LE(936, f.indexOf(Buffer.from([0x42, 0, 2, 0])) + 4); const x = path.join(T, 'old.xls'); await fs.writeFile(x, f);
const r = await main.evaluate(async (p) => { const j = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json(); const reg = await j('/api/register-paths', { paths: [p] }); return j('/api/convert', { uploadId: reg.files[0].id, targetFormat: 'json', outputMode: 'custom', customOutputDir: localStorage.auditDir }); }, x); ok('packaged app reads GBK .xls', /姓名[\s\S]*张三/.test(JSON.stringify(r)), JSON.stringify(r).slice(0, 200)); }
// long pictures are encoded in a process of their own that can be ended
{ const sharp = createRequire(path.resolve('package.json'))('sharp'); const big = path.join(T, 'big.jpg'); await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).jpeg({ quality: 95 }).toFile(big);
const r = await main.evaluate(async (p) => { const j = async (u, b) => { const x = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: x.status, ...(await x.json()) }; }; const reg = await j('/api/register-paths', { paths: [p] }); const id = reg.files[0].id; const o = { outputMode: 'custom', customOutputDir: localStorage.auditDir };
const run = j('/api/convert', { uploadId: id, targetFormat: 'avif', jobId: 'job-long-1', ...o }); await new Promise((x) => setTimeout(x, 2500)); const t = Date.now(); const c = await j('/api/cancel/job-long-1', {}); const res = await run; const took = Date.now() - t; const t2 = Date.now(); const done = await j('/api/convert', { uploadId: id, targetFormat: 'webp', options: { quality: 80 }, ...o }); return { c: c.cancelled, status: res.status, took, size: done.result?.outputSize, err: done.error, webpMs: Date.now() - t2 }; }, big);
ok('long picture can be cancelled at once', r.c && r.status === 499 && r.took < 2000, JSON.stringify(r)); ok('long picture finishes', r.size > 0, JSON.stringify(r));
const pipe = await main.evaluate(async (p) => { const j = async (u, b) => { const x = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: x.status, ...(await x.json()) }; }; const reg = await j('/api/register-paths', { paths: [p] }); const run = j('/api/pipelines/run', { uploadIds: [reg.files[0].id], steps: [{ id: 's1', type: 'image-convert', targetFormat: 'avif' }], runId: 'run-long-1' }); await new Promise((x) => setTimeout(x, 2500)); const t = Date.now(); await j('/api/cancel/run-long-1', {}); return [(await run).status, Date.now() - t]; }, big); ok('pipeline can be cancelled', pipe[0] === 499 && pipe[1] < 2000, JSON.stringify(pipe)); }
// overlay
await main.evaluate(() => window.morphoDesktop.testQuickOverlay()); await sleep(2500); const vis = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible())); const text = await overlay.evaluate(() => document.body.innerText.slice(0, 200)); ok('overlay opens and shows targets', vis.every(Boolean) && /PDF|HTML|DOCX/i.test(text), JSON.stringify(vis) + text.replace(/\s+/g, ' ')); await overlay.screenshot({ path: 'audit-overlay.png' });
// a page from elsewhere in the window cannot use the bridge
await app.evaluate(({ BrowserWindow }, u) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('overlay')).loadURL(u), `http://127.0.0.1:${P}/forced`); await sleep(1500);
const stolen = await main.evaluate(async () => { try { return JSON.stringify(await window.morphoDesktop.getInfo()); } catch (e) { return 'refused ' + e.message; } }); ok('foreign page is refused by the bridge', stolen.startsWith('refused'), stolen);
await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); console.log(bad ? `AUDIT ${bad} FAILED` : 'AUDIT ALL OK'); process.exit(bad ? 1 : 0);
