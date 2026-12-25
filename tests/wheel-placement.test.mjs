// The wheel lies around the selected files, whatever they are and wherever they are on the screen.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { placeWheel } = createRequire(import.meta.url)('../dist-electron/wheelPlacement.js');
const SCREEN = { x: 0, y: 0, width: 1920, height: 1040 };
const icon = (x, y) => ({ x, y, width: 108, height: 120 });
const row = (y) => ({ x: 300, y, width: 1400, height: 28 });

/** Where the targets are on the screen, laid out as the wheel does it. */
function targets({ window, place }, n) {
  const whole = place.sweep > Math.PI * 2 - 0.02;
  const orbit = (place.hole + place.outer) / 2;
  const slice = whole ? (Math.PI * 2) / n : Math.min(place.sweep / Math.max(1, n - 1), 112 / orbit);
  const start = whole ? 0 : place.from + (place.sweep - slice * (n - 1)) / 2;
  return Array.from({ length: n }, (_, i) => [window.x + place.x + Math.sin(start + i * slice) * orbit, window.y + place.y - Math.cos(start + i * slice) * orbit]);
}
const inside = ([x, y], area) => x >= area.x && y >= area.y && x <= area.x + area.width && y <= area.y + area.height;

describe('Placement of the wheel', () => {
  it('has the selected file in the middle', () => {
    const { window, place } = placeWheel([icon(900, 400)], { x: 10, y: 10 }, SCREEN);
    assert.deepEqual([window.x + place.x, window.y + place.y], [954, 460]);
    assert.ok(place.around && place.hole >= 60, 'the file can be seen');
    assert.ok(place.room >= 8);
  });

  it('goes around several files, but only as far as it does not show others', () => {
    const near = placeWheel([icon(800, 400), icon(916, 400)], { x: 830, y: 450 }, SCREEN);
    assert.equal(near.window.x + near.place.x, 912);
    const apart = placeWheel([icon(200, 100), icon(1700, 800)], { x: 1750, y: 850 }, SCREEN);
    assert.deepEqual([apart.window.x + apart.place.x, apart.window.y + apart.place.y], [1754, 860], 'the one at the pointer');
  });

  it('stands at the name in a list, not in the middle of a line that is as wide as the window', () => {
    const { window, place } = placeWheel([row(500)], { x: 1500, y: 510 }, SCREEN);
    assert.equal(window.x + place.x, 415);
  });

  it('keeps every target on the screen, also in the corners and on small and further screens', () => {
    const second = { x: -1366, y: 200, width: 1366, height: 728 };
    for (const area of [SCREEN, { x: 0, y: 0, width: 1093, height: 575 }, second]) {
      for (const fx of [0, 0.2, 0.5, 0.8, 1]) {
        for (const fy of [0, 0.3, 0.5, 0.7, 1]) {
          for (const file of [icon(0, 0), { x: 0, y: 0, width: 600, height: 28 }]) {
            const box = { ...file, x: area.x + fx * (area.width - file.width), y: area.y + fy * (area.height - file.height) };
            const at = placeWheel([box], { x: box.x + 9, y: box.y + 9 }, area);
            const where = JSON.stringify([area, fx, fy, file.width]);
            const n = Math.min(8, at.place.room);
            assert.ok(n >= 5, `${n} targets at ${where}`);
            for (const target of targets(at, n)) assert.ok(inside(target, at.window) && inside(target, area), `${target} at ${where}`);
            assert.ok(inside([at.window.x, at.window.y], area) && at.window.x + at.window.width <= area.x + area.width && at.window.y + at.window.height <= area.y + area.height, where);
            assert.ok(at.place.bar >= 0 && at.place.bar + 46 <= at.window.height, `bar at ${where}`);
          }
        }
      }
    }
  });

  it('stands at the pointer, away from the edge, if it is not known where the files are', () => {
    const { window, place } = placeWheel([], { x: 5, y: 5 }, SCREEN);
    assert.equal(place.around, false);
    assert.ok(place.sweep > 6.28 && place.x >= place.outer && place.y >= place.outer && window.x === 0);
  });
});
