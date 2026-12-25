import type { FormatCategory } from '../../shared/types';
import { OUTLINE_POINTS } from './shapes';

/** How many scales there are. The same ones make up every form and the butterfly. */
export const SCALES = 3400;

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Where every scale belongs, in units of the form's radius: x to the right, y up, z towards the viewer. */
export interface Layout {
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Which way the free end points, seen from the front. */
  dir: Float32Array;
  /** How far the free end is raised. */
  pitch: Float32Array;
  size: Float32Array;
  /** Width in relation to the length. */
  aspect: Float32Array;
  /** How much a scale takes part when the wings beat. */
  wing: Float32Array;
  /** What it looks like: 0 in the colour of what it shows, 1 black, 2 pale. */
  tone: Float32Array;
  /** By how many nanometres its colour differs from the others. */
  tint: Float32Array;
}

export const PARTS = ['x', 'y', 'z', 'dir', 'pitch', 'size', 'aspect', 'wing', 'tone', 'tint'] as const satisfies ReadonlyArray<keyof Layout>;

export function newLayout(): Layout {
  const array = () => new Float32Array(SCALES);
  return Object.fromEntries(PARTS.map((part) => [part, array()])) as unknown as Layout;
}

/** The same series of numbers between 0 and 1 every time. */
export function dice(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const smooth = (from: number, to: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

// Seeds in a sunflower stand like this: evenly, in spirals, and never in rows
const ANGLE = Float32Array.from({ length: SCALES }, (_, i) => (i * GOLDEN) % TAU);
const RHO = Float32Array.from({ length: SCALES }, (_, i) => Math.sqrt((i + 0.5) / SCALES));
const COS = ANGLE.map(Math.cos);
const SIN = ANGLE.map(Math.sin);
const SPACING = Math.sqrt(Math.PI / SCALES);

/** How the surface of a family is shaped: raised lines on paper, rings around a sound, steps between cells. */
function relief(category: FormatCategory, x: number, y: number, rho: number): [height: number, open: number] {
  const fade = 1 - smooth(0.72, 0.95, rho);
  switch (category) {
    case 'audio':
      return [0.045 * Math.sin(rho * 30) * fade, 0.16 * Math.cos(rho * 30) * fade];
    case 'document':
      return [0, 0.2 * smooth(0.1, 0.9, Math.sin(y * 17)) * fade];
    case 'data':
      return [0.075 * Math.sqrt(Math.abs(Math.sin(x * 5.4) * Math.sin(y * 5.4))) * fade, 0];
    case 'archive':
      return [0.07 * smooth(0.1, 0.05, Math.abs(rho - 0.52)), 0];
    case 'code':
      return [0, 0.22 * smooth(0, 0.8, Math.sin((y + Math.abs(x) * 0.8) * 13)) * fade];
    default:
      return [0, 0];
  }
}

const HEIGHT = 0.5;

/** Lays the scales out as a cushion with this outline, free ends outwards. */
export function layForm(into: Layout, outline: ArrayLike<number>, category: FormatCategory): void {
  for (let i = 0; i < SCALES; i++) {
    const at = (ANGLE[i] / TAU) * OUTLINE_POINTS;
    const k = Math.floor(at);
    const t = at - k;
    const before = outline[k % OUTLINE_POINTS];
    const after = outline[(k + 1) % OUTLINE_POINTS];
    const radius = (before + (after - before) * t) * 0.955;
    // How the edge runs here, read a little further apart so that corners stay soft
    const slant = ((outline[(k + 3) % OUTLINE_POINTS] - outline[(k + OUTLINE_POINTS - 2) % OUTLINE_POINTS]) * 0.955 * OUTLINE_POINTS) / (5 * TAU);
    const rho = RHO[i];
    const r = rho * radius;
    const x = r * COS[i];
    const y = r * SIN[i];
    const [bump, open] = relief(category, x, y, rho);
    const falls = rho ** 2.6;
    const rest = Math.max(0.02, 1 - falls);
    into.x[i] = x;
    into.y[i] = y;
    into.z[i] = HEIGHT * rest ** 0.62 - HEIGHT * 0.45 + bump;
    into.dir[i] = ANGLE[i] - Math.atan(slant / radius) * smooth(0.1, 0.75, rho);
    const slope = -HEIGHT * 0.62 * 2.6 * rho ** 1.6 * rest ** -0.38;
    into.pitch[i] = Math.atan(slope / radius) * 0.82 + 0.34 + open;
    into.size[i] = SPACING * (3.7 - 0.8 * rho);
    into.aspect[i] = 0.31;
    into.wing[i] = into.tone[i] = into.tint[i] = 0;
  }
}

type Point = [number, number];

/** A closed curve through the points. */
function curve(points: Point[], steps = 14): Point[] {
  const n = points.length;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const on = (axis: 0 | 1) =>
        b[axis] + 0.5 * t * (c[axis] - a[axis] + t * (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis] + t * (3 * (b[axis] - c[axis]) + d[axis] - a[axis])));
      out.push([on(0), on(1)]);
    }
  }
  return out;
}

