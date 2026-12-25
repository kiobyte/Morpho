import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { stage, type Slot, type Subject } from './stage';

/** Lies under every page and above the ground. */
export function StageCanvas() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => stage.attach(host.current!), []);
  return (
    <div aria-hidden="true" className="stage pointer-events-none absolute inset-0 z-0">
      <div className="stage-ground" />
      <div ref={host} className="absolute inset-0" />
      {/* Close by: only one plane is sharp, and words stay readable */}
      <div className="stage-soft" />
      <div className="stage-shade" data-at="top" />
      <div className="stage-shade" data-at="foot" />
      <div className="stage-shade" data-at="side" />
    </div>
  );
}

interface StageSlotProps extends Subject {
  className?: string;
  /** Called when the form is pressed. */
  onPoke?: () => void;
  children?: ReactNode;
}

/** Room for the form. It fills the box as well as it can; the scales fly here from wherever they were. */
export function StageSlot({ className = '', onPoke, children, ...subject }: StageSlotProps) {
  const box = useRef<HTMLDivElement>(null);
  const slot = useRef<Slot | null>(null);
  const key = JSON.stringify(subject);
  const shown = useRef({ key: '', subject });
  if (shown.current.key !== key) shown.current = { key, subject };

  useLayoutEffect(() => {
    slot.current = { el: box.current!, subject: shown.current.subject };
    const leave = stage.enter(slot.current);
    const observer = new ResizeObserver(() => stage.changed());
    observer.observe(box.current!);
    return () => {
      observer.disconnect();
      leave();
    };
  }, []);
  useLayoutEffect(() => {
    slot.current!.subject = shown.current.subject;
    stage.changed();
  }, [key]);

  return (
    <div
      ref={box}
      className={className}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const held = stage.grab(e.clientX, e.clientY);
        if (!held) {
          if (stage.poke(e.clientX, e.clientY)) onPoke?.();
          return;
        }
        stage.press(e.clientX, e.clientY);
        const el = e.currentTarget;
        const [x, y] = [e.clientX, e.clientY];
        let far = 0;
        el.setPointerCapture(e.pointerId);
        const move = (m: PointerEvent) => {
          far = Math.max(far, Math.hypot(m.clientX - x, m.clientY - y));
          if (far > 4) held.move(m.clientX, m.clientY);
        };
        const end = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', end);
          held.release();
        };
        const up = () => {
          end();
          if (far <= 4 && stage.poke(x, y)) onPoke?.();
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', end);
      }}
    >
      {children}
    </div>
  );
}
