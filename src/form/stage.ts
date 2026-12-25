import type { FormatCategory } from '../../shared/types';
import { FlatRenderer } from './flatRenderer';
import { layButterfly, layForm } from './layouts';
import { CONTENTS, ScaleRenderer, type Content, type ScaleRendering, type Scene } from './scaleRenderer';
import { OUTLINE_POINTS, outlineOf } from './shapes';
import { wavelengthOf } from './structure';
import { Swarm } from './swarm';

export interface FormOf {
  format: string;
  category: FormatCategory;
}

/** What the scales make up. */
export interface Subject {
  /** Another id is another thing, even if it has the same form. */
  id: string;
  /** Without one it is the butterfly. */
  from?: FormOf;
  /** What it will become. The outline is that of the target, the scales are still the source's. */
  to?: FormOf | null;
  /** 0–1: how many scales have turned over. */
  progress?: number;
  /** Being converted right now. */
  working?: boolean;
  pictureFrom?: string | null;
  pictureTo?: string | null;
  /** Files are being dragged over the window: the form opens up and leans towards them. */
  reaching?: boolean;
}

/** A place in a page where the form can be. */
export interface Slot {
  el: HTMLElement;
  subject: Subject;
}

const BUTTERFLY_BLUE = 471;
const REST_LIGHT: [number, number] = [-0.5, 0.75];
/** Half the room that a form and the butterfly need, in units. */
const FORM_REACH = [1.24, 1.24] as const;
const BUTTERFLY_REACH = [1.36, 1.06] as const;
const MOST_PIXELS = 3_600_000;
const QUALITY = [1, 0.8, 0.62, 0.5];
/** After this long without the pointer or the keys, the butterfly sits still. */
const TIRED = 45_000;

export const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const pictures = new Map<string, Promise<ImageBitmap>>();

