import type { FormatCategory } from '../../shared/types';
import { Field, NEAR_POSE, nearView, type Near } from './field';
import { FlatRenderer } from './flatRenderer';
import { PARTS, layButterfly, layForm } from './layouts';
import { drawLook, isDrawn, wordsOf } from './looks';
import { CONTENTS, ScaleRenderer, type Content, type ScaleRendering, type Scene } from './scaleRenderer';
import { OUTLINE_POINTS, outlineOf } from './shapes';
import { wavelengthOf } from './structure';
import { Swarm } from './swarm';
import { matrixOf, planeAt } from './view';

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
  /** Seen from so close that the scales fill the window. */
  near?: Near;
  /** Close by: the whole wing takes the colour of this. */
  colour?: FormOf | null;
}

/** A place in a page where the form can be. */
export interface Slot {
  el: HTMLElement;
  subject: Subject;
}

const BUTTERFLY_BLUE = 471;
const REST_LIGHT: [number, number] = [-0.5, 0.75];
const NEAR_LIGHT: [number, number] = [-0.25, 0.75];
/** How much of a form is covered by a picture, in pictures per unit. */
const FORM_FILL = 0.42;
/** Close by a picture fills its place, but no more of it is cut off than this. */
const MOST_ZOOM = 1.6;
/** Half the room that a form and the butterfly need, in units. */
const FORM_REACH = [1.24, 1.24] as const;
const BUTTERFLY_REACH = [1.36, 1.06] as const;
const MOST_PIXELS = 3_600_000;
const QUALITY = [1, 0.8, 0.62, 0.5];
/** After this long without the pointer or the keys, the wings are still. */
const TIRED = 45_000;
const PICTURE_SIZE = 1600;

export const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const pictures = new Map<string, Promise<ImageBitmap>>();

