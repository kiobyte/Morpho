import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { FormatCategory } from '../../shared/types';
import { FlatRenderer } from './flatRenderer';
import { OUTLINE_POINTS, outlineOf } from './shapes';
import { StageRenderer, type StageRendering } from './stageRenderer';
import { wavelengthOf } from './structure';

export interface FormOf {
  format: string;
  category: FormatCategory;
}

export interface StageHandle {
  /** Shows a form on the way from one format to another, while the format wheel is turned. */
  between: (a: FormOf, b: FormOf, share: number) => void;
}

interface FormStageProps {
  ref?: Ref<StageHandle>;
  /** Whose form this is; another one starts afresh. */
  id: string;
  /** What the file is, and what it will become. The outline is that of the target, the scales are still the source's. */
  from: FormOf;
  to?: FormOf | null;
  /** 0–1: how many scales have turned over. */
  progress?: number;
  pictureFrom?: string | null;
  pictureTo?: string | null;
  /** Files are being dragged over the window: the form reaches for the pointer. */
  reaching?: boolean;
  size: number;
  className?: string;
  /** Called when the form is pressed. */
  onPoke?: () => void;
}

const TAU = Math.PI * 2;
const REST_LIGHT = { x: -0.45, y: 0.62 };
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Pictures are drawn small on the form, so a small copy is enough. */
async function loadPicture(url: string): Promise<ImageBitmap> {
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
}

/** Everything that moves. Runs only while something does. */
class Motion {
  readonly outline = new Float32Array(OUTLINE_POINTS).fill(1);
  private readonly speed = new Float32Array(OUTLINE_POINTS);
  private goal: Float32Array = this.outline.slice();
  shift: [number, number] = [0, 0];
  private shiftSpeed: [number, number] = [0, 0];
  light = { ...REST_LIGHT };
  turn = 0;
  turnGoal = 0;
  waveA = 468;
  waveB = 468;
  waveAGoal = 468;
  waveBGoal = 468;
  ripple = 0;
  pointer: { x: number; y: number } | null = null;
  reaching = false;

  aim(goal: Float32Array): void {
    this.goal = goal;
  }

  /** Jumps to where everything is heading. */
  settle(): void {
    this.outline.set(this.goal);
    this.speed.fill(0);
    this.shift = [0, 0];
    this.turn = this.turnGoal;
    this.waveA = this.waveAGoal;
    this.waveB = this.waveBGoal;
    this.ripple = 0;
  }

  /** Pushes the outline outwards all round. */
  kick(strength: number): void {
    for (let i = 0; i < OUTLINE_POINTS; i++) this.speed[i] += strength;
  }

  poke(x: number, y: number, strength: number): void {
    const at = Math.atan2(y - this.shift[1], x - this.shift[0]);
    for (let i = 0; i < OUTLINE_POINTS; i++) {
      const away = Math.atan2(Math.sin((i / OUTLINE_POINTS) * TAU - at), Math.cos((i / OUTLINE_POINTS) * TAU - at));
      this.speed[i] += strength * Math.exp(-(away * away) / 0.12);
    }
  }

