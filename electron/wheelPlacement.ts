import type { QuickPlace } from './quickTypes';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Width of the band with the targets. */
const BAND = 104;
/** Half of what a target with its name needs, and the way along the circle from one to the next. */
const TARGET = { x: 39, y: 31, apart: 76 };
const HOLE = { least: 80, most: 150 };
/** With only part of a circle to use, the wheel may become larger to have room for more. */
const WIDEST_ARC = 236;
const ENOUGH = 6;
/** Room for the shadow, and for the bar above or below. */
const EDGE = 34;
const BAR = { height: 46, gap: 14, all: 70 };
const LEAST_WIDTH = 720;
const TAU = Math.PI * 2;

const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;
const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

export function overlap(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(right(a), right(b)) - x;
  const height = Math.min(bottom(a), bottom(b)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function around(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, width: Math.max(...boxes.map(right)) - x, height: Math.max(...boxes.map(bottom)) - y };
}

/** In a list with columns, a file is as wide as the window. What people look at is its icon and name, on the left. */
const nameOf = (b: Box): Box => (b.width > 260 && b.height < 64 ? { ...b, width: 230 } : b);

/** The longest part of the circle on which targets lie within the screen. */
function visibleArc(x: number, y: number, orbit: number, area: Box): { from: number; sweep: number } {
  const steps = 360;
  const fits = Array.from({ length: steps }, (_, i) => {
    const a = (i / steps) * TAU;
    const tx = x + Math.sin(a) * orbit;
    const ty = y - Math.cos(a) * orbit;
    return tx - TARGET.x >= area.x && tx + TARGET.x <= right(area) && ty - TARGET.y >= area.y && ty + TARGET.y <= bottom(area);
  });
  if (fits.every(Boolean)) return { from: 0, sweep: TAU };
  let best = { from: 0, length: 0 };
  for (let i = 0; i < steps; i++) {
    if (!fits[i] || fits[(i + steps - 1) % steps]) continue;
    let length = 0;
    while (fits[(i + length) % steps]) length++;
    if (length > best.length) best = { from: i, length };
  }
  return { from: (best.from / steps) * TAU, sweep: (Math.max(0, best.length - 1) / steps) * TAU };
}

/** How large the middle has to be for all of a box to be seen in it. */
const holeFor = (b: Box) => Math.hypot(b.width, b.height) * 0.46 + 12;

/**
 * All of the files if they fit into the middle, otherwise the ones closest to the pointer. The middle of files that lie far
 * apart would show others, that nobody selected.
 */
function gather(boxes: Box[], pointer: { x: number; y: number }): Box {
  const away = (b: Box, x: number, y: number) => Math.hypot(b.x + b.width / 2 - x, b.y + b.height / 2 - y);
  const first = boxes.reduce((best, b) => (away(b, pointer.x, pointer.y) < away(best, pointer.x, pointer.y) ? b : best));
  const near = [...boxes].sort((a, b) => away(a, first.x + first.width / 2, first.y + first.height / 2) - away(b, first.x + first.width / 2, first.y + first.height / 2));
  let box = first;
  for (const b of near) {
    const larger = around([box, b]);
    if (holeFor(larger) > HOLE.most) break;
    box = larger;
  }
  return box;
}

/**
 * Lays the wheel around the selected files, so that they stay in sight. `area` is the part of the screen that can be used,
 * `files` are the boxes of the files on it. Without any the wheel stands at `pointer` and has a middle of its own.
 */
export function placeWheel(files: Box[], pointer: { x: number; y: number }, area: Box): { window: Box; place: QuickPlace } {
  const seen = files.map((b) => overlap(nameOf(b), area)).filter((b) => b !== null);
  const box = seen.length > 0 ? gather(seen, pointer) : null;
  let hole = box ? clamp(holeFor(box), HOLE.least, HOLE.most) : HOLE.least;
  // With no file to be around, nothing speaks against moving away from the edge
  const spare = box ? 0 : hole + BAND + 8;
  const x = clamp(box ? box.x + box.width / 2 : pointer.x, area.x + spare, right(area) - spare);
  const y = clamp(box ? box.y + box.height / 2 : pointer.y, area.y + spare, bottom(area) - spare);

  let arc = visibleArc(x, y, hole + BAND / 2, area);
  // A target takes its room on both sides, on an open arc also at the ends
  const room = () => Math.floor((arc.sweep * (hole + BAND / 2)) / TARGET.apart + (arc.sweep < TAU ? 1 : 0));
  while (room() < ENOUGH && hole < WIDEST_ARC) {
    hole += 6;
    arc = visibleArc(x, y, hole + BAND / 2, area);
  }
  const outer = hole + BAND;

  const wanted: Box = { x: x - outer - EDGE, y: y - outer - EDGE - BAR.all, width: 2 * (outer + EDGE), height: 2 * (outer + EDGE + BAR.all) };
  const window = overlap(wanted, area) ?? area;
  // The bar needs some width, also where only half of the wheel is on the screen
  const width = Math.min(area.width, Math.max(window.width, LEAST_WIDTH));
  window.x = clamp(window.x - (width - window.width) / 2, area.x, right(area) - width);
  window.width = width;
  for (const key of ['x', 'y', 'width', 'height'] as const) window[key] = Math.round(window[key]);

  const below = y + outer + BAR.all <= bottom(area) || y - outer - BAR.all < area.y;
  const bar = y - window.y + (below ? outer + BAR.gap : -outer - BAR.gap - BAR.height);

  return {
    window,
    place: {
      x: x - window.x,
      y: y - window.y,
      hole,
      outer,
      from: arc.from,
      sweep: arc.sweep,
      room: Math.max(1, room()),
      around: box !== null,
      bar: clamp(bar, 4, window.height - BAR.height - 4),
      width: window.width,
      height: window.height,
    },
  };
}
