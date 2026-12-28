import type { FormatCategory } from '../../shared/types';

/** Points per outline. The stage simulates and the shader samples exactly these. */
export const OUTLINE_POINTS = 128;

type Radius = (angle: number) => number;
const TAU = Math.PI * 2;

/** A blossom with `n` petals. */
const petals = (n: number, depth: number, turn = 0): Radius => (a) => 1 + depth * Math.cos(n * (a - turn));

/** A regular polygon; corners are rounded later by `soften`. */
const polygon = (n: number, turn = 0): Radius => (a) => {
  const part = TAU / n;
  const inside = ((((a - turn) % part) + part) % part) - part / 2;
  return Math.cos(part / 2) / Math.cos(inside);
};

const box = (width: number, height: number): Radius => (a) =>
  Math.min(width / Math.max(1e-6, Math.abs(Math.cos(a))), height / Math.max(1e-6, Math.abs(Math.sin(a))));

/** A page whose top right corner is folded away. */
const foldedPage = (width: number, height: number, fold: number): Radius => (a) => {
  const straight = box(width, height)(a);
  const across = Math.cos(a) + Math.sin(a);
  return across > 0 ? Math.min(straight, (width + height - fold) / across) : straight;
};

/** Everything covered by the circles [x, y, radius], seen from the middle. */
const blobs = (circles: Array<[number, number, number]>): Radius => (a) =>
  Math.max(
    0.2,
    ...circles.map(([x, y, r]) => {
      const along = x * Math.cos(a) + y * Math.sin(a);
      const rest = along * along - (x * x + y * y - r * r);
      return rest < 0 ? 0 : along + Math.sqrt(rest);
    })
  );

/** `count` circles around the middle. */
const ring = (count: number, distance: number, radius: number, turn = 0): Radius =>
  blobs(
    Array.from({ length: count }, (_, i): [number, number, number] => {
      const a = turn + (i * TAU) / count;
      return [distance * Math.cos(a), distance * Math.sin(a), radius];
    })
  );

const superellipse = (width: number, height: number, power: number): Radius => (a) =>
  (Math.abs(Math.cos(a) / width) ** power + Math.abs(Math.sin(a) / height) ** power) ** (-1 / power);

const UP = Math.PI / 2;

/** [outline, how much its corners are rounded] */
type Shape = [Radius, number];

const BY_CATEGORY: Record<FormatCategory, Shape> = {
  image: [petals(8, 0.09), 0],
  video: [polygon(3, 0), 9],
  audio: [petals(14, 0.05), 0],
  data: [ring(4, 0.62, 0.52, UP / 2), 2],
  document: [box(0.78, 1), 4],
  archive: [polygon(6, UP), 5],
  code: [superellipse(1.1, 1, 1.25), 3],
};