function within([x, y]: Point, edge: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = edge.length - 1; i < edge.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [edge[i], edge[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distanceTo([x, y]: Point, line: Point[], closed = false): number {
  let best = Infinity;
  for (let i = closed ? 0 : 1; i < line.length; i++) {
    const [a, b] = [line[(i + line.length - 1) % line.length], line[i]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t));
  }
  return best;
}

interface Wing {
  root: Point;
  edge: Point[];
  /** Which part of the edge carries the dark margin. */
  margin: Point[];
  /** Which part is only lined with black. */
  lined: Point[];
  /** Where the veins end. */
  veins: Point[];
  height: number;
  beat: number;
}

// The right half of Morpho didius, wings spread; the left one mirrors it
const FORE: Point[] = [
  [0.05, 0.1], [0.12, 0.27], [0.36, 0.53], [0.68, 0.79], [0.98, 0.955], [1.2, 1.0], [1.315, 0.93],
  [1.29, 0.76], [1.2, 0.56], [1.13, 0.36], [1.08, 0.16], [0.98, 0.02], [0.72, -0.02], [0.4, 0.0], [0.16, 0.02],
];
const HIND: Point[] = [
  [0.05, 0.05], [0.2, 0.12], [0.55, 0.12], [0.88, 0.06], [1.04, -0.08], [1.07, -0.26], [1.0, -0.43], [0.92, -0.56],
  [0.8, -0.71], [0.66, -0.83], [0.5, -0.94], [0.35, -0.97], [0.25, -0.87], [0.17, -0.66], [0.08, -0.36], [0.04, -0.12],
];

const WINGS: Wing[] = [
  {
    root: [0.03, 0.08],
    edge: curve(FORE),
    margin: curve(FORE).slice(14 * 4, 14 * 11),
    lined: curve(FORE).slice(0, 14 * 5),
    veins: [[1.22, 0.98], [1.31, 0.88], [1.26, 0.7], [1.17, 0.5], [1.11, 0.3], [1.05, 0.1], [0.75, -0.02]],
    height: 0.03,
    beat: 1,
  },
  {
    root: [0.03, 0.02],
    edge: curve(HIND),
    margin: curve(HIND).slice(14 * 3, 14 * 12),
    lined: curve(HIND).slice(14 * 11, 14 * 13),
    veins: [[1.02, -0.02], [1.06, -0.24], [0.96, -0.5], [0.78, -0.73], [0.55, -0.92], [0.33, -0.96]],
    height: -0.035,
    beat: 0.88,
  },
];

interface Scale {
  x: number;
  y: number;
  z: number;
  dir: number;
  pitch: number;
  size: number;
  aspect: number;
  wing: number;
  tone: number;
}

/** Rows around the root of the wing, as they grow on a real one. */
function coverWing(wing: Wing, spacing: number, random: () => number): Scale[] {
  const scales: Scale[] = [];
  const [rx, ry] = wing.root;
  const step = spacing * 0.96;
  for (let row = 1; row * step < 1.75; row++) {
    const far = row * step;
    const turn = spacing / far;
    const from = -Math.PI * 0.62;
    const count = Math.floor((Math.PI * 1.2) / turn);
    for (let c = 0; c < count; c++) {
      const angle = from + (c + (row % 2) * 0.5 + (random() - 0.5) * 0.12) * turn;
      const x = rx + Math.cos(angle) * far;
      const y = ry + Math.sin(angle) * far;
      if (x < 0.035 || !within([x, y], wing.edge)) continue;

      const rim = distanceTo([x, y], wing.edge, true);
      const outer = distanceTo([x, y], wing.margin);
      const apex = wing.beat === 1 ? smooth(0.62, 0.95, y) * smooth(0.8, 1.15, x) : 0;
      const dark = 0.075 + 0.17 * apex + 0.018 * Math.sin(angle * 23);
      let tone = smooth(dark + 0.035, dark - 0.02, outer);
      if (distanceTo([x, y], wing.lined) < 0.03) tone = 1;
      // Pale marks between the ends of the veins
      for (let v = 1; v < wing.veins.length; v++) {
        const [a, b] = [wing.veins[v - 1], wing.veins[v]];
        const inward = Math.atan2((a[1] + b[1]) / 2 - ry, (a[0] + b[0]) / 2 - rx);
        const reach = Math.hypot((a[0] + b[0]) / 2 - rx, (a[1] + b[1]) / 2 - ry) - 0.052 - 0.05 * apex;
        if (Math.hypot(x - rx - Math.cos(inward) * reach, y - ry - Math.sin(inward) * reach) < 0.021) tone = 2;
      }
      if (tone < 1) {
        const near = Math.min(...wing.veins.map((v) => distanceTo([x, y], [[rx + (v[0] - rx) * 0.36, ry + (v[1] - ry) * 0.36], v])));
        tone = Math.max(tone, 0.5 * smooth(0.014, 0.004, near), 0.75 * smooth(0.22, 0.05, far));
      }
      scales.push({
        x,
        y,
        z: wing.height + 0.05 * Math.sin(Math.min(1, far / 1.3) * Math.PI) - 0.03 * smooth(0.08, 0, rim),
        dir: angle,
        pitch: 0.2 + (random() - 0.5) * 0.05,
        size: spacing * 3.3,
        aspect: 0.29,
        wing: wing.beat,
        tone,
      });
    }
  }
  return scales;
}

function coverBody(random: () => number): Scale[] {
  const scales: Scale[] = [];
  const dark = (x: number, y: number, z: number, dir: number, pitch: number, size: number, aspect = 0.26) =>
    scales.push({ x, y, z, dir, pitch, size, aspect, wing: 0, tone: 1 });
  // Head, thorax and abdomen: [middle, half length, half width]
  for (const [cy, long, wide, count] of [[0.345, 0.055, 0.05, 26], [0.14, 0.17, 0.088, 120], [-0.34, 0.33, 0.056, 130]] as const) {
    for (let i = 0; i < count; i++) {
      const along = 1 - (2 * (i + 0.5)) / count;
      const round = Math.sqrt(1 - along * along);
      const side = Math.sin((i * GOLDEN) % TAU);
      const x = side * wide * round;
      const lift = Math.sqrt(Math.max(0, 1 - side * side)) * wide * round;
      dark(x, cy + along * long, 0.03 + lift, -Math.PI / 2 + side * 0.5 + (random() - 0.5) * 0.3, 0.12 - 0.1 * Math.abs(side), 0.075);
    }
  }
  for (const side of [-1, 1]) {
    const feeler = curve([[0.02, 0.37], [0.09, 0.56], [0.22, 0.75], [0.4, 0.9]], 12).slice(0, 36);
    for (let i = 0; i < feeler.length - 1; i++) {
      const [a, b] = [feeler[i], feeler[i + 1]];
      const club = smooth(27, 34, i);
      dark(side * a[0], a[1], 0.05 + 0.1 * (i / 36), Math.atan2(b[1] - a[1], side * (b[0] - a[0])), 0.08, 0.042 + 0.012 * club, 0.12 + 0.2 * club);
    }
  }
  return scales;
}

/** A number for a place that is close to those of places nearby. */
export function along(x: number, y: number): number {
  let [a, b] = [Math.floor(((x + 1.5) / 3) * 1023), Math.floor(((y + 1.5) / 3) * 1023)];
  let index = 0;
  for (let s = 512; s > 0; s >>= 1) {
    const [rx, ry] = [(a & s) > 0 ? 1 : 0, (b & s) > 0 ? 1 : 0];
    index += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) [a, b] = [1023 - a, 1023 - b];
      [a, b] = [b, a];
    }
  }
  return index;
}

