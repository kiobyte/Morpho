// The shortcut of the quick wheel works in every program, so it must not be one that people need there.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isTakenByOthers } from '../dist-server/shared/shortcuts.js';

describe('Shortcuts for the quick wheel', () => {
  it('refuses the keys that every program needs', () => {
    for (const shortcut of ['Ctrl+C', 'Ctrl+V', 'Ctrl+S', 'Alt+F4', 'Alt+Space', 'Ctrl+Space', 'Shift+A']) assert.equal(isTakenByOthers(shortcut), true, shortcut);
  });
  it('accepts the usual one and other combinations', () => {
    for (const shortcut of ['Alt+Q', 'Ctrl+Alt+M', 'Ctrl+Shift+Space', 'Ctrl+Shift+C']) assert.equal(isTakenByOthers(shortcut), false, shortcut);
  });
});
