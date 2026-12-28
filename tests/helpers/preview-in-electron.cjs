// Exercise the built interface in Chromium, including the layout that a simulated DOM cannot measure.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

const [work, url] = process.argv.slice(-2);
app.setPath('userData', path.join(work, 'user-data'));
app.disableHardwareAcceleration();

async function preview() {
  const waitFor = async (selector) => {
    for (let i = 0; i < 300; i++) {
      const el = document.querySelector(selector);
      if (el) return el;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Not found: ' + selector);
  };
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  await waitFor('main button');
  await frame();
  const transfer = new DataTransfer();
  transfer.items.add(new File(['hello'], 'long-filename-'.repeat(13) + '.txt', { type: 'text/plain' }));
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, cancelable: true }));
  const opener = await waitFor('aside button[aria-haspopup="dialog"]');
  opener.focus();
  opener.click();
  const dialog = await waitFor('[role="dialog"]');
  await document.fonts.ready;
  await frame();
  const backdrop = dialog.parentElement;
  const overflow = backdrop.scrollWidth - backdrop.clientWidth;
  const key = (key, ctrlKey = false, shiftKey = false) => document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key, ctrlKey, shiftKey, bubbles: true, cancelable: true })
  );
  // Clicking the title or padding focuses the dialog itself. Shift+Tab must go to its last control.
  dialog.focus();
  const canFocus = document.activeElement === dialog;
  const wrapped = !key('Tab', false, true) && dialog.contains(document.activeElement) && document.activeElement !== dialog;
  key('k', true);
  await frame();
  const inside = dialog.contains(document.activeElement);
  const hiddenSearch = !!document.querySelector('[role="combobox"]');
  key('Enter');
  key('Escape');
  await frame();
  return { overflow, canFocus, wrapped, inside, hiddenSearch, restored: document.activeElement === opener };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 980, height: 640, useContentSize: true, show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadURL(url);
  const result = await win.webContents.executeJavaScript('(' + preview.toString() + ')()');
  await fs.writeFile(path.join(work, 'report.json'), JSON.stringify(result));
  app.quit();
}).catch(async (error) => {
  await fs.writeFile(path.join(work, 'report.json'), JSON.stringify({ error: String(error) }));
  app.exit(1);
});
