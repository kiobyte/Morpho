import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { leastSize, placeWindow, readWindowState } = createRequire(import.meta.url)('../dist-electron/windowPlacement.js');

const LARGE = { x: 0, y: 0, width: 1920, height: 1032 };
const RIGHT = { x: 1920, y: 0, width: 1280, height: 984 };
/** 1366 x 768 pixels at 150%, less the taskbar. */
const LAPTOP = { x: 0, y: 0, width: 911, height: 464 };

describe('Place of the main window', () => {
  it('opens in its usual size, or as large as the screen allows', () => {
    assert.deepEqual(placeWindow({}, LARGE, [LARGE]), { bounds: { width: 1340, height: 840 }, maximized: false });
    assert.deepEqual(placeWindow({}, LAPTOP, [LAPTOP]).bounds, { width: 911, height: 464 });
    assert.deepEqual(leastSize([LARGE]), [980, 640]);
    assert.deepEqual(leastSize([LARGE, LAPTOP]), [911, 464]);
  });

  it('comes back where it was, and stays within the screen', () => {
    const last = { x: 2000, y: 40, width: 1100, height: 700 };
    assert.deepEqual(placeWindow({ ...last, maximized: true }, LARGE, [LARGE, RIGHT]), { bounds: last, maximized: true });
    assert.deepEqual(placeWindow({ ...last, x: 2600, y: 600 }, LARGE, [LARGE, RIGHT]).bounds, { ...last, x: 2100, y: 284 });
  });

  it('comes back in the middle when its screen is gone', () => {
    assert.deepEqual(placeWindow({ x: 2000, y: 40, width: 1100, height: 700 }, LARGE, [LARGE]).bounds, { width: 1100, height: 700 });
  });

  it('ignores a damaged file', () => {
    for (const text of [null, '', '{', 'null', '[]', '{"x":"1","width":null}']) assert.deepEqual(readWindowState(text), {});
    assert.deepEqual(readWindowState('{"x":-8,"y":0,"zoom":0.5,"maximized":true,"other":1}'), { x: -8, y: 0, zoom: 0.5, maximized: true });
  });
});
