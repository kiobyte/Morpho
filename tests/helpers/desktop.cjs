// Exercise the built main, preload and renderer together. Set every writable location before loading main.
const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { checkInterface } = require('./interface.cjs');

const work = process.argv.at(-1);
for (const key of ['appData', 'userData', 'sessionData', 'documents']) app.setPath(key, work);
delete process.env.MUTABO_DEV_URL;
delete process.env.MUTABO_SMOKE_PING_FILE;
dialog.showErrorBox = (title, reason) => { throw new Error(`${title}: ${reason}`); };

async function check() {
  // Keep the old origin for local storage, even though the engine must actually listen elsewhere.
  let requests = 0;
  const other = http.createServer((_req, res) => {
    requests++;
    res.writeHead(409).end();
  });
  await new Promise((resolve, reject) => other.once('error', reject).listen(38471, '127.0.0.1', resolve));
  let overlay;
  ipcMain.once('mutabo:quick-overlay-ready', (event) => { overlay = event.sender; });
  // Exercise the production menu with real Electron menu items, without touching the user's login settings.
  process.argv.splice(1); // the test script and temporary profile are not files to convert
  Object.defineProperty(app, 'isPackaged', { value: true });
  app.getLoginItemSettings = () => ({ openAtLogin: false });
  require('../../dist-electron/main.js');

  const until = async (label, read) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const result = await read();
      if (result) return result;
      await sleep(50);
    }
    throw new Error(`Timed out waiting for ${label}`);
  };

  const windows = () => BrowserWindow.getAllWindows();
  const main = await until('a visible window', () => windows().find((w) => w.isVisible()));
  const run = (code) => main.webContents.executeJavaScript(code);
  assert.equal(new URL(main.webContents.getURL()).origin, 'http://127.0.0.1:38471');
  assert.equal((await run('window.mutaboDesktop.getQuickSettings()')).shortcut, 'Alt+U');
  assert.equal((await run('window.mutaboDesktop.getInfo()')).defaultOutputDir, path.join(work, 'Mutabo Output'));
  if (process.platform !== 'darwin') {
    const keys = (menu) => menu.items.flatMap(item => item.submenu ? keys(item.submenu) : [item.role, item.accelerator]);
    const shortcuts = keys(Menu.getApplicationMenu()).filter(Boolean);
    assert.ok(shortcuts.includes('Ctrl+0'), 'the production menu should still allow zoom');
    for (const key of shortcuts) assert.doesNotMatch(key, /^(?:reload|forceReload|close|(?:Ctrl|Control|CmdOrCtrl|CommandOrControl)\+(?:r|w))$/i);
  }
  await run('window.mutaboDesktop.updateQuickSettings({ enabled: true })');
  await until('both windows', () => windows().length === 2);
  for (const win of windows()) {
    const web = win.webContents;
    const prefs = web.getLastWebPreferences();
    assert.equal(prefs.contextIsolation, true);
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.sandbox, true);
    assert.equal(web.session.isSpellCheckerEnabled(), false);
    assert.deepEqual(web.session.getSpellCheckerLanguages(), []);
  }
  await until('navigation', () => run('!!document.querySelector("nav button")'));
  await checkFilesFromExplorer(main, work, until, run);
  await checkInterface(main, work, until);
  await run(`[...document.querySelectorAll('nav button')].find(b => /^(Pipelines|流水线)$/.test(b.textContent)).click()`);
  await until('pipeline inputs', () => run('!!document.querySelector("section input[aria-label]")'));
  await run(`[...document.querySelectorAll('button[aria-pressed]')].find(b => /Change picture format|换图片格式/.test(b.textContent)).click()`);
  const number = 'document.querySelector(\'input[type="number"][min="10"]\')';
  await until('file size input', () => run(`!!${number}`));
  // React must leave the initial 7 alone while the user is typing 75 into a field with a minimum of 10.
  const type = (digits) => run(`{
    const input = ${number};
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${digits}');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await type('7');
  assert.equal(await run(`${number}.value`), '7');
  await type('75');
  await run(`${number}.blur()`);
  assert.equal(await run(`${number}.value`), '75');

  const drop = () => run(`{
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['name,age\\nAri,5'], 'orders.csv', { type: 'text/csv' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
  }`);
  const hasFile = () => run('!!document.querySelector(\'section [title="orders.csv"]\')');
  await drop();
  await until('the dropped file in the pipeline', hasFile);
  await run(`[...document.querySelectorAll('section button')].find(b => /^(Clear|清空)$/.test(b.textContent)).click()`);
  await until('an empty list', async () => !(await hasFile()));
  await drop();
  await until('the second drop', hasFile);

  // Hold only the last request. Leaving the page should be blocked exactly for the lifetime of that run.
  const canLeave = () => run("window.dispatchEvent(new Event('beforeunload', { cancelable: true }))");
  assert.equal(await canLeave(), true);
  await run(`{
    const original = window.fetch;
    window.fetch = (url, opts) => url === '/api/pipelines/run'
      ? new Promise(done => window.finishRun = () => done(Response.json({ cancelled: true })))
      : original(url, opts);
    [...document.querySelectorAll('button')].find(b => /^(Run 1 file|跑一遍 1 个文件)$/.test(b.textContent)).click();
  }`);
  await until('the close guard', async () => !(await canLeave()));
  // Ask Electron to close the actual window. Only answer the native modal at its boundary.
  await run('window.mutaboDesktop.updateBackgroundSettings({ keepWatching: false })');
  const ask = dialog.showMessageBoxSync;
  let question;
  dialog.showMessageBoxSync = (...args) => {
    question = args.at(-1);
    return question.cancelId;
  };
  try {
    main.close();
    await until('confirmation on close during a conversion', () => question);
    assert.match(question.message, /Files are still being converted|还有文件正在转换/);
    assert.equal(question.cancelId, 0);
    assert.equal(question.defaultId, 0);
    assert.ok(!main.isDestroyed() && main.isVisible());
    assert.equal(await canLeave(), false);
  } finally {
    dialog.showMessageBoxSync = ask;
  }
  await run('window.finishRun()');
  await until('the close guard to be removed', canLeave);
  await run(`[...document.querySelectorAll('section button')].find(b => /^(Save as mine|存为我的)$/.test(b.textContent)).click()`);
  const remove = '[...document.querySelectorAll("li button[aria-label]")].find(b => /^(Delete |删除「)/.test(b.ariaLabel))';
  await until('a saved pipeline', () => run(`!!${remove}`));
  const savedCount = () => run('fetch("/api/pipelines").then(r => r.json()).then(data => data.pipelines.length)');
  await run(`${remove}.click()`);
  await until('a confirmation', () => run('!!document.querySelector("[role=dialog]")'));
  assert.equal(await savedCount(), 1);
  await run(`[...document.querySelectorAll('[role=dialog] button')].find(b => /^(Delete|删除)$/.test(b.textContent)).click()`);
  await until('confirmed deletion', async () => (await savedCount()) === 0);
  main.setContentSize(1100, 720);
  await until('a wider window', () => run('innerWidth > 980'));
  main.webContents.setZoomLevel(5);
  main.setContentSize(980, 640);
  await until('window controls to fit at high zoom', () => run('innerWidth >= 800'));
  await until('all three window controls to be visible and clickable after zoom', () => run(`(() => {
    const group = [...document.querySelectorAll('header button')].find(b => /^(Minimize|最小化)$/.test(b.ariaLabel))?.parentElement;
    const buttons = [...(group?.querySelectorAll('button') ?? [])];
    return buttons.length === 3 && buttons.every(b => {
      const r = b.getBoundingClientRect();
      return !b.disabled && r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth &&
        r.bottom <= innerHeight && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
  })()`));
  await checkWheel(await until('quick wheel', () => overlay), until, run);
  await run('window.mutaboDesktop.updateQuickSettings({ enabled: false })');
  await run('window.mutaboDesktop.updateBackgroundSettings({ keepWatching: true })');
  const watchDir = path.join(work, 'inbox');
  const outputDir = path.join(work, 'results');
  await fs.mkdir(watchDir);
  await fs.mkdir(outputDir);
  const rule = { name: 'tray', watchDir, outputDir, targetFormat: 'json' };
  const created = await run(`fetch('/api/watch/rules', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(rule)})
  }).then(r => r.json())`);
  assert.ok(created.rule?.enabled, JSON.stringify(created));
  main.close();
  await until('tray mode with the wheel disabled', () => !main.isDestroyed() && !main.isVisible());
  await fs.writeFile(path.join(watchDir, 'late.csv'), 'name,age\nAri,5');
  const result = await until('a file converted while hidden', () => fs.readFile(path.join(outputDir, 'late.json'), 'utf8').catch(() => null));
  assert.match(result, /Ari/);
  assert.equal(requests, 0, 'the unrelated listener received app traffic');
  other.close();
  await fs.writeFile(path.join(work, 'desktop-result'), 'passed');
  app.quit();
}

/** A file from the menu of File Explorer that needs a password, while the window is in the tray and a page inside of it has loaded. */
async function checkFilesFromExplorer(main, work, until, run) {
  assert.equal(await fs.realpath(process.cwd()), await fs.realpath(path.dirname(process.execPath)), 'the folder of a file must not be kept busy');
  await run(`new Promise((done) => {
    const frame = document.createElement('iframe');
    frame.srcdoc = '<p>HTML in a comparison</p>';
    frame.onload = () => { frame.remove(); done(true); };
    document.body.append(frame);
  })`);
  main.hide();
  app.emit('second-instance', {}, [], work, { files: [path.join(work, 'password.pdf')] });
  const field = 'document.querySelector("#password")';
  await until('the file that was opened from outside', () => run(`!!${field}`));
  assert.ok(main.isVisible());
  // Ctrl+Enter tries the password and converts, just like the button that names these keys
  await run(`{
    const field = ${field};
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'open');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await run(`${field}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))`);
  const another = `[...document.querySelectorAll('button')].find(b => /^(Convert another|再转一个)$/.test(b.innerText.trim()))`;
  await until('the converted file', () => run(`!!${another}`));
  await run(`${another}.click()`);
  await until('an empty list', () => run('!document.querySelector("aside h1")'));
}

