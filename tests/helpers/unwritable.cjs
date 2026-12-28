const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const work = process.argv.at(-1);
for (const key of ['appData', 'userData', 'sessionData', 'documents']) app.setPath(key, work);
// A directory in place of the probe also denies a write when running as root.
fs.mkdirSync(path.join(work, 'Mutabo', `${process.pid}.tmp`), { recursive: true });
app.requestSingleInstanceLock = () => false;
dialog.showErrorBox = (title, message) => fs.writeFileSync(path.join(work, 'dialog'), `${title}\n${message}`);
require('../../dist-electron/main.js');
