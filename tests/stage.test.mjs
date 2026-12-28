// What the wing costs: with a graphics card it breathes, without one it is only drawn when something has to move.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';

const [WIDTH, HEIGHT] = [1000, 600];

/** A window without a browser, with a clock of its own. `webgl` is who draws: a graphics card, the processor, or nobody. */
async function openWindow(webgl, calm = false) {
  let now = 0;
  let next = null;
  let timers = [];
  let cost = 0;
  const draws = [];
  const listeners = {};
  const root = { dataset: {}, classList: { contains: () => false }, addEventListener: () => {}, removeEventListener: () => {} };
  const canvas = () => {
    const el = { style: {}, addEventListener: () => {}, remove: () => {} };
    // Whatever is not named here exists and does nothing
    const context = (known) => new Proxy(known, { get: (all, name) => all[name] ?? (/^[A-Z0-9_]+$/.test(String(name)) ? 1 : () => ({})), set: () => true });
    const draw = () => {
      draws.push(el.width);
      now += cost;
    };
    el.getContext = (kind, wanted) => {
      if (kind === '2d') return context({ createRadialGradient: () => (draw(), { addColorStop: () => {} }) });
      if (webgl === 'none' || (webgl === 'processor' && wanted?.failIfMajorPerformanceCaveat)) return null;
      return context({ drawElementsInstanced: draw, getAttribLocation: () => 0 });
    };
    return el;
  };
  const setTimeout = (call, ms = 0) => timers.push({ call, at: now + ms });
  Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true, writable: true });
  Object.assign(globalThis, {
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: calm }), addEventListener: (name, heard) => (listeners[name] = heard), removeEventListener: () => {}, setTimeout },
    document: { documentElement: root, createElement: canvas, hasFocus: () => true },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (frame) => ((next = frame), 1),
    cancelAnimationFrame: () => (next = null),
  });
  // Each window has a stage of its own
  const { stage } = await tsImport(`../src/form/stage.ts?${webgl}${Math.random()}`, import.meta.url);
  const host = { clientWidth: WIDTH, clientHeight: HEIGHT, parentElement: { dataset: {} }, replaceChildren: () => {} };
  stage.attach(host);
  const slot = { el: { getBoundingClientRect: () => ({ left: 0, top: 0, width: WIDTH, height: HEIGHT }) }, subject: { id: 'start', near: { margin: 'foot', room: 200 } } };
  stage.enter(slot);
  return {
    draws,
    /** Lets time go by, and says how often the wing was drawn. */
    run(seconds, fps = 60, before = () => {}) {
      const already = draws.length;
      for (const end = now + seconds * 1000; now < end; ) {
        now += 1000 / fps;
        before(now);
        const due = timers.filter((t) => t.at <= now);
        timers = timers.filter((t) => t.at > now);
        for (const { call } of due) call();
        const frame = next;
        next = null;
        frame?.(now);
      }
      return draws.length - already;
    },
    /** How long it takes to draw the wing, in milliseconds. */
    takes: (ms) => (cost = ms),
    show(subject) {
      slot.subject = subject;
      stage.changed();
    },
    point: (x, y) => listeners.pointermove({ clientX: x, clientY: y }),
    press: () => listeners.keydown({}),
  };
}

const START = { id: 'start', near: { margin: 'foot', room: 200 } };
const FILE = { id: 'file', near: { margin: 'none', room: 0 }, from: { format: 'png', category: 'image' }, to: { format: 'jpg', category: 'image' }, working: true };

describe('What the wing costs', () => {
  for (const webgl of ['processor', 'none']) {
    describe(webgl === 'none' ? 'without WebGL' : 'with a WebGL that the processor has to draw', () => {
      it('comes to rest after it has unfolded, sharp again', async () => {
        const { run, draws } = await openWindow(webgl);
        assert.ok(run(4) > 5, 'it unfolds');
        assert.equal(run(20), 0, 'nothing moves, nothing is drawn');
        assert.ok(draws[2] < WIDTH, 'fewer pixels on the way');
        assert.equal(draws.at(-1), WIDTH);
      });

      it('is sharp in every frame with reduced motion', async () => {
        const { run, show, draws } = await openWindow(webgl, true);
        run(1);
        show({ ...FILE, progress: 0.4 });
        run(1);
        assert.ok(draws.length <= 6 && draws.every((width) => width === WIDTH), draws.join());
      });

      it('is not drawn again for every step of the pointer, nor for a key', async () => {
        const { run, point, press } = await openWindow(webgl);
        run(4);
        assert.equal(run(3, 60, (now) => point(500 + 300 * Math.sin(now / 200), 300)), 0);
        press();
        assert.equal(run(1), 0);
      });

      it('turns the scales over when a conversion gets on, and rests while it does not', async () => {
        const { run, show } = await openWindow(webgl);
        run(4);
        show({ ...FILE, progress: 0 });
        run(4);
        assert.equal(run(20), 0, 'waiting');
        show({ ...FILE, progress: 0.4 });
        assert.ok(run(4) > 5, 'the wave moves on');
        assert.equal(run(20), 0, 'waiting for more');
      });

      it('leaves most of the time to the conversion', async () => {
        const { run, show, takes } = await openWindow(webgl);
        run(4);
        takes(60);
        const drawn = run(5, 60, (now) => show({ ...FILE, progress: Math.min(0.97, now / 20_000) }));
        assert.ok(drawn >= 10 && drawn * 60 < 2000, `${drawn} times`);
      });

      it('still makes room for files that are held over it', async () => {
        const { run, show, point } = await openWindow(webgl);
        run(4);
        show({ ...START, reaching: true });
        assert.ok(run(1, 60, (now) => point(500 + now / 100, 300)) > 30);
        show(START);
        run(4);
        assert.equal(run(20), 0);
      });
    });
  }

  it('breathes and follows the pointer with a graphics card, in full resolution', async () => {
    const { run, point, draws } = await openWindow('card');
    run(4);
    assert.ok(run(5) > 290);
    assert.ok(run(1, 60, (now) => point(500 + now / 100, 300)) > 55);
    assert.ok(draws.every((width) => width === WIDTH));
  });

  it('goes on breathing after the computer was busy for a few seconds', async () => {
    const { run, press } = await openWindow('card');
    run(4);
    run(4, 18);
    press();
    assert.ok(run(5) > 290);
  });

  it('rests a few seconds after the last touch, and wakes with the next one', async () => {
    const { run, press } = await openWindow('card');
    run(16);
    assert.equal(run(30), 0, 'nobody is there');
    press();
    assert.ok(run(5) > 290);
  });
});
