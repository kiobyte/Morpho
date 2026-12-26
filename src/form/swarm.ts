import { PARTS, SCALES, dice, newLayout, smooth, type Layout } from './layouts';

/** Numbers per scale that go to the renderer: place and direction, pitch, turn, size, width, picture, faces, wing, tone and tint. */
export const STRIDE = 14;

const random = dice(23);
const CHANCE = Float32Array.from({ length: SCALES }, random);
const CHANCE_B = Float32Array.from({ length: SCALES }, random);
const STIFF = Float32Array.from({ length: SCALES }, () => 0.8 + 0.45 * random());

interface Ripple {
  x: number;
  y: number;
  age: number;
  strength: number;
}

const array = () => new Float32Array(SCALES);
/** How wide the front of turning scales is, as a share of the whole way. */
const FRONT = 0.3;

/**
 * Every scale is a weight on springs. Nothing here has a duration: whatever changes, scales set off from where they are, as
 * fast as they are, so that anything can be interrupted by anything else.
 */
export class Swarm {
  /** Where the scales are heading. Written by the stage, read here in every step. */
  readonly goal: Layout = newLayout();
  readonly data = new Float32Array(SCALES * STRIDE);

  private readonly now: Layout = newLayout();
  private readonly speed = { x: array(), y: array(), z: array(), dir: array(), pitch: array(), size: array() };
  private readonly flip = array();
  private readonly flipSpeed = array();
  /** Time until a scale takes notice of something new, and of a new colour. */
  private readonly wait = array();
  private readonly blush = array();

  // Each scale has two faces. After an even number of half turns the first is seen, after an odd number the second
  private readonly faces = [new Uint8Array(SCALES), new Uint8Array(SCALES)];
  private readonly turns = new Int32Array(SCALES);
  /** The number of half turns at which the source is seen; one more shows the result. */
  private readonly base = new Int32Array(SCALES);
  /** What to put on which face as soon as that one is hidden. */
  private readonly after = new Int8Array(SCALES).fill(-1);
  private readonly afterFace = new Uint8Array(SCALES);
  /** When it is a scale's turn, between 0 and 1. */
  private readonly order = array();
  /** The place in the picture that a scale carries. */
  private readonly home = { x: array(), y: array() };

  private ripples: Ripple[] = [];
  /** 0 right after a long flight began, 1 when scales should follow closely again. */
  private pace = 1;
  private hover = 0;

  pointer: { x: number; y: number } | null = null;
  wind = { x: 0, y: 0 };
  reaching = false;
  /** The scales fill the window: how far they can be seen to the side. Otherwise 0. */
  near = 0;
  progress = 0;
  progressGoal = 0;
  working = false;

  constructor() {
    for (let i = 0; i < SCALES; i++) this.now.aspect[i] = 0.6;
  }

  /** New orders for the turn, by where the scales belong now. */
  arrange(): void {
    const { x, y } = this.goal;
    const { near } = this;
    for (let i = 0; i < SCALES; i++) {
      if (near) {
        const across = 0.5 + x[i] / (2 * near) + 0.045 * Math.sin(y[i] * 3.2 + 0.7) + (CHANCE[i] - 0.5) * 0.06;
        this.order[i] = Math.min(1, Math.max(0, across));
        continue;
      }
      const along = 0.5 + (0.5 * (x[i] * 0.92 - y[i] * 0.4)) / 1.18;
      this.order[i] = Math.min(0.985, Math.max(0.012, along * 0.88 + CHANCE[i] * 0.1));
    }
  }

  /**
   * Shows something else. The hidden face gets the new content and turns up; `from` and `to` are places in the renderer's
   * list of contents. It spreads from `origin`, if there is one.
   */
  show(from: number, to: number, done: boolean, spread: number, origin?: { x: number; y: number }): void {
    const { faces, flip, turns, base, after, afterFace, wait, goal } = this;
    this.arrange();
    for (let i = 0; i < SCALES; i++) {
      const seen = Math.round(flip[i] / Math.PI);
      faces[(seen + 1) & 1][i] = done ? to : from;
      turns[i] = seen + 1;
      base[i] = done ? seen : seen + 1;
      after[i] = done ? from : to;
      afterFace[i] = seen & 1;
      const late = origin ? Math.hypot(goal.x[i] - origin.x, goal.y[i] - origin.y) / 1.2 : this.order[i];
      wait[i] = spread * (0.75 * late + 0.25 * CHANCE_B[i]);
    }
    this.progress = this.progressGoal = done ? 1 : 0;
  }