  /** Advances by `dt` seconds; false once everything rests. */
  step(dt: number): boolean {
    let energy = 0;
    const { pointer, reaching } = this;
    const at = pointer ? Math.atan2(pointer.y, pointer.x) : 0;
    const distance = pointer ? Math.hypot(pointer.x, pointer.y) : 0;
    // Files nearby are reached for; an idle pointer at the rim only leaves a small bump
    const pull = pointer ? (reaching ? Math.min(0.55, Math.max(0, distance - 0.75) * 0.6 + 0.12) : 0.07 * Math.exp(-((distance - 1.02) ** 2) / 0.03)) : 0;
    const width = reaching ? 0.09 : 0.07;
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / steps;
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < OUTLINE_POINTS; i++) {
        const before = this.outline[(i + OUTLINE_POINTS - 1) % OUTLINE_POINTS];
        const after = this.outline[(i + 1) % OUTLINE_POINTS];
        let goal = this.goal[i];
        if (pull > 0.001) {
          const angle = (i / OUTLINE_POINTS) * TAU;
          const away = Math.atan2(Math.sin(angle - at), Math.cos(angle - at));
          goal += pull * Math.exp(-(away * away) / width);
        }
        const force = 190 * (goal - this.outline[i]) + 260 * ((before + after) / 2 - this.outline[i] - (this.goalBend(i))) - 13 * this.speed[i];
        this.speed[i] += force * h;
      }
      for (let i = 0; i < OUTLINE_POINTS; i++) {
        this.outline[i] = Math.max(0.15, this.outline[i] + this.speed[i] * h);
        energy = Math.max(energy, Math.abs(this.speed[i]));
      }
      const lean = pointer ? (reaching ? 0.12 : 0.035) / Math.max(1, distance) : 0;
      for (const axis of [0, 1] as const) {
        const goal = pointer ? (axis ? pointer.y : pointer.x) * lean : 0;
        this.shiftSpeed[axis] += (120 * (goal - this.shift[axis]) - 16 * this.shiftSpeed[axis]) * h;
        this.shift[axis] += this.shiftSpeed[axis] * h;
        energy = Math.max(energy, Math.abs(this.shiftSpeed[axis]));
      }
    }
    const near = 1 - Math.exp(-dt * 9);
    const glide = (value: number, goal: number, scale = 1) => {
      energy = Math.max(energy, (Math.abs(goal - value) / scale) * 0.6);
      return value + (goal - value) * near;
    };
    this.light.x = glide(this.light.x, pointer?.x ?? REST_LIGHT.x);
    this.light.y = glide(this.light.y, pointer?.y ?? REST_LIGHT.y);
    this.waveA = glide(this.waveA, this.waveAGoal, 60);
    this.waveB = glide(this.waveB, this.waveBGoal, 60);
    // Scales turn at a steady pace, however unevenly progress is reported
    const left = this.turnGoal - this.turn;
    this.turn += Math.sign(left) * Math.min(Math.abs(left), dt * Math.max(0.5, Math.abs(left) * 3));
    if (left !== 0) energy = 1;
    if (left > 0 && this.turnGoal === 1 && this.turn >= 1) {
      this.ripple = 1;
      this.kick(1.3);
    }
    this.ripple = Math.max(0, this.ripple - dt * 1.1);
    if (this.ripple > 0) energy = 1;
    return energy > 0.0035;
  }

  /** How far the goal itself bends here, so that neighbours only even out what deviates from it. */
  private goalBend(i: number): number {
    const before = this.goal[(i + OUTLINE_POINTS - 1) % OUTLINE_POINTS];
    const after = this.goal[(i + 1) % OUTLINE_POINTS];
    return (before + after) / 2 - this.goal[i];
  }
}

function usePicture(
  renderer: React.RefObject<StageRendering | null>,
  wake: React.RefObject<() => void>,
  side: 'A' | 'B',
  url: string | null,
  flat: boolean
) {
  useEffect(() => {
    let current = true;
    renderer.current?.setPicture(side, null);
    wake.current();
    if (url) {
      loadPicture(url)
        .then((image) => {
          if (current) renderer.current?.setPicture(side, image);
          image.close();
          wake.current();
        })
        .catch(() => {}); // the plain form is shown instead
    }
    return () => {
      current = false;
    };
  }, [renderer, wake, side, url, flat]);
}