let nearby: number[] | null = null;

/** The scales in the order in which `along` counts places: whoever is near a place in one form should be near it in the next one. */
export function fitting(): number[] {
  nearby ??= Array.from({ length: SCALES }, (_, i) => i).sort(
    (a, b) => along(RHO[a] * COS[a] * 1.2, RHO[a] * SIN[a]) - along(RHO[b] * COS[b] * 1.2, RHO[b] * SIN[b])
  );
  return nearby;
}

let butterfly: Layout | null = null;

/** The butterfly. */
export function layButterfly(): Layout {
  if (butterfly) return butterfly;
  const body = coverBody(dice(7));
  const room = (SCALES - body.length) / 2;
  let [tight, wide] = [0.02, 0.08];
  let half: Scale[] = [];
  for (let k = 0; k < 14; k++) {
    const spacing = (tight + wide) / 2;
    const random = dice(11);
    const cover = WINGS.flatMap((wing) => coverWing(wing, spacing, random));
    if (cover.length <= room) {
      half = cover;
      wide = spacing;
    } else tight = spacing;
  }
  const all = [...body, ...half, ...half.map((s) => ({ ...s, x: -s.x, dir: Math.PI - s.dir }))];
  // Too few for everyone: the rest hides under others
  for (let i = 0; all.length < SCALES; i++) all.push({ ...all[body.length + ((i * 37) % half.length)], size: 0.001 });
  all.sort((a, b) => along(a.x, a.y) - along(b.x, b.y));
  const layout = newLayout();
  fitting().forEach((i, k) => {
    const s = all[k];
    for (const part of ['x', 'y', 'z', 'dir', 'pitch', 'size', 'aspect', 'wing', 'tone'] as const) layout[part][i] = s[part];
  });
  butterfly = layout;
  return butterfly;
}