async function checkWheel(web, until, mainRun) {
  const run = (code) => web.executeJavaScript(code);
  let dismissed = 0;
  ipcMain.on('mutabo:quick-overlay-dismiss', () => dismissed++);
  const files = ['a', 'b'].map((uploadId) => ({
    uploadId, originalName: `${uploadId}.jpg`, sourceFormat: 'jpg', sourceLabel: 'JPG', category: 'image',
  }));
  const group = { uploadIds: ['a', 'b'], targets: [{ id: 'png', category: 'image', label: 'PNG' }], totalTargets: 1 };
  // Keep animation frames running, but control the idle timer without waiting eight real seconds.
  await run(`{
    const schedule = window.setTimeout;
    const cancel = window.clearTimeout;
    const pending = new Map();
    let id = 0;
    window.setTimeout = (fn, ms, ...args) => {
      if (ms < 1000 || !ms) return schedule(fn, ms, ...args);
      pending.set(--id, () => fn(...args));
      return id;
    };
    window.clearTimeout = (id) => pending.delete(id) || cancel(id);
    window.advanceIdle = () => {
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach(fn => fn());
    };
    void 0;
  }`);
  const open = (sessionId) => web.send('mutabo:quick-overlay-data', {
    sessionId, status: 'ready', files, together: group, apart: [group], unusable: 0,
    place: { x: 320, y: 320, hole: 80, outer: 190, from: 0, sweep: 2 * Math.PI, room: 6, around: true, bar: 520, width: 640, height: 640 },
  });
  const menuVisible = () => run('!!document.querySelector("[role=menuitem]")');
  open(1);
  await until('the wheel menu', menuVisible);
  await run('window.advanceIdle()');
  await until('idle dismissal', () => dismissed === 1);
  // We feed the hidden overlay directly, so complete the normal hide handshake here too.
  web.send('mutabo:quick-overlay-data', null);
  await until('the closed menu', async () => !(await menuVisible()));
  open(2);
  await until('the next menu', menuVisible);
  await run(`{
    const menu = document.querySelector('[role=menu]');
    // Exercise a partially opened wheel even when the runner finishes the animation before this test starts.
    menu.style.transform = 'scale(0.65)';
    window.movePointer = (radius) => {
      const { x, y, width, height } = menu.getBoundingClientRect();
      menu.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x + width/2, clientY: y + height/2 * (1 - radius) }));
    };
    void 0;
  }`);
  // Opening under the pointer does not mean "close". Leaving and coming back does.
  await run('window.movePointer(0)');
  const label = () => run('document.querySelector("[role=menu]").textContent');
  await run('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))');
  assert.match(await label(), /2.*JPG/);
  await run('window.movePointer(0.7)');
  await until('pointing at PNG', async () => /JPG.*PNG/.test(await label()));
  await run('window.movePointer(0)');
  await until('returning to the centre', async () => /Close|关闭/.test(await label()));

  // Put a PNG first so even a single worker would expose a redundant conversion.
  files.unshift({ uploadId: 'ready', originalName: 'ready.png', sourceFormat: 'png', sourceLabel: 'PNG', category: 'image' });
  group.uploadIds.unshift('ready');
  web.send('mutabo:quick-overlay-data', null);
  await until('the closed menu', async () => !(await menuVisible()));
  open(3);
  await until('the mixed menu', menuVisible);
  // One file completes while history is paused, one after resuming. Control their
  // order independently of how long the wheel stays open and when the batch ends.
  assert.equal(await mainRun('window.mutaboDesktop.historyPaused(true)'), true);
  const completed = [];
  const onResult = (_event, data) => completed.push(data.files.map(file => file.uploadId));
  ipcMain.on('mutabo:quick-overlay-converted', onResult);
  await run(`{
    window.finish = {};
    window.fetch = (_url, opts) => new Promise(resolve => {
      const { uploadId } = JSON.parse(opts.body);
      window.finish[uploadId] = () => resolve(Response.json({ result: {
        jobId: 'wheel-' + uploadId, outputName: uploadId + '.png', outputFormat: 'png',
        outputCategory: 'image', sourceSize: 12, outputSize: 8, durationMs: 1, previewUrl: '/p',
      } }));
    });
    document.querySelector('[role=menuitem]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }`);
  await until('the two queued wheel files', () => run('Boolean(window.finish.a && window.finish.b)'));
  await run('window.finish.a()');
  await until('the first wheel result', () => completed.length === 1);
  assert.equal(await mainRun('window.mutaboDesktop.historyPaused(false)'), false);
  await run('window.finish.b()');
  const saved = () => mainRun(`JSON.parse(localStorage.getItem('mutabo-history-v2')).records.map(r => r.id)`);
  await until('the unpaused wheel result', async () => (await saved()).includes('wheel-b'));
  assert.deepEqual(completed, [['a'], ['b']]);
  assert.ok(!(await saved()).includes('wheel-a'));
  ipcMain.off('mutabo:quick-overlay-converted', onResult);
  web.send('mutabo:quick-overlay-data', null);
  await until('the completed wheel to close', () => run('!document.querySelector("[role=menu]")'));
  open(4);
  await until('the mixed menu again', menuVisible);
  // The old wheel reports a final pointer leave while it fades out. Its idle timer must not close a busy one.
  await run(`{
    window.calls = [];
    window.uploads = [];
    window.fetch = (url, opts) => {
      window.calls.push(url);
      if (url.startsWith('/api/convert')) window.uploads.push(JSON.parse(opts.body).uploadId);
      return new Promise(() => {});
    };
    const target = document.querySelector('[role=menuitem]');
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
  }`);
  await until('both conversions', () => run('window.calls.filter(url => url.startsWith("/api/convert")).length === 2'));
  await run('window.advanceIdle()');
  // A round trip to the main process lets an earlier dismissal, if any, arrive first.
  await run('window.mutaboDesktop.getQuickSettings()');
  assert.deepEqual(await run('window.uploads.sort()'), ['a', 'b']);
  assert.equal(dismissed, 1);
  await run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await until('explicit dismissal', () => dismissed === 2);
  assert.equal(await run('window.calls.filter(url => url.startsWith("/api/cancel/")).length'), 2);
}

check().catch((err) => {
  console.error(err);
  app.exit(1);
});