/** Pictures are drawn small on the form, so a small copy is enough. */
function loadPicture(url: string): Promise<ImageBitmap> {
  let picture = pictures.get(url);
  if (picture) return picture;
  picture = (async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status}`);
    const image = new Image();
    image.src = URL.createObjectURL(await response.blob());
    try {
      await image.decode();
      const [w, h] = [image.naturalWidth || 512, image.naturalHeight || 512];
      const shrink = Math.min(1, 1024 / Math.max(w, h));
      return await createImageBitmap(image, { resizeWidth: Math.max(1, Math.round(w * shrink)), resizeHeight: Math.max(1, Math.round(h * shrink)), resizeQuality: 'high' });
    } finally {
      URL.revokeObjectURL(image.src);
    }
  })();
  pictures.set(url, picture);
  picture.catch(() => pictures.delete(url));
  if (pictures.size > 8) pictures.delete(pictures.keys().next().value!);
  return picture;
}

interface Shown extends Content {
  waveGoal: number;
  url: string | null;
  loaded: boolean;
}

/** A value on a spring. */
class Sprung {
  speed = 0;
  goal: number;
  constructor(public value: number, private readonly pull = 60, private readonly damp = 13) {
    this.goal = value;
  }
  step(dt: number): number {
    for (let k = 0; k < 3; k++) {
      this.speed += (this.pull * (this.goal - this.value) - this.damp * this.speed) * (dt / 3);
      this.value += this.speed * (dt / 3);
    }
    return Math.max(Math.abs(this.speed), Math.abs(this.goal - this.value) * 4);
  }
  jump(): void {
    this.value = this.goal;
    this.speed = 0;
  }
}

/**
 * One stage for the whole window. Pages only say where the form should be and what it is; the scales are always the same, so
 * they fly from one page to the next.
 */
class Stage {
  private host: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private renderer: ScaleRendering | null = null;
  private losses = 0;
  private readonly swarm = new Swarm();
  private readonly slots: Slot[] = [];
  private current: Slot | null = null;
  private subject: Subject | null = null;
  private readonly contents: Shown[] = Array.from({ length: CONTENTS }, () => ({ wave: 468, waveGoal: 468, shown: 0, winged: false, url: null, loaded: false }));
  /** Which two contents belong to the present subject. */
  private pair = 0;
  private spot = { x: 0, y: 0, unit: 1 };
  private spotGoal = { x: 0, y: 0, unit: 1 };
  private presence = 0;
  private readonly pose = [new Sprung(0), new Sprung(0), new Sprung(0)] as const;
  private readonly spin = [new Sprung(0, 46, 6.5), new Sprung(0, 46, 6.5)] as const;
  private spinning = false;
  private readonly light: [number, number] = [...REST_LIGHT];
  private pointer: { x: number; y: number; at: number } | null = null;
  private flapTime = 0;
  private flapping = 0;
  private flutter = 0;
  private flutterTime = 0;
  private lastFlap = 0.2;
  private lastSeen = performance.now();
  private mixed: Float32Array | null = null;
  private frame = 0;
  private last = 0;
  private resting = true;
  private placed = false;
  private size = [0, 0];
  private quality = 0;
  private slowFor = 0;
  /** Drawn by the processor: only what has to move does. */
  private slow = false;
  private hidden = false;
  private dark = false;

  attach(host: HTMLElement): () => void {
    this.host = host;
    this.start();
    const resize = () => {
      this.size = [0, 0];
      this.placed = false;
      this.wake();
    };
    const move = (e: PointerEvent | DragEvent) => this.follow(e.clientX, e.clientY);
    const leave = () => {
      this.pointer = null;
      this.wake();
    };
    const wake = () => {
      this.lastSeen = performance.now();
      this.wake();
    };
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', move);
    window.addEventListener('dragover', move);
    window.addEventListener('keydown', wake);
    window.addEventListener('focus', wake);
    document.documentElement.addEventListener('pointerleave', leave);
    const theme = new MutationObserver(() => {
      this.dark = document.documentElement.classList.contains('dark');
      this.wake();
    });
    theme.observe(document.documentElement, { attributeFilter: ['class'] });
    this.dark = document.documentElement.classList.contains('dark');
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('dragover', move);
      window.removeEventListener('keydown', wake);
      window.removeEventListener('focus', wake);
      document.documentElement.removeEventListener('pointerleave', leave);
      theme.disconnect();
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.stop();
      this.host = null;
    };
  }

  private start(flat = false): void {
    if (!this.host) return;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    const { tone } = layButterfly();
    try {
      this.renderer = flat ? new FlatRenderer(canvas, tone) : new ScaleRenderer(canvas, tone);
    } catch (err) {
      if (flat) return;
      console.info('[Morpho] drawing without WebGL:', err);
      this.start(true);
      return;
    }
    canvas.addEventListener('webglcontextlost', () => {
      if (this.canvas !== canvas) return;
      this.stop();
      this.losses++;
      window.setTimeout(() => this.start(this.losses > 2), 400);
    });
    this.host.replaceChildren(canvas);
    this.canvas = canvas;
    this.size = [0, 0];
    this.contents.forEach((content, i) => content.url && this.load(i, content.url));
    this.resting = false;
    this.wake();
  }

  private stop(): void {
    const { renderer, canvas } = this;
    this.renderer = this.canvas = null;
    renderer?.dispose();
    canvas?.remove();
  }

  /** Where the form is in the window, for what unfolds out of it. */
  where(): { x: number; y: number } | null {
    return this.current && { x: this.spotGoal.x, y: this.spotGoal.y };
  }

  /** While something else covers the window there is nothing to draw. */
  cover(covered: boolean): void {
    this.hidden = covered;
    this.wake();
  }

  enter(slot: Slot): () => void {
    this.slots.push(slot);
    this.placed = false;
    this.wake();
    return () => {
      this.slots.splice(this.slots.indexOf(slot), 1);
      this.wake();
    };
  }

  /** The slot has moved, or shows something else. */
  changed(): void {
    this.placed = false;
    this.wake();
  }

  /** Shows a form on the way from one format to another, while the format wheel is turned. */
  between(a: FormOf, b: FormOf, share: number): void {
    const { subject } = this;
    if (!subject?.from) return;
    const [ra, rb] = [outlineOf(a.format, a.category), outlineOf(b.format, b.category)];
    this.mixed ??= new Float32Array(OUTLINE_POINTS);
    for (let i = 0; i < OUTLINE_POINTS; i++) this.mixed[i] = ra[i] + (rb[i] - ra[i]) * share;
    layForm(this.swarm.goal, this.mixed, share < 0.5 ? a.category : b.category);
    const [wa, wb] = [wavelengthOf(a.format, a.category), wavelengthOf(b.format, b.category)];
    this.contents[this.pair * 2 + 1].waveGoal = wa + (wb - wa) * share;
    this.resting = false;
    this.wake();
  }

  /** Whether a point of the window is on the form. */
  private touches(x: number, y: number): [number, number] | null {
    if (!this.current) return null;
    const at = this.toForm(x, y);
    const [rx, ry] = this.subject?.from ? [1.12, 1.12] : BUTTERFLY_REACH;
    return (at[0] / rx) ** 2 + (at[1] / ry) ** 2 < 1 ? at : null;
  }

  poke(x: number, y: number): boolean {
    const at = this.touches(x, y);
    if (!at) return false;
    this.swarm.poke(at[0], at[1], 1);
    this.flutter = 1;
    this.resting = false;
    this.wake();
    return true;
  }

  /** The first touch already leaves a mark. */
  press(x: number, y: number): void {
    const at = this.touches(x, y);
    if (!at) return;
    this.swarm.poke(at[0], at[1], 0.22);
    this.resting = false;
    this.wake();
  }

  /** Turns the form with the hand; it swings back when let go. */
  grab(x: number, y: number): { move: (x: number, y: number) => void; release: () => void } | null {
    if (!this.touches(x, y) || calm()) return null;
    this.spinning = true;
    let [px, py, pt] = [x, y, performance.now()];
    const [ax, ay] = this.spin;
    const soften = (v: number) => (1.25 * v * 0.62) / (1.25 + Math.abs(v) * 0.62);
    let [sumX, sumY] = [0, 0];
    return {
      move: (nx, ny) => {
        const now = performance.now();
        sumX += (ny - py) * 0.011;
        sumY += (nx - px) * 0.011;
        const [toX, toY] = [soften(sumX), soften(sumY)];
        const dt = Math.max(0.008, (now - pt) / 1000);
        ax.speed = ax.speed * 0.5 + ((toX - ax.value) / dt) * 0.5;
        ay.speed = ay.speed * 0.5 + ((toY - ay.value) / dt) * 0.5;
        [ax.value, ay.value] = [toX, toY];
        [px, py, pt] = [nx, ny, now];
        this.wake();
      },
      release: () => {
        this.spinning = false;
        if (performance.now() - pt > 80) ax.speed = ay.speed = 0;
        ax.speed = Math.max(-9, Math.min(9, ax.speed));
        ay.speed = Math.max(-9, Math.min(9, ay.speed));
        this.wake();
      },
    };
  }

  private toForm(clientX: number, clientY: number): [number, number] {
    const { x, y, unit } = this.spot;
    const [u, v] = [(clientX - x) / unit, -(clientY - y) / unit];
    // Back through the rotation, onto the plane of the form
    const [rx, , rz] = this.pose.map((p) => p.value);
    const down = v / Math.max(0.4, Math.cos(rx));
    return [u * Math.cos(rz) + down * Math.sin(rz), down * Math.cos(rz) - u * Math.sin(rz)];
  }

  private follow(x: number, y: number): void {
    const now = performance.now();
    const before = this.pointer;
    this.pointer = { x, y, at: now };
    this.lastSeen = now;
    if (before && this.current && !this.spinning) {
      const dt = Math.max(0.004, (now - before.at) / 1000);
      const { wind } = this.swarm;
      const limit = (v: number) => Math.max(-7, Math.min(7, v));
      wind.x += (limit((x - before.x) / this.spot.unit / dt) - wind.x) * 0.4;
      wind.y += (limit(-(y - before.y) / this.spot.unit / dt) - wind.y) * 0.4;
    }
    if (this.current) {
      const [fx, fy] = this.toForm(x, y);
      if (Math.abs(fx) < 1.9 && Math.abs(fy) < 1.9) this.resting = false;
    }
    this.wake();
  }

  wake(): void {
    if (!this.frame && this.host) this.frame = requestAnimationFrame(this.tick);
  }

  private load(index: number, url: string): void {
    const content = this.contents[index];
    loadPicture(url)
      .then((image) => {
        if (content.url !== url) return;
        this.renderer?.setPicture(index, image);
        content.loaded = true;
        this.wake();
      })
      .catch(() => {}); // the plain form is shown instead
  }

  private fill(index: number, form: FormOf | undefined, url: string | null, fresh: boolean): void {
    const content = this.contents[index];
    content.waveGoal = form ? wavelengthOf(form.format, form.category) : BUTTERFLY_BLUE;
    if (fresh) content.wave = content.waveGoal;
    content.winged = !form;
    if (content.url === url && !fresh) return;
    content.url = url;
    content.loaded = false;
    if (fresh) content.shown = 0;
    if (url) this.load(index, url);
  }

  private lay(subject: Subject): void {
    const { goal } = this.swarm;
    const form = subject.to ?? subject.from;
    if (form) {
      layForm(goal, outlineOf(form.format, form.category), form.category);
    } else {
      const { layout } = layButterfly();
      for (const part of ['x', 'y', 'z', 'dir', 'pitch', 'size', 'aspect', 'wing'] as const) goal[part].set(layout[part]);
    }
  }

  /** Brings the scales in line with what the pages say. */
  private sync(): void {
    if (this.placed && (this.slots[this.slots.length - 1] ?? null) === this.current && (this.current?.subject ?? null) === this.subject) return;
    const { swarm } = this;
    const slot = this.slots[this.slots.length - 1] ?? null;
    this.placed = true;
    if (!slot) {
      if (this.current) swarm.leave();
      this.current = this.subject = null;
      this.resting = false;
      return;
    }
    const box = slot.el.getBoundingClientRect();
    const { subject } = slot;
    const reach = subject.from ? FORM_REACH : BUTTERFLY_REACH;
    const goal = { x: box.left + box.width / 2, y: box.top + box.height / 2, unit: Math.max(20, Math.min(box.width / 2 / reach[0], box.height / 2 / reach[1])) };
    const before = this.subject;
    const arriving = !before;
    const moved = this.current !== slot;
    if (arriving) {
      this.spot = { ...goal };
    } else if (moved || Math.abs(goal.unit / this.spotGoal.unit - 1) > 0.25) {
      // Seen from the new place, the scales are still where they were
      swarm.rebase((this.spot.x - goal.x) / goal.unit, (goal.y - this.spot.y) / goal.unit, this.spot.unit / goal.unit);
      this.spot = { ...goal };
    }
    this.spotGoal = goal;
    if (this.size[0] === 0) this.spot = { ...goal };
    this.current = slot;
    if (before === subject) return;
    this.subject = subject;
    this.resting = false;
    swarm.reaching = Boolean(subject.reaching);
    swarm.working = Boolean(subject.working);

    const progress = Math.min(1, Math.max(0, subject.progress ?? 0));
    const target = subject.to ?? subject.from;
    if (arriving || before.id !== subject.id || Boolean(before.from) !== Boolean(subject.from)) {
      this.pair = 1 - this.pair;
      const at = this.pair * 2;
      this.fill(at, subject.from, subject.pictureFrom ?? null, true);
      this.fill(at + 1, target, subject.pictureTo ?? null, true);
      const changes = !arriving && Boolean(before.from) !== Boolean(subject.from);
      this.lay(subject);
      swarm.show(at, at + 1, progress === 1, arriving ? 0 : changes ? 0.34 : 0.42);
      if (arriving) swarm.scatter();
      else if (moved || changes) swarm.fly(changes ? 0.85 : 0.5);
      if (progress < 1) swarm.progressGoal = progress;
      const [rx, ry, rz] = subject.from ? [-0.1, 0, 0] : [-0.5, 0, -0.13];
      [this.pose[0].goal, this.pose[1].goal, this.pose[2].goal] = [rx, ry, rz];
      return;
    }
    const at = this.pair * 2;
    this.fill(at, subject.from, subject.pictureFrom ?? null, false);
    this.fill(at + 1, target, subject.pictureTo ?? null, false);
    const form = before.to ?? before.from;
    if (form?.format !== target?.format || form?.category !== target?.category) this.lay(subject);
    if (progress > 0 && progress < swarm.progressGoal) swarm.progress = 0; // another run
    swarm.progressGoal = progress;
  }

  private measure(): void {
    const [w, h] = [this.host!.clientWidth, this.host!.clientHeight];
    if (w === this.size[0] && h === this.size[1]) return;
    this.size = [w, h];
    const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MOST_PIXELS / Math.max(1, w * h))) * QUALITY[this.quality];
    this.renderer?.resize(w, h, density);
  }

  /** Too slow for a while: fewer pixels. If that does not help, only what has to move does. */
  private watchPace(dt: number): void {
    this.slowFor = dt > 1 / 40 ? this.slowFor + 1 : Math.max(0, this.slowFor - 2);
    if (this.slowFor < 26) return;
    this.slowFor = 0;
    if (this.quality < QUALITY.length - 1) {
      this.quality++;
      this.size = [0, 0];
      this.measure();
    } else if (dt > 1 / 14) this.slow = true;
  }

  private readonly tick = (time: number): void => {
    this.frame = 0;
    const { renderer, swarm, host } = this;
    if (!renderer || !host || this.hidden) {
      this.last = 0;
      return;
    }
    const gap = this.last ? (time - this.last) / 1000 : 0;
    const dt = gap ? Math.min(0.05, gap) : 1 / 60;
    this.last = time;
    if (gap && gap < 0.5) this.watchPace(gap);
    this.sync();
    this.measure();
    const still = calm();
    const near = (rate: number) => (still ? 1 : 1 - Math.exp(-dt * rate));
    let moving = false;

    // Follows the layout closely, but not in jumps
    for (const part of ['x', 'y', 'unit'] as const) {
      const left = this.spotGoal[part] - this.spot[part];
      this.spot[part] = Math.abs(left) < 0.05 ? this.spotGoal[part] : this.spot[part] + left * near(16);
      moving ||= left !== 0;
    }
    const there = this.current ? 1 : 0;
    this.presence += (there - this.presence) * near(there ? 3 : 9);
    if (Math.abs(there - this.presence) < 0.004) this.presence = there;
    else moving = true;
    for (const content of this.contents) {
      const [wave, shown] = [content.waveGoal - content.wave, (content.loaded ? 1 : 0) - content.shown];
      content.wave += wave * near(11);
      content.shown = Math.abs(shown) < 0.01 ? (content.loaded ? 1 : 0) : content.shown + shown * near(6);
      moving ||= Math.abs(wave) > 0.2 || shown !== 0;
    }

    // The light, and which way the form leans, follow the pointer
    const { pointer } = this;
    const [w, h] = this.size;
    const lx = pointer ? Math.max(-1.6, Math.min(1.6, (pointer.x - this.spot.x) / (w * 0.32))) : REST_LIGHT[0];
    const ly = pointer ? Math.max(-1.6, Math.min(1.6, -(pointer.y - this.spot.y) / (h * 0.36))) : REST_LIGHT[1];
    [lx, ly].forEach((goal, i) => {
      const left = goal - this.light[i];
      this.light[i] += left * near(7);
      moving ||= Math.abs(left) > 0.01;
    });
    if (still) for (const p of [...this.pose, ...this.spin]) p.jump();
    else {
      for (const p of this.pose) moving = p.step(dt) > 0.004 || moving;
      if (!this.spinning) for (const p of this.spin) moving = p.step(dt) > 0.004 || moving;
    }

    // The butterfly basks: opens and closes its wings, until nobody is there any more
    const winged = Boolean(this.current && this.subject && !this.subject.from);
    const awake = winged && !still && !this.slow && document.hasFocus() && performance.now() - this.lastSeen < TIRED;
    this.flapping += ((awake ? 1 : 0) - this.flapping) * near(1.6);
    if (this.flapping < 0.004) this.flapping = 0;
    this.flapTime += dt * (0.4 + 0.6 * this.flapping);
    this.flutter = still ? 0 : this.flutter * Math.exp(-dt * 1.5);
    this.flutterTime += dt * 24;
    const open = 0.5 - 0.5 * Math.cos((this.flapTime / 4.2) * Math.PI * 2);
    const flap = 0.2 + this.flapping * 0.62 * open ** 1.7 + this.flutter * 0.42 * (1 + Math.sin(this.flutterTime));
    const flapSpeed = (flap - this.lastFlap) / dt;
    this.lastFlap = flap;
    if (winged && (this.flapping > 0 || this.flutter > 0.01)) moving = true;

    let data: Float32Array | null = null;
    if (!this.resting) {
      swarm.pointer = null;
      if (pointer && this.current && !this.spinning && (!this.slow || swarm.reaching)) {
        const [x, y] = this.toForm(pointer.x, pointer.y);
        if (swarm.reaching || (Math.abs(x) < 1.7 && Math.abs(y) < 1.7)) swarm.pointer = { x, y };
      }
      if (still) swarm.settle();
      this.resting = !swarm.step(still ? 0.0001 : dt, time / 1000) || still;
      data = swarm.data;
      moving ||= !this.resting;
    }

    if (!this.current && this.presence === 0 && this.resting) {
      renderer.clear();
      this.last = 0;
      return;
    }
    const scene: Scene = {
      ...this.spot,
      pose: [
        this.pose[0].value + this.spin[0].value - (still ? 0 : this.light[1] * 0.07),
        this.pose[1].value + this.spin[1].value + (still ? 0 : this.light[0] * 0.11),
        this.pose[2].value,
      ],
      light: this.light,
      flap,
      flapSpeed: Math.max(-0.35, Math.min(0.35, flapSpeed * 0.09)),
      contents: this.contents,
      main: this.pair * 2 + (swarm.progress > 0.5 ? 1 : 0),
      dark: this.dark,
      presence: this.presence,
    };
    renderer.draw(scene, data);
    if (moving) this.wake();
    else this.last = 0;
  };
}

export const stage = new Stage();
