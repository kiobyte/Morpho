import { SCALES } from './layouts';
import type { ScaleRendering, Scene } from './scaleRenderer';
import { SPECTRUM } from './structure';
import { STRIDE } from './swarm';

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

const css = (c: Rgb) => `rgb(${c.map((v) => Math.round(255 * clamp(v) ** (1 / 2.2))).join(' ')})`;

/** Draws the scales one by one, for computers on which WebGL does not run. Every scale has one colour here instead of a sheen. */
export class FlatRenderer implements ScaleRendering {
  readonly costly = true;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly pictures: Array<ImageBitmap | null> = [null, null, null, null];
  private readonly order = Array.from({ length: SCALES }, (_, i) => i);
  private readonly height = new Float32Array(SCALES);
  private data: Float32Array | null = null;
  private density = 1;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  setPicture(content: number, image: ImageBitmap | null): void {
    this.pictures[content] = image;
  }

  resize(width: number, height: number, density: number): void {
    this.density = density;
    this.canvas.width = Math.max(1, Math.round(width * density));
    this.canvas.height = Math.max(1, Math.round(height * density));
  }

  clear(): void {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  dispose(): void {}

  draw(scene: Scene, data: Float32Array | null): void {
    this.data = data ?? this.data;
    const d = this.data;
    if (!d) return;
    const { ctx, height, order } = this;
    this.clear();
    ctx.scale(this.density, this.density);

    const near = scene.near > 0.5;
    const glow = ctx.createRadialGradient(scene.x, scene.y + scene.unit * 0.16, scene.unit * 0.5, scene.x, scene.y + scene.unit * 0.16, scene.unit * 1.4);
    const [r, g, b] = spectral(scene.contents[scene.main].wave).map((v) => Math.round(255 * v ** (1 / 2.2) * (scene.dark ? 1 : 0.4)));
    glow.addColorStop(0, `rgb(${r} ${g} ${b} / ${0.3 * scene.presence})`);
    glow.addColorStop(1, `rgb(${r} ${g} ${b} / 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(scene.x - scene.unit * 1.6, scene.y - scene.unit * 1.5, scene.unit * 3.2, scene.unit * 3.4);

    for (let i = 0; i < SCALES; i++) height[i] = near ? d[i * STRIDE + 1] + d[i * STRIDE + 2] * 0.2 : d[i * STRIDE + 2] - 0.0001 * Math.hypot(d[i * STRIDE], d[i * STRIDE + 1]);
    order.sort((p, q) => height[p] - height[q]);
    const tilt = Math.cos(scene.pose[0]);
    const [cos, sin] = [Math.cos(scene.pose[2]), Math.sin(scene.pose[2])];
    const place = (x: number, y: number, wing: number): [number, number] => {
      const flat = wing > 0 ? x * Math.cos(scene.flap * wing) : x;
      return [scene.x + (flat * cos - y * sin) * scene.unit, scene.y - (flat * sin + y * cos) * tilt * scene.unit];
    };
    const paints = this.pictures.map((picture, i) => (scene.contents[i].shown > 0.5 && picture ? ctx.createPattern(picture, 'no-repeat') : null));
    this.pictures.forEach((picture, i) => {
      if (!paints[i] || !picture) return;
      const { at } = scene.contents[i];
      const scale = scene.unit / (at.perX * picture.width);
      const [x, y] = place(at.x, at.y, 0);
      paints[i].setTransform(new DOMMatrix([scale, 0, 0, scale, x - (picture.width * scale) / 2, y - (picture.height * scale) / 2]));
    });

    for (const i of order) {
      const k = i * STRIDE;
      const size = d[k + 6];
      if (size < 0.004) continue;
      const [x, y, dir, pitch, wing] = [d[k], d[k + 1], d[k + 3], d[k + 4], d[k + 11]];
      const turned = Math.cos(d[k + 5]);
      const face = turned >= 0 ? d[k + 10] % 8 : Math.floor(d[k + 10] / 8);
      const long = size * Math.cos(pitch);
      const wide = size * d[k + 7] * Math.max(0.06, Math.abs(turned));
      const [ux, uy] = [Math.cos(dir), Math.sin(dir)];
      const base = place(x, y, wing);
      const left = place(x + ux * long * 0.5 - uy * wide, y + uy * long * 0.5 + ux * wide, wing);
      const right = place(x + ux * long * 0.5 + uy * wide, y + uy * long * 0.5 - ux * wide, wing);
      const tip = place(x + ux * long * 1.06, y + uy * long * 1.06, wing);

      const content = scene.contents[face];
      const chance = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
      const lit = clamp(0.62 + 0.3 * (scene.light[0] * ux + scene.light[1] * uy) * -Math.sin(pitch) + 0.2 * Math.cos(pitch));
      const hue = spectral(content.wave + d[k + 13] - (1 - lit) * 40 + (chance - 0.5) * 16);
      const shine = (0.3 + 0.95 * lit * lit) * (0.86 + 0.28 * chance) * scene.lamp;
      const tone = d[k + 12];
      const colour = tone > 1.5 ? ([0.75, 0.8, 0.9] as Rgb) : (hue.map((v) => v * shine * (1 - 0.94 * Math.min(1, tone)) + 0.006) as Rgb);

      ctx.beginPath();
      ctx.moveTo(base[0], base[1]);
      ctx.quadraticCurveTo(left[0], left[1], tip[0], tip[1]);
      ctx.quadraticCurveTo(right[0], right[1], base[0], base[1]);
      ctx.fillStyle = css(colour);
      ctx.fill();
      const paint = Math.abs(turned) > 0.8 && !(near && tone > 0.42) && paints[face];
      if (!paint) continue;
      ctx.fillStyle = paint;
      ctx.fill();
    }
  }
}
