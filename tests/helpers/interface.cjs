// Run against the production renderer through the same controls as the user.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { BrowserWindow } = require('electron');

function controls(win, until) {
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const find = (pattern, scope = 'button') =>
    `[...document.querySelectorAll('${scope}')].find(b => b.offsetWidth && ${pattern}.test(b.ariaLabel || b.innerText.trim()))`;
  const wait = (what, expression) => until(what, () => run(`Boolean(${expression})`));
  const click = async (pattern, scope) => {
    const button = find(pattern, scope);
    await wait(String(pattern), `${button} && !${button}.disabled`);
    await run(`${button}.click()`);
  };
  const frames = () => run('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))');
  // Motion keeps the outgoing layer mounted briefly. Measure the new layer only after it settles.
  const settled = async (selector) => {
    await wait(selector, `document.querySelector('${selector}')`);
    await frames();
    await wait(`${selector} to settle`, `(() => {
      const layers = document.querySelectorAll('${selector}');
      return layers.length === 1 && Number(getComputedStyle(layers[0]).opacity) === 1 &&
        !layers[0].getAnimations().some(a => a.playState === 'running');
    })()`);
  };
  return { run, find, wait, click, frames, settled };
}

async function checkWebSettings(main, until) {
  // Same page, but no preload and no desktop API.
  const web = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
  try {
    await web.loadURL(main.webContents.getURL());
    const { run, click, wait } = controls(web, until);
    assert.equal(await run('Boolean(window.mutaboDesktop)'), false);
    await click(/^(Settings|设置)$/);
    await click(/^(Quick wheel|快转盘)$/, 'nav button');
    const toggle = `document.querySelector('section [role=switch]')`;
    await wait('quick wheel switch in web mode', toggle);
    assert.deepEqual(await run(`[${toggle}.disabled, ${toggle}.getAttribute("aria-checked")]`), [true, 'false']);
    assert.doesNotMatch(await run('document.body.innerText'), /Another program uses|被别的程序占用|Background and menu|后台和右键菜单/);
  } finally {
    web.destroy();
  }
}

async function checkWindow(main, until, ui) {
  const { run, wait, click, frames } = ui;
  const theme = `document.querySelector('meta[name=theme-color]').content`;
  const matchesWindow = async (dark) => {
    const color = await run(theme);
    const channels = color.match(/[a-f0-9]{2}/gi).map(hex => parseInt(hex, 16));
    return (dark ? Math.max(...channels) < 50 : Math.min(...channels) > 200)
      && main.getBackgroundColor().toLowerCase() === color.toLowerCase();
  };
  await click(/^(History|历史记录|记录)$/, 'nav button');
  await wait('theme switch', ui.find(/Switch to (light|dark)|切换到|换成/));
  if (await run('document.documentElement.classList.contains("dark")')) await click(/Switch to light|浅色/);
  await until('light window background', () => matchesWindow(false));
  await click(/Switch to dark|深色/);
  await until('dark window background', () => matchesWindow(true));
  const hasFrameAbove = async (brightness) => {
    const frame = await main.webContents.capturePage();
    assert.ok(!frame.isEmpty());
    const pixels = frame.resize({ width: 16, height: 12 }).toBitmap();
    const light = Array.from({ length: pixels.length / 4 }, (_, i) =>
      Math.min(...pixels.subarray(i * 4, i * 4 + 3)) > brightness).filter(Boolean);
    return light.length >= pixels.length / 8;
  };
  // The page fades into its new colours, and the window already has them before that is on the screen.
  await until('the first dark frame', async () => !(await hasFrameAbove(80)));
  // Sample actual compositor frames during the resize, before waiting for a settled frame.
  for (const width of [1040, 1000, 980]) {
    main.setContentSize(width, 640);
    assert.ok(!(await hasFrameAbove(235)), 'a predominantly white frame during dark-mode resizing');
    assert.ok(await matchesWindow(true));
  }
  await frames();
  assert.ok(await matchesWindow(true), 'resizing should preserve the dark window edge');
}

// Composite the computed text and control colors on white, the brightest possible input image.
// A one-pixel canvas also handles color-mix() and alpha without parsing CSS strings.
function contrast(button) {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, 1, 1);
  const layers = [];
  for (let el = button; el && el !== document.body; el = el.parentElement) layers.unshift(getComputedStyle(el).backgroundColor);
  const luminance = () => {
    const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map(byte => {
      const c = byte / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  };
  for (const color of layers) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  }
  const bg = luminance();
  ctx.fillStyle = getComputedStyle(button).color;
  ctx.fillRect(0, 0, 1, 1);
  const fg = luminance();
  return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
}

