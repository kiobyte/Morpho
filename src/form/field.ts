import { along, dice, fitting, smooth, SCALES, type Layout } from './layouts';
import { matrixOf, planeAt, seenAt, type View } from './view';

/** Where the wing leaves room for words: its black margin runs along the foot or the right side of the window. */
export type Margin = 'foot' | 'side' | 'none';

export interface Near {
  margin: Margin;
  /** How wide the margin is, in pixels. */
  room: number;
  /** What is covered on the left; only words have to stay clear of it. */
  left?: number;
}

/** So close to the wing that nothing but scales can be seen. */
export const NEAR_POSE = [-0.25, 0.05, 0.025] as const;

/** A window of any size shows about as many scales. */
export const nearView = (width: number, height: number): View => ({ x: width / 2, y: height / 2, unit: Math.sqrt((width * height) / 1.6), pose: NEAR_POSE });

/** The scales lie a little further than the window reaches, so that it can be tilted. */
const BEYOND = [1.3, 1.42] as const;

interface Cell {
  x: number;
  y: number;
  /** Place in the window. */
  sx: number;
  sy: number;
  chance: number;
}

/** Scales in rows like tiles on a roof, for one size of the window. */
export class Field {
  private readonly cells: Cell[];
  private readonly step: number;
  private readonly view: View;

  constructor(private readonly width: number, private readonly height: number) {
    this.view = nearView(width, height);
    const m = matrixOf(NEAR_POSE);
    const { unit } = this.view;
    const [hw, hh] = [(width / unit / 2) * BEYOND[0], (height / unit / 2) * BEYOND[1]];
    this.step = Math.sqrt((4 * hw * hh) / SCALES);
    const row = this.step * 0.86;
    const column = (4 * hw * hh) / (SCALES * row);
    const random = dice(5);
    const cells: Cell[] = [];
    for (let r = 0; cells.length < SCALES; r++) {
      for (let c = 0; cells.length < SCALES && c * column < 2 * hw; c++) {
        const x = -hw + (c + (r % 2) * 0.5 + (random() - 0.5) * 0.16) * column;
        const y = hh - r * row + (random() - 0.5) * 0.2 * row + 0.06 * Math.sin(x * 2.2);
        const [sx, sy] = seenAt(this.view, m, x, y);
        cells.push({ x, y, sx, sy, chance: random() });
      }
    }
    // Whoever is near a place in one form should be near it in the next one
    const where = cells.map((c) => along((c.x / hw) * 1.2, (c.y / hh) * 1.2));
    const order = cells.map((_, i) => i).sort((a, b) => where[a] - where[b]);
    this.cells = new Array<Cell>(SCALES);
    fitting().forEach((i, k) => (this.cells[i] = cells[order[k]]));
  }

  fits(width: number, height: number): boolean {
    return width === this.width && height === this.height;
  }

  /** `edge` is by how many nanometres the seam of the margin differs from the rest, `all` by how many everything does. */
  lay(into: Layout, { margin, room }: Near, edge: number, all: number): void {
    const { unit } = this.view;
    // The more there is to see on the wing, the calmer it lies
    const swell = margin === 'foot' ? 0.85 : margin === 'side' ? 0.55 : 0.5;
    const random = dice(29);
    for (let i = 0; i < SCALES; i++) {
      const { x, y, sx, sy, chance } = this.cells[i];
      into.x[i] = x;
      into.y[i] = y;
      into.z[i] = swell * (0.075 * Math.sin(x * 2.6 + y * 1.7) + 0.05 * Math.sin(y * 3.4 - x * 1.2));
      into.dir[i] = -Math.PI / 2 + 0.34 * Math.sin(x * 1.5 + 0.6) + 0.12 * Math.sin(y * 3 + x) + (random() - 0.5) * 0.1;
      into.pitch[i] = 0.26 + swell * (0.26 * Math.sin(x * 2.1 - y * 2.4 + 0.8) + 0.12 * Math.sin(x * 5 + y * 3)) + (random() - 0.5) * 0.12;
      into.size[i] = this.step * 2.55 * (0.94 + random() * 0.12);
      into.aspect[i] = 0.33;
      into.wing[i] = 0;
      let inside = -1; // how far inside of the margin, in units
      if (margin === 'foot') inside = (sy - (this.height - room)) / unit + 0.07 * Math.sin(x * 1.7 + 2.6) + 0.018 * Math.sin(x * 11);
      if (margin === 'side') inside = (sx - (this.width - room)) / unit - 0.045 * Math.sin(y * 3.1 + 0.4) - 0.016 * Math.sin(y * 13);
      const tone = smooth(-0.045, 0.035, inside + (chance - 0.5) * 0.06);
      into.tone[i] = tone;
      into.tint[i] = all + edge * smooth(0.02, 0.4, tone);
    }
  }

  /** The part of the wing between these pixels, in units: middle, and half the size. */
  part(left: number, top: number, right: number, bottom: number): { x: number; y: number; w: number; h: number } {
    const m = matrixOf(NEAR_POSE);
    const [x0, , x1] = [planeAt(this.view, m, left, (top + bottom) / 2)[0], 0, planeAt(this.view, m, right, (top + bottom) / 2)[0]];
    const middle = (left + right) / 2;
    const [y0, y1] = [planeAt(this.view, m, middle, bottom)[1], planeAt(this.view, m, middle, top)[1]];
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
  }
}
