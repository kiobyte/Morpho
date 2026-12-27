// The Store uses a manifest and a packaged COM server for its menu. Only the NSIS install writes a registry verb.
const { build } = require('../package.json');
module.exports = {
  ...build,
  files: [...build.files, '!dist-electron/installedMenu.js'],
  toolsets: { ...build.toolsets, winCodeSign: '1.1.0' },
};