async function checkImage(main, work, ui) {
  const { run, wait, find, settled, click } = ui;
  const load = (...files) => main.webContents.send('mutabo:load-native-paths', files.map(file => path.join(work, file)));
  const action = `document.querySelector('button[title="Ctrl+Enter"]')`;
  const all = /^All \d+|^全部 \d+/;
  const again = /^(Another format|换个格式再转)$/;
  const ratio = async (pattern, min) => {
    const actual = await run(`(${contrast})(${find(pattern)})`);
    assert.ok(actual >= min, `${pattern} on white: ${actual.toFixed(2)}:1, need ${min}:1`);
  };
  const filename = 'a-long-file-name-on-a-narrow-screen.png';
  const existing = path.join(work, filename.replace('.png', '.webp'));
  await fs.writeFile(existing, 'original');
  load(filename);
  await wait('conversion controls', action);
  load('missing-file.png');
  await settled('[role=status] .toast');
  const layout = await run(`(() => {
    const name = document.querySelector('aside h1');
    const box = name.getBoundingClientRect();
    const toast = document.querySelector('[role=status] .toast').getBoundingClientRect();
    const action = ${action}.getBoundingClientRect();
    return [name.innerText, name.title, box.width, box.height, parseFloat(getComputedStyle(name).lineHeight),
      toast.bottom <= action.top || toast.top >= action.bottom, action.bottom <= innerHeight];
  })()`);
  const [label, title, width, height, line, clear, visible] = layout;
  assert.equal(label, filename);
  assert.ok(title.endsWith(filename) && width >= 120 && height >= line - 1, JSON.stringify(layout));
  assert.ok(clear && visible, 'notification covers the action or the action is off-screen');
  await click(/^(Close|关闭)$/, '[role=status] .toast button');
  await wait('the first notification to close', '!document.querySelector("[role=status] .toast")');
  await ratio(/^(Settings|设置)$/, 3);
  await ratio(all, 4.5);
  const choose = async (format) => {
    await click(all);
    await wait('format menu', 'document.querySelector("[role=dialog] button")');
    await settled('[role=dialog]');
    const bounds = await run(`(() => {
      const el = document.querySelector('[role=dialog]');
      const r = el.getBoundingClientRect();
      return [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom, el.clientWidth - el.scrollWidth];
    })()`);
    assert.ok(bounds.every(n => n >= -1), `clipped menu: ${bounds}`);
    await click(new RegExp(`^${format}$`), '[role=dialog] button');
    await wait(`switch to ${format}`, `!document.querySelector('[role=dialog]') && ${action}?.innerText.includes('${format}') && !${action}.disabled`);
  };
  await choose('JPG');
  await run(`${action}.click()`);
  await wait('first conversion', find(again));
  await wait('the result to replace the progress screen', `document.querySelectorAll('section [data-land]').length === 1 &&
    document.querySelector('section [data-land=done] p[title$=".jpg"]')`);
  assert.ok(await run(`document.querySelector('section [data-land=done] p[title$=".jpg"]').clientWidth >= 120`));
  load('missing-result.png');
  await settled('[role=status] .toast');
  const { toast, buttons } = await run(`(() => {
    const toast = document.querySelector('[role=status] .toast').getBoundingClientRect();
    const buttons = [...document.querySelectorAll('section [data-land=done] button')].map(b =>
      ({ label: b.ariaLabel || b.innerText, box: b.getBoundingClientRect().toJSON() }));
    return { toast: toast.toJSON(), buttons };
  })()`);
  assert.ok(buttons.length > 0);
  for (const { label, box } of buttons) {
    assert.ok(toast.bottom <= box.top || toast.top >= box.bottom || toast.right <= box.left || toast.left >= box.right,
      `notification obscures "${label}": ${JSON.stringify({ toast, box })}`);
  }
  await ratio(again, 4.5);
  await click(again);
  await choose('WEBP');
  await run(`${action}.click()`);
  await wait('a new result after changing format', `document.querySelector('section')?.innerText.toLowerCase().includes('.webp')`);
  await click(/^(Convert another|再转一个|再转一批)$/);
  await wait('an empty queue', '!document.querySelector("aside h1")');
  assert.equal(await fs.readFile(existing, 'utf8'), 'original');
}

