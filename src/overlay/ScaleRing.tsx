import { useEffect, useRef } from 'react';

const TAU = Math.PI * 2;
/** One scale, in pixels: how wide and long it is, and how much of it the next row leaves to be seen. */
const WIDE = 9.4;
const LONG = 13.5;
const ROW = 6.6;
/** Room around the ring for the scales that stand up. */
const AROUND = 22;
/** How many steps there are from the darkest to the brightest. */
const SHADES = 12;
/** Towards the light: from the upper left, and from the front. */
const LIGHT = [-0.42, -0.62, 0.66];

interface Scale {
  /** Clockwise from the top, and away from the middle. */
  angle: number;
  radius: number;
  part: number;
  shade: number;
  chance: number;
  /** Seconds until it comes in. */
  wait: number;
  lift: number;
  goal: number;
  /** Its colour while it is lit. */
  colour: string;
  /** What it turns to, and when. */
  next: { goal: number; colour: string; at: number } | null;
}

export interface RingShape {
  inner: number;
  outer: number;
  /** Middle of the first part, width of one, and how many there are. */
  start: number;
  slice: number;
  parts: number;
}

/** The same picture in every shade, side by side. */
const drawn = new Map<string, HTMLCanvasElement>();
function scalesIn(colour: string, density: number): HTMLCanvasElement {
  const key = `${colour} ${density}`;
  const known = drawn.get(key);
  if (known) return known;
  const canvas = document.createElement('canvas');
  const [w, h] = [Math.ceil((WIDE + 2) * density), Math.ceil((LONG + 2) * density)];
  canvas.width = w * SHADES;
  canvas.height = h;
  const c = canvas.getContext('2d')!;
  const lit = colour !== '';
  for (let s = 0; s < SHADES; s++) {
    const light = s / (SHADES - 1);
    c.setTransform(density, 0, 0, density, s * w + density, density);
    const shape = new Path2D(`M${WIDE * 0.16} ${LONG} L0 ${LONG * 0.44} Q0 0 ${WIDE / 2} 0 Q${WIDE} 0 ${WIDE} ${LONG * 0.44} L${WIDE * 0.84} ${LONG}Z`);
    // Black, its own colour, and close to white where the light falls straight on it
    const at = (share: number) => {
      const v = Math.min(1, Math.max(0, light * 0.72 + share));
      if (!lit) return `rgb(${10 + 92 * v} ${12 + 98 * v} ${20 + 124 * v})`;
      return v < 0.45 ? `color-mix(in oklab, ${colour} ${40 + v * 133}%, #05060f)` : `color-mix(in oklab, ${colour} ${100 - (v - 0.45) * 105}%, #c4f6ff)`;
    };
    const down = c.createLinearGradient(0, 0, 0, LONG);
    down.addColorStop(0, at(0.24));
    down.addColorStop(0.3, at(0.12));
    down.addColorStop(1, at(-0.2));
    c.fillStyle = down;
    c.fill(shape);
    c.save();
    c.clip(shape);
    // Fine ribs, and the edge that catches the light
    c.strokeStyle = 'rgb(255 255 255 / 0.05)';
    c.lineWidth = 0.6;
    for (let x = 1.4; x < WIDE; x += 1.7) {
      c.beginPath();
      c.moveTo(x, 0);
      c.lineTo(WIDE / 2 + (x - WIDE / 2) * 0.7, LONG);
      c.stroke();
    }
    c.strokeStyle = `rgb(255 255 255 / ${(0.05 + light * (lit ? 0.32 : 0.16)).toFixed(3)})`;
    c.lineWidth = 1.1;
    c.stroke(shape);
    c.restore();
  }
  drawn.set(key, canvas);
  return canvas;
}

function layScales({ inner, outer, start, slice, parts }: RingShape): Scale[] {
  const scales: Scale[] = [];
  const rows = Math.max(2, Math.floor((outer - inner - 4) / ROW));
  const step = (outer - inner - 6) / (rows - 0.4);
  const whole = parts === 1;
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  // The outer rows first: every row lies on the roots of the one further out
  for (let row = rows - 1; row >= 0; row--) {
    const radius = inner + 5 + row * step;
    const wide = slice - (whole ? 0 : 7 / radius);
    const count = Math.max(1, Math.round((wide * radius) / (WIDE * 0.86)));
    const across = ((radius - inner) / (outer - inner)) * 2 - 1;
    for (let part = 0; part < parts; part++) {
      for (let i = 0; i < count; i++) {
        const angle = start + part * slice - wide / 2 + ((i + 0.5 + (whole ? (row % 2) * 0.5 : 0)) / count) * wide;
        const chance = random();
        // The band is round, like a cushion
        const lean = across * 0.86;
        const facing = Math.sin(angle) * lean * LIGHT[0] - Math.cos(angle) * lean * LIGHT[1] + Math.sqrt(1 - lean * lean) * LIGHT[2];
        const side = whole ? 0 : Math.max(0, 1 - (Math.min(i, count - 1 - i) + 0.4) / 1.6) * 0.14;
        scales.push({
          angle,
          radius: radius + (chance - 0.5) * 1.4,
          part,
          shade: Math.min(SHADES - 1, Math.max(0, Math.round((0.06 + facing * 0.92 - side + (chance - 0.5) * 0.16) * (SHADES - 1)))),
          chance,
          wait: (((angle - start + slice / 2) % TAU) / TAU) * 0.13 + row * 0.005 + chance * 0.05,
          lift: 0,
          goal: 0,
          colour: '',
          next: null,
        });
      }
    }
  }
  return scales;
}

