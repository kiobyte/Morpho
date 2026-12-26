// How much memory stays behind for each picture, in the app's own surroundings: the engine in Electron's main process, a window with a page.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const os = require('os'); const path = require('path'); const { pathToFileURL } = require('url');
const root = process.env.MEM_ROOT || path.resolve(__dirname, '..');
const log = (...a) => fs.writeSync(1, a.join(' ') + '\n');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mem-profile-')));
app.whenReady().then(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
  const mod = await import(pathToFileURL(path.join(root, 'dist-server/server/createApp.js')).href);
  const { url } = await mod.startMutaboServer({ projectRoot: root, port: 0, serveDist: true, userDataDir: path.join(work, 'data'), defaultOutputDir: path.join(work, 'out') });
  const win = new BrowserWindow({ width: 1200, height: 800, show: true }); await win.loadURL(url);
  const sharp = require(path.join(root, 'node_modules/sharp')); const files = [];
  for (let i = 0; i < 40; i++) { const f = path.join(work, `p${i}.jpg`); await sharp({ create: { width: 900, height: 700, channels: 3, background: '#345', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg().toFile(f); files.push(f); }
  const J = async (u, b) => (await fetch(url + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
  const each = async (list, n, f) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) await f(list[i++]); })); };
  const main = () => Math.round(process.memoryUsage().rss / 1048576); const page = () => Math.round((app.getAppMetrics().find((m) => m.type === 'Tab')?.memory.workingSetSize ?? 0) / 1024);
  log(process.platform, 'electron', process.versions.electron, 'start: main', main(), 'MB, page', page(), 'MB');
  const kinds = {
    'only added': async () => 0,
    'preview made': async (u) => (await fetch(`${url}/api/picture/upload/${u.id}`)).arrayBuffer(),
    'converted': async (u) => J('/api/convert', { uploadId: u.id, targetFormat: 'webp' }),
    'shown in the page': async (u) => win.webContents.executeJavaScript(`new Promise((done) => { const i = new Image(); i.onload = i.onerror = () => { document.body.append(i); requestAnimationFrame(() => setTimeout(() => { i.remove(); done(1); }, 30)); }; i.src = '/api/picture/upload/${u.id}'; })`),
  };
  for (const [name, act] of Object.entries(kinds)) {
    const steps = []; const p0 = page();
    for (let round = 0; round < 6; round++) { const { files: up } = await J('/api/register-paths', { paths: files }); await each(up, 3, act); steps.push(main()); }
    log(`${name}: main after each 40: ${steps.join(' ')} MB = ${(((steps[5] - steps[1]) / 160) * 1024).toFixed(0)} KB for each after the first 80; page ${p0} -> ${page()} MB`);
  }
  global.gc?.(); await new Promise((r) => setTimeout(r, 5000)); log('5 s later: main', main(), 'MB, page', page(), 'MB');
  app.exit(0);
}).catch((e) => { log('ERR', e.stack); app.exit(1); });