  /** Long way ahead: scales swirl up and take their time. */
  fly(strength: number): void {
    this.pace = 0;
    const { x, y } = this.now;
    const { speed } = this;
    for (let i = 0; i < SCALES; i++) {
      const a = CHANCE[i] * Math.PI * 2;
      speed.x[i] += strength * (Math.cos(a) * 0.9 - y[i] * 1.5);
      speed.y[i] += strength * (Math.sin(a) * 0.9 + x[i] * 1.5);
      speed.z[i] += strength * (1.2 + 3.4 * CHANCE_B[i]);
      speed.pitch[i] += strength * (CHANCE[i] - 0.3) * 9;
    }
  }

  /** Expresses the present state in another place and size on the screen, so that nothing jumps when the stage moves. */
  rebase(dx: number, dy: number, factor: number): void {
    const { now, speed } = this;
    for (let i = 0; i < SCALES; i++) {
      now.x[i] = now.x[i] * factor + dx;
      now.y[i] = now.y[i] * factor + dy;
      now.z[i] *= factor;
      now.size[i] *= factor;
      speed.x[i] *= factor;
      speed.y[i] *= factor;
      speed.z[i] *= factor;
    }
  }

  /** Another colour, spreading from a place. */
  colour(x: number, y: number): void {
    const { goal } = this;
    for (let i = 0; i < SCALES; i++) this.blush[i] = Math.hypot(goal.x[i] - x, goal.y[i] - y) * 0.42 + CHANCE[i] * 0.05;
  }

  /** Comes together out of nothing. */
  scatter(): void {
    const { now, goal, speed } = this;
    if (this.near) {
      // Unfolds from the middle, everyone in place
      for (const part of PARTS) now[part].set(goal[part]);
      for (const part of Object.values(speed)) part.fill(0);
      for (let i = 0; i < SCALES; i++) {
        now.size[i] = 0;
        now.pitch[i] += 1.1;
        now.z[i] -= 0.1;
        this.wait[i] = Math.hypot(goal.x[i], goal.y[i]) * 0.5 + CHANCE[i] * 0.12;
        this.flip[i] = Math.round(this.flip[i] / Math.PI) * Math.PI;
        this.flipSpeed[i] = 0;
      }
      this.home.x.set(goal.x);
      this.home.y.set(goal.y);
      this.pace = 1;
      return;
    }
    for (let i = 0; i < SCALES; i++) {
      const a = CHANCE[i] * Math.PI * 2;
      const far = 1.3 + 1.5 * CHANCE_B[i];
      now.x[i] = goal.x[i] * 0.6 + Math.cos(a) * far;
      now.y[i] = goal.y[i] * 0.6 + Math.sin(a) * far;
      now.z[i] = (CHANCE[i] - 0.4) * 2;
      now.dir[i] = goal.dir[i] + (CHANCE_B[i] - 0.5) * 3;
      now.pitch[i] = goal.pitch[i] + (CHANCE[i] - 0.5) * 3;
      now.size[i] = 0;
      now.aspect[i] = goal.aspect[i];
      now.wing[i] = goal.wing[i];
      now.tone[i] = goal.tone[i];
      now.tint[i] = goal.tint[i];
      this.home.x[i] = goal.x[i];
      this.home.y[i] = goal.y[i];
      this.flip[i] = Math.round(this.flip[i] / Math.PI) * Math.PI + (CHANCE_B[i] - 0.5) * 2;
      speed.x[i] = speed.y[i] = speed.z[i] = speed.dir[i] = speed.pitch[i] = speed.size[i] = this.flipSpeed[i] = 0;
    }
    this.pace = 0;
  }

