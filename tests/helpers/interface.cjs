// Run against the production renderer through the same controls as the user.
const assert = require('node:assert/strict');
const path = require('node:path');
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
  // Sample actual compositor frames during the resize, before waiting for a settled frame.
  for (const width of [1040, 1000, 980]) {
    main.setContentSize(width, 640);
    const frame = await main.webContents.capturePage();
    assert.ok(!frame.isEmpty());
    const pixels = frame.resize({ width: 16, height: 12 }).toBitmap();
    const light = Array.from({ length: pixels.length / 4 }, (_, i) =>
      Math.min(...pixels.subarray(i * 4, i * 4 + 3)) > 235).filter(Boolean);
    assert.ok(light.length < pixels.length / 8, 'a predominantly white frame during dark-mode resizing');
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

exports.checkInterface = async (main, work, until) => {
  const ui = controls(main, until);
  await checkWebSettings(main, until);
  await checkWindow(main, until, ui);
  await checkImage(main, work, ui);
  await checkHistoryAudio(main, work, ui);
};