const BY_FORMAT: Record<string, Shape> = {
  // Pictures blossom
  png: [petals(8, 0.09, UP), 0],
  jpg: [petals(6, 0.11, UP), 0],
  webp: [petals(5, 0.13, UP), 0],
  avif: [petals(7, 0.1, UP), 0],
  gif: [petals(4, 0.17, UP / 2), 0],
  apng: [petals(4, 0.17, UP), 0],
  tiff: [petals(10, 0.07, UP), 0],
  svg: [ring(8, 0.72, 0.34, UP), 1],
  heif: [petals(9, 0.08, UP), 0],
  ico: [superellipse(1, 1, 5), 0],
  bmp: [superellipse(1, 1, 3.4), 0],
  jp2: [petals(6, 0.11, 0), 0],
  qoi: [petals(3, 0.16, UP), 0],
  tga: [petals(5, 0.13, -UP), 0],
  ppm: [petals(12, 0.05, UP), 0],
  psd: [petals(5, 0.13, 0), 0],
  raw: [petals(11, 0.06, UP), 0],
  ascii: [ring(6, 0.66, 0.42, 0), 1],
  // Films point forward
  mp4: [polygon(3, 0), 9],
  mov: [polygon(3, 0), 6],
  webm: [polygon(3, UP), 9],
  mkv: [polygon(5, 0), 7],
  avi: [polygon(3, 0), 13],
  mpg: [polygon(4, 0), 8],
  rmvb: [polygon(3, UP), 12],
  mxf: [polygon(5, UP), 7],
  // Sound has teeth
  mp3: [petals(14, 0.05, UP), 0],
  wav: [petals(18, 0.045, UP), 0],
  flac: [petals(22, 0.035, UP), 0],
  ogg: [petals(11, 0.065, UP), 0],
  opus: [petals(9, 0.08, UP), 0],
  aac: [petals(16, 0.045, UP), 0],
  m4a: [petals(12, 0.06, UP), 0],
  ape: [petals(20, 0.04, UP), 0],
  wv: [petals(24, 0.03, UP), 0],
  dsf: [petals(26, 0.03, UP), 0],
  // Tables and trees are made of cells
  json: [ring(4, 0.62, 0.52, UP / 2), 2],
  yaml: [ring(3, 0.58, 0.56, UP), 2],
  toml: [ring(3, 0.58, 0.56, -UP), 2],
  xml: [ring(6, 0.68, 0.4, UP), 1],
  csv: [ring(4, 0.62, 0.52, 0), 2],
  xlsx: [superellipse(1, 1, 8), 1],
  // Paper
  pdf: [foldedPage(0.78, 1, 0.42), 3],
  docx: [box(0.78, 1), 3],
  doc: [box(0.78, 1), 6],
  pptx: [box(1, 0.7), 4],
  html: [box(1, 0.8), 7],
  md: [box(0.86, 0.94), 8],
  epub: [box(0.74, 1), 7],
  txt: [box(0.72, 1), 10],
  srt: [box(1.1, 0.5), 5],
  vtt: [box(1.1, 0.5), 8],
  ass: [box(1.1, 0.5), 3],
  // Parcels
  zip: [polygon(6, UP), 5],
  '7z': [polygon(7, UP), 4],
  rar: [polygon(5, UP), 5],
  tar: [polygon(8, UP / 4), 4],
  targz: [polygon(8, 0), 4],
  gz: [polygon(6, 0), 5],
  xz: [polygon(7, 0), 4],
  bz2: [polygon(5, 0), 5],
  zst: [polygon(6, UP / 2), 4],
  iso: [polygon(12, UP), 6],
  cab: [superellipse(1, 1, 4), 2],
  // Brackets
  ts: [superellipse(1.1, 1, 1.25), 3],
  css: [superellipse(1.15, 0.95, 1.1), 3],
  hash: [superellipse(1, 1, 0.86), 3],
  hex: [polygon(6, UP), 1],
};

function soften(radii: number[], amount: number): number[] {
  if (amount <= 0) return radii;
  const reach = Math.ceil(amount * 2);
  const weights = Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-(((i - reach) / amount) ** 2)));
  const total = weights.reduce((sum, w) => sum + w, 0);
  return radii.map((_, i) => weights.reduce((sum, w, k) => sum + w * radii[(i + k - reach + radii.length * 2) % radii.length], 0) / total);
}

const outlines = new Map<string, Float32Array>();

/** Distance from the middle to the edge for evenly spaced angles; all forms cover the same area. */
export function outlineOf(format: string, category: FormatCategory): Float32Array {
  const key = BY_FORMAT[format] ? format : category;
  let outline = outlines.get(key);
  if (!outline) {
    const [radius, rounding] = BY_FORMAT[format] ?? BY_CATEGORY[category];
    const radii = soften(Array.from({ length: OUTLINE_POINTS }, (_, i) => radius((i / OUTLINE_POINTS) * TAU)), rounding);
    const size = Math.sqrt(radii.reduce((sum, r) => sum + r * r, 0) / radii.length);
    outline = Float32Array.from(radii, (r) => r / size);
    outlines.set(key, outline);
  }
  return outline;
}

/** Closed smooth SVG path in a box of `size`, y pointing down. */
export function pathOf(radii: ArrayLike<number>, size: number): string {
  const middle = size / 2;
  const scale = size / 2 / 1.22;
  const step = radii.length > 64 ? 2 : 1;
  const points: Array<[number, number]> = [];
  for (let i = 0; i < radii.length; i += step) {
    const a = (i / radii.length) * TAU;
    points.push([middle + Math.cos(a) * radii[i] * scale, middle - Math.sin(a) * radii[i] * scale]);
  }
  const n = points.length;
  const f = (v: number) => v.toFixed(2);
  let path = `M${f(points[0][0])} ${f(points[0][1])}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    path += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return `${path}Z`;
}