  /** Everything flies apart and vanishes. */
  leave(): void {
    const { goal, now } = this;
    for (let i = 0; i < SCALES; i++) {
      const away = 1.5 + 0.7 * CHANCE[i];
      goal.x[i] = now.x[i] * away;
      goal.y[i] = now.y[i] * away;
      goal.z[i] = now.z[i] + 0.5 * CHANCE_B[i];
      goal.size[i] = 0;
      this.wait[i] = 0;
    }
  }

  /** Pushed with a finger. */
  poke(x: number, y: number, strength: number): void {
    const { now, speed } = this;
    // Close to the wing the same finger covers fewer scales
    const [reach, push] = this.near ? [0.012, strength * 0.34] : [0.22, strength];
    for (let i = 0; i < SCALES; i++) {
      const [dx, dy] = [now.x[i] - x, now.y[i] - y];
      const far = Math.hypot(dx, dy) + 0.02;
      const force = push * Math.exp(-(far * far) / reach);
      speed.x[i] += (dx / far) * force * 3.2;
      speed.y[i] += (dy / far) * force * 3.2;
      speed.z[i] += force * (1.5 + 3 * CHANCE[i]);
      speed.pitch[i] += force * (6 + 9 * CHANCE_B[i]);
    }
    this.ripple(x, y, strength * 0.7);
  }

  ripple(x: number, y: number, strength: number): void {
    this.ripples = [...this.ripples.slice(-3), { x, y, age: 0, strength }];
  }

  /** Jumps to where everything is heading. */
  settle(): void {
    const { now, goal, speed, flip, turns, faces, after, afterFace } = this;
    for (const part of PARTS) now[part].set(goal[part]);
    for (const part of Object.values(speed)) part.fill(0);
    this.progress = this.progressGoal;
    this.applyProgress();
    for (let i = 0; i < SCALES; i++) {
      flip[i] = turns[i] * Math.PI;
      if (after[i] >= 0) faces[afterFace[i]][i] = after[i];
      after[i] = -1;
    }
    this.home.x.set(goal.x);
    this.home.y.set(goal.y);
    this.flipSpeed.fill(0);
    this.wait.fill(0);
    this.blush.fill(0);
    this.ripples = [];
  }

  private applyProgress(): void {
    const { order, base, turns, speed, near } = this;
    const at = this.progress;
    // Close by, the scales follow the front instead of being thrown over: see `advance`
    const front = at * (1 + FRONT) - FRONT / 2;
    for (let i = 0; i < SCALES; i++) {
      const wanted = base[i] + (at > 0 && (at >= 1 || (near ? front : at) >= order[i]) ? 1 : 0);
      if (wanted === turns[i]) continue;
      turns[i] = wanted;
      if (near) continue;
      speed.z[i] += 0.5 + 0.9 * CHANCE[i];
      speed.pitch[i] += 2 + 4 * CHANCE_B[i];
    }
  }

  /** Advances by `dt` seconds; false once everything rests. */
  step(dt: number, time: number): boolean {
    const left = this.progressGoal - this.progress;
    if (left !== 0) {
      // Scales turn at a steady pace, however unevenly progress is reported
      this.progress += Math.sign(left) * Math.min(Math.abs(left), dt * Math.max(0.62, Math.abs(left) * 2.2));
      if (Math.abs(this.progressGoal - this.progress) < 1e-4) this.progress = this.progressGoal;
      this.applyProgress();
      if (this.progress === 1) this.ripple(this.near, 0, this.near ? 0.4 : 0.62);
    }
    this.pace = Math.min(1, this.pace + dt * 0.75);
    this.hover += ((this.pointer ? 1 : 0) - this.hover) * (1 - Math.exp(-dt * 8));
    for (const r of this.ripples) r.age += dt;
    this.ripples = this.ripples.filter((r) => r.age < 1.3);
    const steps = Math.max(1, Math.ceil(dt / 0.0085));
    // Close by nothing but the wave shows that something is being converted
    let energy = left !== 0 || this.ripples.length > 0 || (this.near ? this.reaching : this.working) ? 1 : 0;
    for (let s = 0; s < steps; s++) energy = Math.max(energy, this.advance(dt / steps, time));
    this.wind.x *= Math.exp(-dt * 9);
    this.wind.y *= Math.exp(-dt * 9);
    this.write();
    return energy > 0.006;
  }

