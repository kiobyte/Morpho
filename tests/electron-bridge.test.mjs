import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WindowsExplorerBridge } = require('../dist-electron/explorerBridge.js');

describe('Electron Windows Explorer Bridge IPC', { skip: process.platform !== 'win32' }, () => {
  it('starts resident PowerShell+C# helper and responds to keys-state & inspect', async () => {
    const bridge = new WindowsExplorerBridge();
    try {
      await bridge.start();
      const keys = await bridge.getKeysState([0x12, 0x51]);
      assert.equal(keys.ok, true);
      assert.ok(Array.isArray(keys.down));

      const sel = await bridge.inspectSelection();
      assert.equal(sel.ok, true);
      assert.ok(['explorer', 'desktop', 'none'].includes(sel.source));
    } finally {
      bridge.dispose();
    }
  });
});
