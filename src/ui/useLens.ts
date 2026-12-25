import { useEffect, type RefObject } from 'react';
import { calm } from '../form/stage';

/** How far the lens reaches, in pixels, and how much it enlarges. */
const REACH = 92;
const POWER = 0.42;

/**
 * Whatever is marked `data-lens` inside the box grows as the pointer comes near, like the icons of a dock. The places are
 * read once and then only compared, so moving the pointer costs no layout.
 */
export function useLens(box: RefObject<HTMLElement | null>, key: unknown): void {
  useEffect(() => {
    const el = box.current;
    if (!el || calm()) return;
    let things: Array<{ el: HTMLElement; x: number; y: number; now: number }> | null = null;
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    let last = 0;

    const read = () => {
      const [left, top] = [el.scrollLeft, el.scrollTop];
      things = Array.from(el.querySelectorAll<HTMLElement>('[data-lens]'), (thing) => {
        const r = thing.getBoundingClientRect();
        return { el: thing, x: r.left + r.width / 2 + left, y: r.top + r.height / 2 + top, now: Number(thing.dataset.lens) || 0 };
      });
    };
    const tick = (time: number) => {
      frame = 0;
      const share = 1 - Math.exp(-Math.min(0.05, (time - (last || time - 16)) / 1000) * 18);
      last = time;
      if (!things) read();
      const [left, top] = [el.scrollLeft, el.scrollTop];
      let moving = false;
      for (const thing of things!) {
        const near = pointer ? ((pointer.x + left - thing.x) ** 2 + (pointer.y + top - thing.y) ** 2) / REACH ** 2 : 9;
        const goal = near < 5 ? Math.exp(-near) : 0;
        if (goal === 0 && thing.now === 0) continue;
        thing.now += (goal - thing.now) * share;
        if (Math.abs(goal - thing.now) < 0.004) thing.now = goal;
        else moving = true;
        thing.el.style.transform = thing.now ? `translateY(${(-3 * thing.now).toFixed(2)}px) scale(${(1 + POWER * thing.now).toFixed(4)})` : '';
        thing.el.dataset.lens = thing.now.toFixed(3);
      }
      if (moving) frame = requestAnimationFrame(tick);
      else last = 0;
    };
    const wake = () => {
      frame ||= requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      pointer = { x: e.clientX, y: e.clientY };
      wake();
    };
    const leave = () => {
      pointer = null;
      wake();
    };
    const again = () => {
      things = null;
    };
    const observer = new ResizeObserver(again);
    observer.observe(el);
    el.addEventListener('pointermove', move, { passive: true });
    el.addEventListener('pointerleave', leave);
    el.addEventListener('scroll', wake, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('scroll', wake);
    };
  }, [box, key]);
}