  private advance(h: number, time: number): number {
    const { now, goal, speed, flip, flipSpeed, turns, base, wait, blush, after, afterFace, faces, order, home, pointer, ripples, reaching, near } = this;
    const ease = this.pace * this.pace * (3 - 2 * this.pace);
    const pull = 58 + 230 * ease;
    const drag = 2 * Math.sqrt(pull) * (0.78 + 0.18 * ease);
    const soon = 1 - Math.exp(-h * 9);
    const [px, py] = [pointer?.x ?? 0, pointer?.y ?? 0];
    const gust = Math.hypot(this.wind.x, this.wind.y);
    const front = this.working && !near ? this.progress : -1;
    const sweep = near && this.progress > 0 && this.progress < 1 ? this.progress * (1 + FRONT) : -1;
    let energy = 0;
    for (let i = 0; i < SCALES; i++) {
      if (wait[i] > 0) {
        wait[i] -= h;
        energy = 1;
        const slow = Math.exp(-h * 2.4);
        now.x[i] += speed.x[i] * h;
        now.y[i] += speed.y[i] * h;
        now.z[i] += speed.z[i] * h;
        now.pitch[i] += speed.pitch[i] * h;
        speed.x[i] *= slow;
        speed.y[i] *= slow;
        speed.z[i] *= slow;
        speed.pitch[i] *= slow;
        continue;
      }
      const stiff = STIFF[i];
      const k = pull * stiff;
      const c = drag * stiff;
      let [gx, gy, gz] = [goal.x[i], goal.y[i], goal.z[i]];
      let open = goal.pitch[i];
      let twist = 0;
      let turned = turns[i];
      if (sweep >= 0) {
        // They stand up in a wave and lie down again on the other side
        const share = smooth(0, FRONT, sweep - order[i]);
        const lift = Math.sin(share * Math.PI);
        turned = base[i] + share;
        gz += lift * 0.12;
        open += lift * (0.5 + 0.12 * Math.sin(time * 7 + CHANCE[i] * 9));
      }

      if (pointer && this.hover > 0.01) {
        const [dx, dy] = [px - now.x[i], py - now.y[i]];
        const d2 = dx * dx + dy * dy;
        if (reaching && near) {
          // Whatever is held over the wing gets a place: scales give way and stand up around it
          const far = Math.sqrt(d2) + 0.004;
          const give = Math.exp(-d2 / 0.02);
          const rim = Math.exp(-(((far - 0.2) / 0.085) ** 2));
          gx -= (dx / far) * 0.055 * give;
          gy -= (dy / far) * 0.055 * give;
          gz += 0.05 * rim;
          open += 1.05 * give + 0.42 * rim + 0.1 * Math.sin(far * 26 - time * 7) * Math.exp(-far * 2.2);
        } else if (reaching) {
          const lean = 0.16 * Math.exp(-d2 / 1.6);
          gx += dx * lean;
          gy += dy * lean;
          gz += 0.16 * Math.exp(-d2 / 0.35);
          open += 0.34 + 0.4 * Math.exp(-d2 / 0.3);
        } else if (d2 < 0.36) {
          // A hand over velvet
          const touch = Math.exp(-d2 / 0.045) * this.hover;
          open += touch * 0.34;
          gz += touch * 0.05;
          if (gust > 0.02) {
            const [cos, sin] = [Math.cos(now.dir[i]), Math.sin(now.dir[i])];
            const wide = Math.exp(-d2 / 0.09);
            speed.pitch[i] -= wide * (this.wind.x * cos + this.wind.y * sin) * h * (near ? 70 : 26);
            twist = wide * (this.wind.y * cos - this.wind.x * sin) * 0.05;
          }
        }
      }
      for (const r of ripples) {
        const d = Math.hypot(now.x[i] - r.x, now.y[i] - r.y) - r.age * 1.9;
        if (d > -0.3 && d < 0.3) {
          const crest = Math.exp(-(d * d) / 0.018) * r.strength * h;
          speed.pitch[i] += crest * 60;
          speed.z[i] += crest * 9;
        }
      }
      if (front >= 0) {
        const d = order[i] - front;
        if (d > -0.05 && d < 0.14) open += 0.3 * Math.exp(-(((d - 0.04) / 0.045) ** 2)) * (0.6 + 0.4 * Math.sin(time * 9 + CHANCE[i] * 9));
      }

      const ax = k * (gx - now.x[i]) - c * speed.x[i];
      const ay = k * (gy - now.y[i]) - c * speed.y[i];
      const az = k * (gz - now.z[i]) - c * speed.z[i];
      speed.x[i] += ax * h;
      speed.y[i] += ay * h;
      speed.z[i] += az * h;
      now.x[i] += speed.x[i] * h;
      now.y[i] += speed.y[i] * h;
      now.z[i] += speed.z[i] * h;

      let turn = goal.dir[i] + twist - now.dir[i];
      if (turn > Math.PI || turn < -Math.PI) turn -= Math.PI * 2 * Math.round(turn / (Math.PI * 2));
      speed.dir[i] += (k * turn - c * speed.dir[i]) * h;
      now.dir[i] += speed.dir[i] * h;
      // A little springy, so that a touch makes them quiver
      speed.pitch[i] += (310 * stiff * (open - now.pitch[i]) - 15 * speed.pitch[i]) * h;
      now.pitch[i] += speed.pitch[i] * h;
      speed.size[i] += (k * (goal.size[i] - now.size[i]) - c * speed.size[i]) * h;
      now.size[i] += speed.size[i] * h;
      now.aspect[i] += (goal.aspect[i] - now.aspect[i]) * soon;
      now.wing[i] += (goal.wing[i] - now.wing[i]) * soon;
      now.tone[i] += (goal.tone[i] - now.tone[i]) * soon;
      if (blush[i] > 0) {
        blush[i] -= h;
        energy = 1;
      } else now.tint[i] += (goal.tint[i] - now.tint[i]) * soon;
      home.x[i] += (goal.x[i] - home.x[i]) * soon;
      home.y[i] += (goal.y[i] - home.y[i]) * soon;

      const missing = turned * Math.PI - flip[i];
      flipSpeed[i] += (120 * stiff * missing - 17 * flipSpeed[i]) * h;
      flip[i] += flipSpeed[i] * h;
      if (after[i] >= 0 && (Math.round(flip[i] / Math.PI) & 1) !== afterFace[i]) {
        faces[afterFace[i]][i] = after[i];
        after[i] = -1;
      }
      energy = Math.max(
        energy,
        Math.abs(speed.x[i]), Math.abs(speed.y[i]), Math.abs(speed.z[i]), Math.abs(speed.pitch[i]) * 0.3, Math.abs(flipSpeed[i]) * 0.3,
        Math.abs(gx - now.x[i]) * 4, Math.abs(gy - now.y[i]) * 4, Math.abs(missing), Math.abs(goal.size[i] - now.size[i]) * 20,
        Math.abs(goal.tint[i] - now.tint[i]) * 0.05, Math.abs(goal.tone[i] - now.tone[i])
      );
    }
    return energy;
  }

  private write(): void {
    const { now, home, flip, faces, data } = this;
    for (let i = 0, k = 0; i < SCALES; i++, k += STRIDE) {
      data[k] = now.x[i];
      data[k + 1] = now.y[i];
      data[k + 2] = now.z[i];
      data[k + 3] = now.dir[i];
      data[k + 4] = now.pitch[i];
      data[k + 5] = flip[i];
      data[k + 6] = Math.max(0, now.size[i]);
      data[k + 7] = now.aspect[i];
      data[k + 8] = home.x[i];
      data[k + 9] = home.y[i];
      data[k + 10] = faces[0][i] + faces[1][i] * 8;
      data[k + 11] = now.wing[i];
      data[k + 12] = now.tone[i];
      data[k + 13] = now.tint[i];
    }
  }
}
