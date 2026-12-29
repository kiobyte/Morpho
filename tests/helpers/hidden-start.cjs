// Started at login, without a window. Before it is ready, somebody converts a file from the menu of File Explorer.
const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const work = process.argv.at(-1);
for (const key of ['appData', 'userData', 'sessionData', 'documents']) app.setPath(key, work);
delete process.env.MUTABO_DEV_URL;
dialog.showErrorBox = (title, reason) => { throw new Error(`${title}: ${reason}`); };
process.argv.splice(1, Infinity, '--hidden');
Object.defineProperty(app, 'isPackaged', { value: true });
app.getLoginItemSettings = () => ({ openAtLogin: false });
require('../../dist-electron/main.js');

async function check() {
  await app.whenReady();
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  app.emit('second-instance', {}, [], work, { files: [path.join(work, 'orders.csv')] });
  const deadline = Date.now() + 60_000;
  const isThere = async () => {
    const main = BrowserWindow.getAllWindows()[0];
    return main?.isVisible() && main.webContents.executeJavaScript('!!document.querySelector("aside h1")');
  };
  while (!(await isThere())) {
    assert.ok(Date.now() < deadline, 'the file is not in a visible window');
    await sleep(100);
  }
  await fs.writeFile(path.join(work, 'desktop-result'), 'passed');
  app.exit(0);
}

check().catch((err) => {
  console.error(err);
  app.exit(1);
});