async function checkHistoryAudio(main, work, ui) {
  const { run, click, wait, find } = ui;
  main.webContents.send('mutabo:load-native-paths', [path.join(work, 'song.wav')]);
  const action = `document.querySelector('button[title="Ctrl+Enter"]')`;
  await wait('an audio target', `${action}?.innerText.includes('MP3') && !${action}.disabled`);
  await run(`${action}.click()`);
  await wait('converted audio', find(/^(Another format|换个格式再转)$/));
  await click(/^(History|历史记录|记录)$/, 'nav button');
  await wait('the audio history entry', `document.querySelector('[role=checkbox][aria-label$="song.mp3"]')`);
  assert.ok(await run(`document.querySelector('li p[title$=".webp"]').clientWidth >= 120`), 'the history row squeezes out the file name');
  const numbered = 'a-long-file-name-on-a-narrow-screen (1).webp';
  const filterHistory = (query) => run(`{
    const input = document.querySelector('section input[aria-label]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await filterHistory(numbered);
  await wait('search by the saved name', `!document.querySelector('[role=checkbox][aria-label$="song.mp3"]')`);
  assert.equal(await run(`document.querySelector('li p[title$=".webp"]')?.innerText`), numbered);
  assert.ok(await run(`!!document.querySelector('[role=checkbox][aria-label$="${numbered}"]')`));
  await filterHistory('');
  await wait('clear the history filter', `document.querySelector('[role=checkbox][aria-label$="song.mp3"]')`);

  // Observe real decoding contexts, excluding the separate, long-lived one for interface sounds.
  await run(`{
    window.previews = new Set();
    const original = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = function (...args) {
      window.previews.add(this);
      return original.apply(this, args);
    };
    window.restoreDecode = () => { AudioContext.prototype.decodeAudioData = original; };
    void 0;
  }`);
  for (let i = 0; i < 2; i++) {
    const entry = `document.querySelector('[role=checkbox][aria-label$="song.mp3"]').parentElement`;
    const compare = `[...${entry}.querySelectorAll('button')].find(b => /^(Compare|对比)$/.test(b.ariaLabel))`;
    await wait('history Compare button', compare);
    await run(`${compare}.click()`);
    await click(/^(Play|播放)$/, '[role=dialog] button');
    // A history entry can be tuned only while the original is still in the live queue.
    const tune = find(/^(Even out the loudness|音量拉平)$/, '[role=dialog] [role=switch]');
    assert.equal(await run(`Boolean(${tune})`), i === 0, 'a snapshot must not offer a dead re-encode control');
    await wait('playback', find(/^(Pause|暂停)$/, '[role=dialog] button'));
    const original = `[...document.querySelectorAll('[role=dialog] [role=radio]')].find(b => b.textContent.includes('WAV'))`;
    await run(`${original}.click()`);
    await wait('switch to the original audio', `${original}.getAttribute('aria-checked') === 'true'`);
    await click(/^(Spectrum|频谱)$/, '[role=dialog] [role=radio]');
    await wait('spectrum view', `${find(/^(Spectrum|频谱)$/, '[role=dialog] [role=radio]')}.getAttribute('aria-checked') === 'true'`);
    assert.equal(await run('Array.from(previews).filter(ctx => ctx.state !== "closed").length'), 1);
    if (i === 0) {
      // Observe the real re-encode and response. A local toggle alone is insufficient.
      await run(`{
        const original = window.fetch;
        window.fetch = async (...args) => {
          const response = await original(...args);
          if (args[0] === '/api/convert') {
            window.retuned = { request: JSON.parse(args[1].body), response: await response.clone().json() };
          }
          return response;
        };
        window.restoreFetch = () => { window.fetch = original; };
        void 0;
      }`);
      const wasOn = await run(`${tune}.getAttribute('aria-checked') === 'true'`);
      await run(`${tune}.click()`);
      await wait('a new encoding with the selected loudness setting', 'window.retuned');
      const { request, response } = await run('window.retuned');
      assert.equal(request.options.normalizeAudio, !wasOn);
      assert.ok(response.jobId && response.jobId === request.jobId, JSON.stringify(response));
      await wait('the applied loudness setting', `${tune}?.getAttribute('aria-checked') === '${!wasOn}' && !${tune}.disabled`);
      await run('window.restoreFetch()');
      const encoded = await run(`fetch('/api/preview/output/' + window.retuned.response.jobId).then(async r =>
        ({ ok: r.ok, type: r.headers.get('Content-Type'), size: (await r.arrayBuffer()).byteLength }))`);
      assert.ok(encoded.ok && encoded.size > 0, JSON.stringify(encoded));
      assert.match(encoded.type, /^audio\//);
    }
    await click(/^(Close|关闭)$/, '[role=dialog] button');
    await wait('audio dialog to close', '!document.querySelector("[role=dialog]")');
    await wait('all preview contexts to close', 'Array.from(previews).every(ctx => ctx.state === "closed")');
    if (i === 0) {
      await click(/^(Convert|转换)/, 'nav button');
      await click(/^(Convert another|再转一个)$/);
      await click(/^(History|历史记录|记录)$/, 'nav button');
      await wait('history after clearing the queue', `document.querySelector('[role=checkbox][aria-label$="song.mp3"]')`);
    }
  }
  await run('window.restoreDecode()');
}

async function checkHistoryPrivacy(main, { run, click, wait, find }) {
  const key = 'mutabo-history-v2';
  const stored = `localStorage.getItem('${key}')`;
  const before = await run(stored);
  assert.ok(JSON.parse(before).records.length > 0);
  const basic = /^(File information only|仅保存文件信息)$/;
  const pause = /^(Pause history for this session|本次不记录)$/;
  const switchFor = (label) => find(label, '[role=switch]');
  await click(/^(Settings|设置)$/);
  await wait('privacy controls', switchFor(basic));
  await run(`{
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, data) {
      if (key === '${key}') throw new DOMException('full', 'QuotaExceededError');
      return write.call(this, key, data);
    };
    window.restoreStorage = () => { Storage.prototype.setItem = write; };
    void 0;
  }`);
  const confirm = async () => {
    await click(basic, '[role=switch]');
    await click(/^(Keep file information only|仅保存文件信息)$/, '[role=dialog] button');
    await wait('closing privacy dialog', '!document.querySelector("[role=dialog]")');
  };
  await confirm();
  await wait('visible storage error', `/quota|空间不足/i.test(document.querySelector('[role=alert]')?.textContent)`);
  assert.equal(await run(stored), before);
  assert.equal(await run(`${switchFor(basic)}.ariaChecked`), 'false');
  assert.equal(await run(`${switchFor(pause)}.ariaChecked`), 'true');
  await run('window.restoreStorage()');
  await confirm();
  await wait('atomic policy change', `JSON.parse(${stored}).metadataOnly && !document.querySelector('[role=alert]')`);
  // Restart just the renderer. The app session and the automatic pause after a failed policy write continue.
  const reload = async () => {
    const loaded = new Promise(resolve => main.webContents.once('did-finish-load', resolve));
    main.webContents.reload();
    await loaded;
    await click(/^(Settings|设置)$/);
    await wait('pause control after reload', switchFor(pause));
  };
  await reload();
  assert.equal(await run(`${switchFor(pause)}.ariaChecked`), 'true');
  await click(pause, '[role=switch]');
  await wait('resuming history', `${switchFor(pause)}.ariaChecked === 'false'`);
  await reload();
  assert.equal(await run(`${switchFor(pause)}.ariaChecked`), 'false');
  await run(`{
    const original = window.fetch;
    window.fetch = (url, opts) => url === '/api/results/check'
      ? Promise.resolve(Response.json({error: 'status unavailable'}, {status: 503})) : original(url, opts);
    window.restoreCheck = () => { window.fetch = original; };
    void 0;
  }`);
  await click(/^(History|记录)$/, 'nav button');
  await wait('file status error', `document.querySelector('[role=alert]')?.innerText.includes('status unavailable')`);
  assert.equal(await run('document.querySelectorAll("li [role=checkbox]:enabled").length'), 0);
  await run('window.restoreCheck()');
  await click(/^(Retry|重试)$/, '[role=alert] button');
  await wait('verified files', 'document.querySelector("li [role=checkbox]:enabled")');
}

async function checkWatchReview(work, { run, click, wait }) {
  const watchDir = path.join(work, 'watch-review');
  await fs.mkdir(watchDir);
  await fs.copyFile(path.join(work, 'a-long-file-name-on-a-narrow-screen.png'), path.join(watchDir, 'bitmap.png'));
  await fs.writeFile(path.join(watchDir, 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
  const rule = { name: 'review', watchDir, targetFormat: 'svg', enabled: false };
  const created = await run(`fetch('/api/watch/rules', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(rule)})
  }).then(r => r.json())`);
  assert.ok(created.rule, JSON.stringify(created));
  const url = '/api/watch/rules/' + created.rule.id;
  const scanned = await run(`fetch('${url}/scan', { method: 'POST' }).then(r => r.json())`);
  assert.equal(scanned.events.filter((e) => e.status === 'done').length, 2);
  await click(/^(Watch|监控)$/, 'nav button');
  const recent = `document.querySelector('aside ul')?.innerText`;
  await wait('both watch completions', `${recent}?.includes('bitmap.png') && ${recent}?.includes('drawing.svg')`);
  assert.match(await run(recent), /内嵌 PNG|embeds a PNG/);
  await run(`document.querySelector('aside input[type=checkbox]').click()`);
  await wait('only the completion with warnings', `!${recent}?.includes('drawing.svg') && ${recent}?.includes('bitmap.png')`);
  assert.ok(await run(`fetch('${url}', { method: 'DELETE' }).then(r => r.ok)`));
}

exports.checkInterface = async (main, work, until) => {
  const ui = controls(main, until);
  await checkWebSettings(main, until);
  await checkWindow(main, until, ui);
  await checkImage(main, work, ui);
  await checkHistoryAudio(main, work, ui);
  await checkHistoryPrivacy(main, ui);
  await checkWatchReview(work, ui);
};