/** A file as a body made of scales. Turning them over one by one turns it into another format. */
export function FormStage({
  ref,
  id,
  from,
  to,
  progress = 0,
  pictureFrom = null,
  pictureTo = null,
  reaching = false,
  size,
  className,
  onPoke,
}: FormStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [flat, setFlat] = useState(false);
  const motionRef = useRef<Motion>(null!);
  motionRef.current ??= new Motion();
  const wakeRef = useRef<() => void>(() => {});
  const rendererRef = useRef<StageRendering | null>(null);

  // The renderer and its clock
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: StageRendering;
    try {
      renderer = flat ? new FlatRenderer(canvas) : new StageRenderer(canvas);
    } catch (err) {
      console.info('[Morpho] drawing without WebGL:', err);
      setFlat(true);
      return;
    }
    rendererRef.current = renderer;
    const motion = motionRef.current;
    let frame = 0;
    let last = 0;
    const draw = () => {
      const { outline, shift, light, waveA, waveB, turn, ripple } = motion;
      renderer.draw({ outline, shift, light: [light.x, light.y, 1.1], waveA, waveB, turn, ripple });
    };
    const tick = (now: number) => {
      frame = 0;
      const moving = calm() ? (motion.settle(), false) : motion.step(Math.min(0.05, last ? (now - last) / 1000 : 0.016));
      last = now;
      draw();
      if (moving) frame = requestAnimationFrame(tick);
      else last = 0;
    };
    wakeRef.current = () => {
      frame ||= requestAnimationFrame(tick);
    };
    motion.settle();
    wakeRef.current();
    const lost = (e: Event) => {
      e.preventDefault();
      setFlat(true);
    };
    canvas.addEventListener('webglcontextlost', lost);
    return () => {
      canvas.removeEventListener('webglcontextlost', lost);
      cancelAnimationFrame(frame);
      wakeRef.current = () => {};
      rendererRef.current = null;
    };
  }, [flat]);

  // Light follows the pointer anywhere in the window
  useEffect(() => {
    const motion = motionRef.current;
    motion.reaching = reaching;
    const follow = (e: PointerEvent | DragEvent) => {
      const box = canvasRef.current?.getBoundingClientRect();
      if (!box?.width) return;
      const unit = box.width / 2 / 1.42;
      motion.pointer = { x: (e.clientX - box.left - box.width / 2) / unit, y: -(e.clientY - box.top - box.height / 2) / unit };
      wakeRef.current();
    };
    const leave = () => {
      motion.pointer = null;
      wakeRef.current();
    };
    window.addEventListener('pointermove', follow);
    window.addEventListener('dragover', follow);
    document.documentElement.addEventListener('pointerleave', leave);
    wakeRef.current();
    return () => {
      window.removeEventListener('pointermove', follow);
      window.removeEventListener('dragover', follow);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, [reaching]);

  const target = to ?? from;
  const shownId = useRef(id);
  useEffect(() => {
    const motion = motionRef.current;
    motion.aim(outlineOf(target.format, target.category));
    motion.waveAGoal = wavelengthOf(from.format, from.category);
    motion.waveBGoal = wavelengthOf(target.format, target.category);
    const now = Math.min(1, Math.max(0, progress));
    if (shownId.current !== id) {
      shownId.current = id;
      motion.turn = now;
      motion.outline.set(outlineOf(from.format, from.category));
      motion.kick(0.8);
    } else if (now > 0 && now < motion.turn) {
      motion.turn = 0; // another run
    }
    motion.turnGoal = now;
    wakeRef.current();
  }, [id, from.format, from.category, target.format, target.category, progress]);

  useImperativeHandle(
    ref,
    () => ({
      between: (a, b, share) => {
        const motion = motionRef.current;
        const [ra, rb] = [outlineOf(a.format, a.category), outlineOf(b.format, b.category)];
        motion.aim(ra.map((r, i) => r + (rb[i] - r) * share));
        const [wa, wb] = [wavelengthOf(a.format, a.category), wavelengthOf(b.format, b.category)];
        motion.waveBGoal = wa + (wb - wa) * share;
        wakeRef.current();
      },
    }),
    []
  );

  useEffect(() => wakeRef.current(), [size]);

  usePicture(rendererRef, wakeRef, 'A', pictureFrom, flat);
  usePicture(rendererRef, wakeRef, 'B', pictureTo, flat);

  const density = Math.min(2, window.devicePixelRatio || 1);
  return (
    <canvas
      key={flat ? 'flat' : 'webgl'} // a canvas keeps the kind of context it was first given
      ref={canvasRef}
      width={Math.round(size * density)}
      height={Math.round(size * density)}
      style={{ width: size, height: size, touchAction: 'none' }}
      className={className}
      aria-hidden="true"
      onPointerDown={(e) => {
        const { pointer } = motionRef.current;
        if (e.button !== 0 || !pointer) return;
        motionRef.current.poke(pointer.x, pointer.y, -7);
        motionRef.current.ripple = Math.max(motionRef.current.ripple, 0.75);
        wakeRef.current();
        onPoke?.();
      }}
    />
  );
}
