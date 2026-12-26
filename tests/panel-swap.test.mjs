// What is on the right changes with the chosen file. However quickly one goes on and back, the panel must be there in the end.
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

// The small DOM that Turndown brings along: enough for React and Motion, no browser needed
const { createWindow } = createRequire(createRequire(import.meta.url).resolve('turndown'))('@mixmark-io/domino');

describe('Swap', () => {
  let vite;
  let Swap;
  let React;
  let createRoot;
  let root;
  let place;
  let now = 0;
  let frames = [];
  const realNow = performance.now;

  /** Lets time pass, frame by frame; nothing waits for a real clock. */
  const pass = async (ms) => {
    for (const end = now + ms; now < end; ) {
      now += 10;
      for (const frame of frames.splice(0)) frame(now);
      await new Promise((done) => setImmediate(done));
    }
  };
  const show = async (id) => {
    const { flushSync } = await import('react-dom');
    flushSync(() => root.render(React.createElement(Swap, { id, block: true }, id)));
  };
  const panels = () => [...place.firstChild.childNodes].map((panel) => [panel.textContent, panel.style.opacity]);

  before(async () => {
    const window = createWindow('<!doctype html><div id="place"></div>');
    window.requestAnimationFrame = (frame) => frames.push(frame);
    window.cancelAnimationFrame = () => {};
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    globalThis.window = window;
    for (const name of ['document', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) globalThis[name] ??= window[name];
    performance.now = () => now;
    vite = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
    React = await import('react');
    ({ Swap } = await vite.ssrLoadModule('/src/ui/motion.tsx'));
    place = window.document.getElementById('place');
    ({ createRoot } = await import('react-dom/client'));
  });
  beforeEach(() => (root = createRoot(place)));
  afterEach(() => root.unmount());
  after(async () => {
    performance.now = realNow;
    await vite.close();
  });

  it('is there at once in the beginning, and what comes next fades in', async () => {
    await show('a');
    assert.deepEqual(panels(), [['a', '1']]);
    await pass(500);
    await show('b');
    assert.equal(new Map(panels()).get('b'), '0');
    await pass(1000);
    assert.deepEqual(panels(), [['b', '1']]);
  });

  for (const gap of [20, 50, 80, 110, 200]) {
    it(`shows the first one again after going there and back, ${gap} ms each`, async () => {
      await show('a');
      await pass(500);
      // It may have gone by then while others are still going
      for (const id of ['b', 'c', 'b', 'a']) {
        await show(id);
        await pass(gap);
      }
      await pass(1000);
      assert.deepEqual(panels(), [['a', '1']]);
    });
  }
});