function loadPicture(url: string): Promise<ImageBitmap> {
  let picture = pictures.get(url);
  if (picture) return picture;
  picture = (async () => {
    if (isDrawn(url)) return drawLook(url);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status}`);
    const image = new Image();
    image.src = URL.createObjectURL(await response.blob());
    try {
      await image.decode();
      const [w, h] = [image.naturalWidth || 512, image.naturalHeight || 512];
      const shrink = Math.min(1, PICTURE_SIZE / Math.max(w, h));
      return await createImageBitmap(image, { resizeWidth: Math.max(1, Math.round(w * shrink)), resizeHeight: Math.max(1, Math.round(h * shrink)), resizeQuality: 'high', premultiplyAlpha: 'premultiply' });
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
  atGoal: Content['at'];
  url: string | null;
  loaded: boolean;
  /** Words or bars instead of a picture: they have to be seen whole. */
  drawn: boolean;
  /** Width by height. */
  aspect: number;
}

const waveOf = (form: FormOf | null | undefined) => (form ? wavelengthOf(form.format, form.category) : BUTTERFLY_BLUE);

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
  private readonly contents: Shown[] = Array.from({ length: CONTENTS }, () => ({
    wave: 468, waveGoal: 468, shown: 0, url: null, loaded: false, drawn: false, aspect: 1, at: { x: 0, y: 0, perX: 1, perY: 1 }, atGoal: { x: 0, y: 0, perX: 1, perY: 1 },
  }));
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
  private field: Field | null = null;
  private nearness = 0;
  private lamp = 1;
  private breath = 0;
  private breathTime = 0;
  private flapTime = 0;
  private flapping = 0;
  private flutter = 0;
  private flutterTime = 0;
  private lastFlap = 0.2;
  private lastSeen = performance.now();
  private mixed: Float32Array | null = null;
  private frame = 0;
  private pause = 0;
  private last = 0;
  private resting = true;
  private placed = false;
  private size = [0, 0];
  private quality = 0;
  /** The one that the canvas has now. */
  private drawn = 0;
  private slowFor = 0;
  /** Even so it is too slow: only what has to move does. */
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
      if (!this.unmoved) this.wake();
    };
    const wake = () => {
      this.lastSeen = performance.now();
      if (!this.unmoved) this.wake();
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
    try {
      this.renderer = flat ? new FlatRenderer(canvas) : new ScaleRenderer(canvas);
    } catch (err) {
      if (flat) return;
      console.info('[Mutabo] drawing without WebGL:', err);
      this.start(true);
      return;
    }
    canvas.addEventListener('webglcontextlost', () => {
      if (this.canvas !== canvas) return;
      this.stop();
      this.losses++;
      window.setTimeout(() => this.start(this.losses > 2), 400);
    });
    if (this.renderer.costly) {
      this.quality = QUALITY.length - 1;
      document.documentElement.dataset.pace = 'slow';
    }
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
    const wave = waveOf(a) + (waveOf(b) - waveOf(a)) * share;
    this.contents[this.pair * 2 + 1].waveGoal = wave;
    this.resting = false;
    this.wake();
    if (subject.near) {
      this.field?.lay(this.swarm.goal, subject.near, wave - waveOf(subject.from), 0);
      return;
    }
    const [ra, rb] = [outlineOf(a.format, a.category), outlineOf(b.format, b.category)];
    this.mixed ??= new Float32Array(OUTLINE_POINTS);
    for (let i = 0; i < OUTLINE_POINTS; i++) this.mixed[i] = ra[i] + (rb[i] - ra[i]) * share;
    layForm(this.swarm.goal, this.mixed, share < 0.5 ? a.category : b.category);
  }

  /** A ring runs over the scales from here. */
  ring(x: number, y: number, strength: number): void {
    if (!this.current || calm()) return;
    const at = this.toForm(x, y);
    this.swarm.ripple(at[0], at[1], strength);
    this.resting = false;
    this.wake();
  }

  /** Whether a point of the window is on the form. */
  private touches(x: number, y: number): [number, number] | null {
    if (!this.current) return null;
    const at = this.toForm(x, y);
    if (this.subject?.near) return at;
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
    if (this.subject?.near || !this.touches(x, y) || calm()) return null;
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
    const pose = this.pose.map((p) => p.value) as unknown as [number, number, number];
    return planeAt({ ...this.spot, pose }, matrixOf(pose), clientX, clientY);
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
    if (this.unmoved) return;
    if (this.current) {
      const [fx, fy] = this.toForm(x, y);
      if (Math.abs(fx) < 1.9 && Math.abs(fy) < 1.9) this.resting = false;
    }
    this.wake();
  }

  /** Whether the form takes no notice of the pointer and the keys, because every step of the pointer would be another frame. */
  private get unmoved(): boolean {
    return Boolean(this.renderer?.costly) && !this.swarm.reaching;
  }

  wake(): void {
    if (!this.frame && !this.pause && this.host) this.frame = requestAnimationFrame(this.tick);
  }

  /** The conversion needs the processor, too: after each frame it has twice the time that the frame took. */
  private makeWay(began: number): void {
    this.pause = window.setTimeout(() => {
      this.pause = window.setTimeout(() => {
        this.pause = 0;
        this.wake();
      }, (performance.now() - began) * 2);
    });
  }

  private load(index: number, url: string, format?: string): void {
    const content = this.contents[index];
    loadPicture(url)
      // Damaged, or nothing here can read it
      .catch((err: unknown) => {
        if (!format || !this.subject?.near) throw err;
        content.drawn = true;
        return drawLook(wordsOf(format));
      })
      .then((image) => {
        if (content.url !== url) return;
        this.renderer?.setPicture(index, image);
        content.aspect = image.width / image.height;
        content.loaded = true;
        this.hang(content, this.subject, content.shown < 0.05);
        this.wake();
      })
      .catch(() => {}); // the plain form is shown instead
  }

  private fill(index: number, form: FormOf | undefined, url: string | null, fresh: boolean): void {
    const content = this.contents[index];
    content.waveGoal = waveOf(form);
    if (fresh) content.wave = content.waveGoal;
    if (content.url === url && !fresh) return;
    content.url = url;
    content.drawn = isDrawn(url);
    // Until the next picture is there, the last one stays
    if (fresh || !url) content.loaded = false;
    if (fresh) content.shown = 0;
    if (url) this.load(index, url, form?.format);
  }

  /** Puts a picture where it belongs: over the whole form, or over the part of the wing that is not kept for words. */
  private hang(content: Shown, subject: Subject | null, atOnce: boolean): void {
    const { aspect } = content;
    const { near } = subject ?? {};
    if (near && this.field) {
      const [w, h] = [this.host!.clientWidth, this.host!.clientHeight];
      const { drawn } = content;
      const [right, bottom] = [near.margin === 'side' ? w - near.room + 30 : w, near.margin === 'foot' ? h - near.room + 30 : h];
      const { part } = this.field;
      const place = drawn ? part.call(this.field, 34 + (near.left ?? 0), 78, right - 74, bottom - 40) : part.call(this.field, 0, 0, right, bottom);
      const whole = Math.min(place.w, place.h * aspect);
      const width = drawn ? whole : Math.min(Math.max(place.w, place.h * aspect), whole * MOST_ZOOM);
      content.atGoal = { x: place.x, y: place.y, perX: 1 / width, perY: aspect / width };
    } else {
      content.atGoal = { x: 0, y: 0, perX: aspect > 1 ? FORM_FILL / aspect : FORM_FILL, perY: aspect > 1 ? FORM_FILL : FORM_FILL * aspect };
    }
    if (atOnce) content.at = { ...content.atGoal };
  }

  private lay(subject: Subject): void {
    const { goal } = this.swarm;
    const form = subject.to ?? subject.from;
    if (subject.near) {
      const [from, to] = [waveOf(subject.from), waveOf(form)];
      this.field!.lay(goal, subject.near, to - from, subject.colour ? waveOf(subject.colour) - from : 0);
    } else if (form) {
      layForm(goal, outlineOf(form.format, form.category), form.category);
    } else {
      const layout = layButterfly();
      for (const part of PARTS) goal[part].set(layout[part]);
    }
  }

  /** Brings the scales in line with what the pages say. */
  private sync(): void {
    if (this.placed && (this.slots[this.slots.length - 1] ?? null) === this.current && (this.current?.subject ?? null) === this.subject) return;
    const { swarm } = this;
    const slot = this.slots[this.slots.length - 1] ?? null;
    this.placed = true;
    this.host!.parentElement!.dataset.margin = slot?.subject.near?.margin ?? '';
    if (!slot) {
      if (this.current) swarm.leave();
      this.current = this.subject = null;
      this.resting = false;
      return;
    }
    const { subject } = slot;
    const { near } = subject;
    const [width, height] = [Math.max(1, this.host!.clientWidth), Math.max(1, this.host!.clientHeight)];
    let goal: typeof this.spotGoal;
    let another = false; // size of the window
    if (near) {
      const { x, y, unit } = nearView(width, height);
      goal = { x, y, unit };
      if (!this.field?.fits(width, height)) {
        this.field = new Field(width, height);
        another = true;
      }
      swarm.near = width / unit / 2;
    } else {
      const box = slot.el.getBoundingClientRect();
      const reach = subject.from ? FORM_REACH : BUTTERFLY_REACH;
      goal = { x: box.left + box.width / 2, y: box.top + box.height / 2, unit: Math.max(20, Math.min(box.width / 2 / reach[0], box.height / 2 / reach[1])) };
      swarm.near = 0;
    }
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
    if (before === subject) {
      if (!another) return;
      this.lay(subject);
      for (const content of this.contents) this.hang(content, subject, true);
      this.resting = false;
      return;
    }
    this.subject = subject;
    this.resting = false;
    swarm.reaching = Boolean(subject.reaching);
    swarm.working = Boolean(subject.working);

    const progress = Math.min(1, Math.max(0, subject.progress ?? 0));
    const target = subject.to ?? subject.from;
    const closer = !arriving && Boolean(before.near) !== Boolean(near);
    if (arriving || closer || before.id !== subject.id || Boolean(before.from) !== Boolean(subject.from)) {
      this.pair = 1 - this.pair;
      const at = this.pair * 2;
      this.fill(at, subject.from, subject.pictureFrom ?? null, true);
      this.fill(at + 1, target, subject.pictureTo ?? null, true);
      const changes = !arriving && (closer || Boolean(before.from) !== Boolean(subject.from));
      this.lay(subject);
      for (const k of [at, at + 1]) this.hang(this.contents[k], subject, true);
      // What was dropped on the wing spreads from there
      const pointed = near && this.pointer && performance.now() - this.pointer.at < 1500 ? this.toForm(this.pointer.x, this.pointer.y) : [0, 0];
      const origin = near && !closer ? { x: pointed[0], y: pointed[1] } : undefined;
      swarm.show(at, at + 1, progress === 1, arriving ? 0 : origin ? 0.8 : changes ? 0.34 : 0.42, origin);
      if (arriving) swarm.scatter();
      else if (closer || (!near && (moved || changes))) swarm.fly(closer && near ? 0.3 : changes ? 0.85 : 0.5);
      if (progress < 1) swarm.progressGoal = progress;
      const [rx, ry, rz] = near ? NEAR_POSE : subject.from ? [-0.1, 0, 0] : [-0.5, 0, -0.13];
      [this.pose[0].goal, this.pose[1].goal, this.pose[2].goal] = [rx, ry, rz];
      return;
    }
    const at = this.pair * 2;
    this.fill(at, subject.from, subject.pictureFrom ?? null, false);
    this.fill(at + 1, target, subject.pictureTo ?? null, false);
    const form = before.to ?? before.from;
    const recoloured = before.colour?.format !== subject.colour?.format;
    if (another || recoloured || form?.format !== target?.format || form?.category !== target?.category || before.near?.margin !== near?.margin || before.near?.room !== near?.room || before.near?.left !== near?.left) {
      this.lay(subject);
      for (const content of this.contents) this.hang(content, subject, another);
    }
    if (recoloured) {
      const from = this.pointer ? this.toForm(this.pointer.x, this.pointer.y) : [0, 0];
      swarm.colour(from[0], from[1]);
    }
    if (progress > 0 && progress < swarm.progressGoal) swarm.progress = 0; // another run
    swarm.progressGoal = progress;
  }

  private measure(quality = this.quality): void {
    const [w, h] = [this.host!.clientWidth, this.host!.clientHeight];
    if (w === this.size[0] && h === this.size[1] && quality === this.drawn) return;
    this.size = [w, h];
    this.drawn = quality;
    const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MOST_PIXELS / Math.max(1, w * h))) * QUALITY[quality];
    this.renderer?.resize(w, h, density);
  }

  /** Too slow for a while: fewer pixels. If that does not help, only what has to move does. */
  private watchPace(dt: number): void {
    this.slowFor = dt > 1 / 40 ? this.slowFor + 1 : Math.max(0, this.slowFor - 2);
    if (this.slowFor < 26) return;
    this.slowFor = 0;
    if (this.quality < QUALITY.length - 1) {
      this.quality++;
      document.documentElement.dataset.pace = 'slow';
      this.size = [0, 0];
      this.measure();
    } else if (dt > 1 / 14) this.slow = true;
  }

  private readonly tick = (time: number): void => {
    this.frame = 0;
    const began = performance.now();
    const { renderer, swarm, host } = this;
    if (!renderer || !host || this.hidden) {
      this.last = 0;
      return;
    }
    const gap = this.last ? (time - this.last) / 1000 : 0;
    const dt = gap ? Math.min(renderer.costly ? 0.2 : 0.05, gap) : 1 / 60;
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
    const close = Boolean(this.current && this.subject?.near);
    const there = this.current && !close ? 1 : 0;
    this.presence += (there - this.presence) * near(there ? 3 : 9);
    if (Math.abs(there - this.presence) < 0.004) this.presence = there;
    else moving = true;
    for (const content of this.contents) {
      const [wave, shown] = [content.waveGoal - content.wave, (content.loaded ? 1 : 0) - content.shown];
      content.wave += wave * near(11);
      content.shown = Math.abs(shown) < 0.01 ? (content.loaded ? 1 : 0) : content.shown + shown * near(6);
      moving ||= Math.abs(wave) > 0.2 || shown !== 0;
      for (const part of ['x', 'y', 'perX', 'perY'] as const) {
        const left = content.atGoal[part] - content.at[part];
        content.at[part] += left * near(6);
        moving ||= Math.abs(left) > 0.0008;
      }
    }
    const pictured = close && this.contents[this.pair * 2].loaded;
    const lamp = close && this.dark ? (pictured ? 0.74 : 0.46) : 1;
    this.nearness += ((close ? 1 : 0) - this.nearness) * near(6);
    this.lamp += (lamp - this.lamp) * near(6);
    moving ||= Math.abs(lamp - this.lamp) > 0.004 || Math.abs((close ? 1 : 0) - this.nearness) > 0.004;

    // The light, and which way the form leans, follow the pointer
    const pointer = this.unmoved ? null : this.pointer;
    const [w, h] = this.size;
    let [lx, ly] = close ? NEAR_LIGHT : REST_LIGHT;
    if (pointer) {
      const [px, py] = [Math.max(-1.6, Math.min(1.6, (pointer.x - this.spot.x) / (w * 0.32))), Math.max(-1.6, Math.min(1.6, -(pointer.y - this.spot.y) / (h * 0.36)))];
      [lx, ly] = close ? [px * 0.5, 0.35 + py * 0.32] : [px, py];
    }
    if (close) {
      // As if clouds went by
      lx += this.breath * 0.42 * Math.sin(this.breathTime * 0.37);
      ly += this.breath * 0.2 * Math.sin(this.breathTime * 0.29 + 1);
    }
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
    const winged = Boolean(this.current && this.subject && !this.subject.from && !close);
    const awake = !still && !this.slow && !renderer.costly && document.hasFocus() && performance.now() - this.lastSeen < TIRED;
    const breath = close && awake ? (pictured ? 0.5 : 1) : 0;
    this.breath += (breath - this.breath) * near(1.6);
    if (this.breath < 0.004) this.breath = 0;
    this.breathTime += dt * (0.4 + 0.6 * this.breath);
    if (this.breath > 0) moving = true;
    this.flapping += ((winged && awake ? 1 : 0) - this.flapping) * near(1.6);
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
      this.resting = !swarm.step(still ? 0.0001 : dt, renderer.costly ? 0 : time / 1000) || still;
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
        this.pose[0].value + this.spin[0].value - (still ? 0 : this.light[1] * (close ? 0.02 : 0.07)),
        this.pose[1].value + this.spin[1].value + (still ? 0 : this.light[0] * (close ? 0.025 : 0.11)),
        this.pose[2].value,
      ],
      light: this.light,
      flap,
      flapSpeed: Math.max(-0.35, Math.min(0.35, flapSpeed * 0.09)),
      contents: this.contents,
      main: this.pair * 2 + (swarm.progress > 0.5 ? 1 : 0),
      dark: this.dark,
      presence: this.presence,
      near: this.nearness,
      lamp: this.lamp,
      time: this.breathTime,
      breath: this.breath,
    };
    // What has come to rest is drawn once more, with every pixel
    if (renderer.costly && (still || !(moving || this.spinning))) this.measure(0);
    renderer.draw(scene, data);
    if (!moving) this.last = 0;
    else if (renderer.costly && swarm.working) this.makeWay(began);
    else this.wake();
  };
}

export const stage = new Stage();