class Ring {
  private readonly scales: Scale[];
  private readonly density = Math.min(2, window.devicePixelRatio || 1);
  private readonly half: number;
  /** How far they come out of the middle. */
  private readonly way: number;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private frame = 0;
  private last = 0;
  private time = 0;

  constructor(private readonly canvas: HTMLCanvasElement, shape: RingShape) {
    this.half = shape.outer + AROUND;
    this.way = (shape.outer - shape.inner) / 4;
    canvas.width = canvas.height = Math.round(this.half * 2 * this.density);
    this.scales = layScales(shape);
    this.wake();
  }

  /** `lit` says which ones stand up, `after` how many seconds from now each one begins. */
  paint(colour: string, lit: (scale: Scale) => boolean, after: (scale: Scale) => number): void {
    for (const scale of this.scales) {
      const goal = lit(scale) ? 1 : 0;
      const next = scale.next ?? scale;
      if (next.goal === goal && (goal === 0 || next.colour === colour)) continue;
      scale.next = { goal, colour: goal ? colour : scale.colour, at: this.time + (this.calm ? 0 : after(scale)) };
    }
    this.wake();
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
  }

  private wake(): void {
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    const dt = Math.min(0.04, Math.max(0, now - this.last) / 1000);
    this.last = now;
    this.time += dt;
    let moving = false;
    for (const s of this.scales) {
      if (s.next && this.time >= s.next.at) {
        s.goal = s.next.goal;
        s.colour = s.next.colour;
        s.next = null;
      }
      s.lift += (s.goal - s.lift) * (this.calm ? 1 : 1 - Math.exp(-dt * (13 + 13 * s.chance)));
      if (Math.abs(s.goal - s.lift) < 0.004) s.lift = s.goal;
      if (s.next || s.lift !== s.goal || (!this.calm && this.time < s.wait + 0.3)) moving = true;
    }
    this.draw();
    if (moving) this.wake();
  };

  private draw(): void {
    const { density, half, scales, time } = this;
    const c = this.canvas.getContext('2d')!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const dark = scalesIn('', density);
    const [w, h] = [dark.width / SHADES, dark.height];
    // Those that stand up lie on top of the others
    for (const up of [false, true]) {
      for (const s of scales) {
        if (s.lift > 0.02 !== up) continue;
        const come = this.calm ? 1 : Math.min(1, Math.max(0, (time - s.wait) / 0.28));
        if (come === 0) continue;
        const eased = 1 - (1 - come) ** 3;
        const radius = s.radius - (1 - eased) * this.way + s.lift * 8;
        const size = (0.55 + 0.45 * eased) * (1 + 0.16 * s.lift);
        const turn = s.angle + (1 - eased) * 0.9;
        const [sin, cos] = [Math.sin(turn) * size, Math.cos(turn) * size];
        c.setTransform(cos, sin, -sin, cos, (half + Math.sin(s.angle) * radius) * density, (half - Math.cos(s.angle) * radius) * density);
        c.globalAlpha = eased;
        if (s.lift < 0.98) c.drawImage(dark, s.shade * w, 0, w, h, -w / 2, -h * 0.55, w, h);
        if (s.lift > 0) {
          const shade = Math.min(SHADES - 1, s.shade + Math.round(s.lift * 2));
          c.globalAlpha = eased * Math.min(1, s.lift * 1.2);
          c.drawImage(scalesIn(s.colour, density), shade * w, 0, w, h, -w / 2, -h * 0.55, w, h);
        }
      }
    }
    c.globalAlpha = 1;
  }
}

interface ScaleRingProps extends RingShape {
  /** The part that stands up in colour. */
  aimed?: number | null;
  /** Or how much of the ring does, from its beginning on. */
  share?: number;
  /** A CSS variable that holds a colour. */
  colour: string;
}

/** A ring of wing scales: dark, and in colour where something is meant or done. */
export function ScaleRing({ inner, outer, start, slice, parts, aimed = null, share, colour }: ScaleRingProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ring = useRef<Ring>(null);
  const before = useRef(0);
  useEffect(() => {
    const made = new Ring(canvas.current!, { inner, outer, start, slice, parts });
    ring.current = made;
    before.current = 0;
    return () => made.stop();
  }, [inner, outer, start, slice, parts]);
  useEffect(() => {
    const value = getComputedStyle(canvas.current!).getPropertyValue(colour).trim();
    if (share === undefined) {
      // From the middle of the part to its sides
      ring.current!.paint(value, (s) => s.part === aimed, (s) => (s.part === aimed ? Math.abs(s.angle - start - s.part * slice) * 0.09 : 0));
      return;
    }
    const passed = (angle: number) => (angle - start + slice / 2) / slice;
    const from = before.current;
    before.current = share;
    ring.current!.paint(
      value,
      (s) => passed(s.angle) <= share,
      (s) => (share >= 1 && from >= 1 ? passed(s.angle) * 0.3 : Math.max(0, passed(s.angle) - from) * 0.7)
    );
  }, [inner, outer, start, slice, parts, aimed, share, colour]);
  const size = (outer + AROUND) * 2;
  return <canvas ref={canvas} className="pointer-events-none absolute" style={{ width: size, height: size, left: `calc(50% - ${size / 2}px)`, top: `calc(50% - ${size / 2}px)` }} aria-hidden="true" />;
}
