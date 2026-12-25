import { OUTLINE_POINTS } from './shapes';
import type { Side, StageFrame, StageRendering } from './stageRenderer';
import { SPECTRUM } from './structure';

const ZOOM = 1.42;
const SCALE = 0.135;
const ROWS = 1.9;
const TAU = Math.PI * 2;

type Rgb = [number, number, number];
const RAINBOW = SPECTRUM.map(([nm, hex]) => [nm, [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2) as Rgb] as const);
const clamp = (v: number) => Math.min(1, Math.max(0, v));

function spectral(wave: number): Rgb {
  const next = RAINBOW.findIndex(([nm]) => nm > wave);
  if (next === 0) return RAINBOW[0][1];
  if (next < 0) return RAINBOW[RAINBOW.length - 1][1];
  const [[a, from], [b, to]] = [RAINBOW[next - 1], RAINBOW[next]];
  const t = (wave - a) / (b - a);
  const share = t * t * (3 - 2 * t);
  return [0, 1, 2].map((i) => from[i] + (to[i] - from[i]) * share) as Rgb;
}

/** The same number between 0 and 1 for a scale every time. */
function chance(column: number, row: number, salt: number): number {
  const v = Math.sin(column * 127.1 + row * 311.7 + salt * 74.7) * 43758.5453;
  return v - Math.floor(v);
}

const css = (c: Rgb) => `rgb(${c.map((v) => Math.round(255 * clamp(v) ** (1 / 2.2))).join(' ')})`;

/** Draws the scales one by one, for computers on which WebGL does not run. Every scale has one colour here instead of a sheen. */
export class FlatRenderer implements StageRendering {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly pictures: Record<Side, HTMLCanvasElement | null> = { A: null, B: null };
  private readonly patterns: Record<Side, { size: number; pattern: CanvasPattern } | null> = { A: null, B: null };

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  setPicture(side: Side, image: ImageBitmap | null): void {
    this.patterns[side] = null;
    this.pictures[side] = null;
    if (!image) return;
    const copy = document.createElement('canvas');
    [copy.width, copy.height] = [image.width, image.height];
    copy.getContext('2d')!.drawImage(image, 0, 0);
    this.pictures[side] = copy;
  }

  /** The picture as a paint that fills the whole canvas. */
  private paint(side: Side, size: number): CanvasPattern | null {
    const picture = this.pictures[side];
    if (!picture) return null;
    if (this.patterns[side]?.size !== size) {
      const sheet = document.createElement('canvas');
      sheet.width = sheet.height = size;
      const cover = (size / (0.42 * 2 * ZOOM)) / Math.min(picture.width, picture.height); // fills the form like the shader does
      const [w, h] = [picture.width * cover, picture.height * cover];
      const ctx = sheet.getContext('2d')!;
      ctx.fillStyle = '#777';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(picture, (size - w) / 2, (size - h) / 2, w, h);
      this.patterns[side] = { size, pattern: ctx.createPattern(sheet, 'no-repeat')! };
    }
    return this.patterns[side]!.pattern;
  }

  draw({ outline, shift, light, waveA, waveB, turn, ripple }: StageFrame): void {
    const { ctx, canvas } = this;
    const size = canvas.width;
    const unit = size / 2 / ZOOM;
    const [cx, cy] = [size / 2 + shift[0] * unit, size / 2 - shift[1] * unit];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.save();

    const point = (i: number): [number, number] => {
      const k = (i + OUTLINE_POINTS) % OUTLINE_POINTS;
      const a = (k / OUTLINE_POINTS) * TAU;
      return [cx + Math.cos(a) * outline[k] * unit, cy - Math.sin(a) * outline[k] * unit];
    };
    ctx.beginPath();
    ctx.moveTo(...point(0));
    for (let i = 0; i < OUTLINE_POINTS; i++) {
      const [a, b, c, d] = [point(i - 1), point(i), point(i + 1), point(i + 2)];
      ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
    ctx.closePath();
    ctx.clip();

    const paints = { A: this.paint('A', size), B: this.paint('B', size) };
    ctx.fillStyle = css(spectral(waveA).map((v) => v * 0.12) as Rgb);
    ctx.fillRect(0, 0, size, size);

    const radius = SCALE * 0.5 * unit;
    const rows = Math.ceil((ZOOM / SCALE) * ROWS);
    // Every row lies on top of the one below it
    for (let row = -rows; row <= rows; row++) {
      const offset = 0.5 * (((row % 2) + 2) % 2);
      const y = (row / ROWS) * SCALE;
      const top = cy - (y + 0.9 * SCALE) * unit;
      const shadow = ctx.createLinearGradient(0, top, 0, top + 1.4 * SCALE * unit);
      shadow.addColorStop(0.05, 'rgb(0 0 0 / 0.5)');
      shadow.addColorStop(0.62, 'rgb(0 0 0 / 0)');
      for (let column = -Math.ceil(ZOOM / SCALE); column <= ZOOM / SCALE; column++) {
        const x = (column + offset) * SCALE;
        const far = Math.hypot(x, y);
        const at = ((Math.atan2(y, x) / TAU + 1) % 1) * OUTLINE_POINTS;
        const inside = outline[Math.floor(at) % OUTLINE_POINTS] - far;
        if (inside < -1.2 * SCALE) continue;

        const start = clamp(0.5 + (0.5 * (x * 0.917 - y * 0.399)) / 1.2) * 0.84 + chance(column, row, 0) * 0.07;
        const phase = clamp((turn * 1.02 - start) / 0.09);
        const wave = ripple * Math.exp(-Math.abs(far - (1 - ripple) * 1.8) * 6);
        const squash = Math.max(0.05, Math.abs(Math.cos(phase * Math.PI + wave * 1.2)));
        const turned = phase >= 0.5;

        // Lit like a dome: it bends away over the last stretch before the edge
        const bend = 0.62 * (1 - clamp(inside / 0.8)) ** 1.5;
        const away = far > 0.001 ? bend / far : 0;
        const n = [x * away + (chance(column, row, 3) - 0.5) * 0.34, y * away + (chance(column, row, 7) - 0.5) * 0.34 - 0.05, 1];
        const length = Math.hypot(n[0], n[1], 1);
        const to = [light[0] - x, light[1] - y, light[2] - 0.4];
        const distance = Math.hypot(to[0], to[1], to[2]);
        const lit = clamp((n[0] * to[0] + n[1] * to[1] + to[2]) / length / distance);
        const half = [to[0] / distance, to[1] / distance, to[2] / distance + 1];
        const facing = clamp((n[0] * half[0] + n[1] * half[1] + half[2]) / length / Math.hypot(half[0], half[1], half[2]));
        const hue = spectral((turned ? waveB : waveA) * Math.sqrt(1 - (1 - facing * facing) / 7.5) + 8);
        const gloss = facing ** 46 * 0.38;
        const uneven = 0.86 + 0.28 * chance(column, row, 2);
        const wing = hue.map((v) => (v * (0.62 + 0.72 * lit * lit) + (v * 0.5 + 0.5) * gloss) * uneven) as Rgb;

        const px = cx + x * unit;
        const py = top + 0.9 * SCALE * unit * squash;
        ctx.beginPath();
        ctx.moveTo(px - radius, top);
        ctx.lineTo(px - radius, py);
        ctx.ellipse(px, py, radius, radius * squash, 0, Math.PI, 0, true);
        ctx.lineTo(px + radius, top);
        ctx.closePath();
        const paint = squash > 0.8 ? paints[turned ? 'B' : 'A'] : null;
        ctx.fillStyle = paint ?? css(wing);
        ctx.fill();
        ctx.globalAlpha = paint ? 0.25 : 1;
        ctx.fillStyle = shadow;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
  }
}
