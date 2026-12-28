import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { X } from '@phosphor-icons/react';
import { tr } from '../i18n/lang';
import { IconButton, isComposing } from './controls';
import { SETTLE } from './motion';

const focusable = 'button:not(:disabled), input:not(:disabled), select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

/** Tab goes round inside of what lies on top of everything else. */
export function keepFocusInside(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'Tab') return;
  const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(focusable)).filter((el) => el.offsetParent !== null);
  const [from, to] = e.shiftKey ? [all[0], all[all.length - 1]] : [all[all.length - 1], all[0]];
  if (document.activeElement !== from && !(e.shiftKey && document.activeElement === e.currentTarget)) return;
  e.preventDefault();
  to?.focus();
}

/** Gives the focus back to what had it before a layer opened or, when that is gone, to what the page shows now. The `layer` is still there while it fades. */
export function giveFocusBack(before: Element | null, layer: Element | null = null): void {
  if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
  const { activeElement } = document;
  if (activeElement && activeElement !== document.body && !layer?.contains(activeElement)) return;
  const lands = document.querySelectorAll<HTMLElement>('main [data-land]');
  (lands[lands.length - 1] ?? document.querySelector<HTMLElement>('main'))?.focus({ preventScroll: true });
}

/** Escape closes only what was opened last. */
const open: Array<() => void> = [];
window.addEventListener(
  'keydown',
  (e) => {
    if (e.key !== 'Escape' || isComposing(e) || open.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    open[open.length - 1]();
  },
  true
);

export function useEscape(active: boolean, onClose: () => void) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    if (!active) return;
    const close = () => latest.current();
    open.push(close);
    return () => void open.splice(open.lastIndexOf(close), 1);
  }, [active]);
}

/** Whether something is open that takes the keys. */
export const layerOpen = (): boolean => open.length > 0;

/** Opens next to its button and grows out of it. */
export function Popover({
  anchor,
  open: shown,
  width = 300,
  side = 'below',
  align = 'start',
  label,
  onClose,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  width?: number;
  side?: 'below' | 'above';
  align?: 'start' | 'center' | 'end';
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number; transformOrigin: string } | null>(null);
  const [height, setHeight] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEscape(shown, onClose);

  useLayoutEffect(() => {
    if (!shown || !anchor.current) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const wanted = align === 'end' ? rect.right - width : align === 'center' ? (rect.left + rect.right - width) / 2 : rect.left;
      const left = Math.max(10, Math.min(window.innerWidth - width - 10, wanted));
      // Grows out of the middle of its button
      const middle = `${rect.left + rect.width / 2 - left}px`;
      const room = { above: rect.top - 24, below: window.innerHeight - rect.bottom - 24 };
      const other = side === 'above' ? 'below' : 'above';
      const to = height <= room[side] ? side : height <= room[other] ? other : null;
      setAt(
        to === 'above'
          ? { left, bottom: window.innerHeight - rect.top + 8, maxHeight: room.above, transformOrigin: `${middle} calc(100% + 8px)` }
          : to === 'below'
            ? { left, top: rect.bottom + 8, maxHeight: room.below, transformOrigin: `${middle} -8px` }
            : // Fits on neither side, so it lies over its button
              { left, top: Math.max(10, window.innerHeight - 10 - height), maxHeight: window.innerHeight - 20, transformOrigin: `${middle} ${side === 'above' ? '100%' : '0%'}` }
      );
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [shown, anchor, width, side, align, height]);

  // How high it wants to be shows only once it is there, and can change while it is open
  const placed = at !== null;
  useLayoutEffect(() => {
    const { current } = box;
    if (!shown || !placed || !current) return;
    const measure = () => setHeight(current.scrollHeight + 2); // and its border
    measure();
    const observer = new ResizeObserver(measure);
    for (const child of current.children) observer.observe(child);
    return () => observer.disconnect();
  }, [shown, placed, children]);

  useEffect(() => {
    if (!shown || !placed) return;
    const button = anchor.current;
    const layer = box.current;
    if (!box.current?.contains(document.activeElement)) box.current?.querySelector<HTMLElement>(focusable)?.focus({ preventScroll: true });
    return () => giveFocusBack(button, layer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [shown, placed]);

  return createPortal(
    <AnimatePresence>
      {shown && at && (
        <>
          <div className="no-drag fixed inset-0 z-40" onPointerDown={onClose} />
          <motion.div
            ref={box}
            role="dialog"
            aria-label={label}
            initial={{ opacity: 0, scale: 0.88 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.12 } }}
            transition={{ ...SETTLE, visualDuration: 0.22, opacity: { duration: 0.12 } }}
            style={{ ...at, width }}
            className={`float no-drag fixed z-50 overflow-y-auto p-2 ${anchor.current?.closest('.near') ? 'near dark' : ''}`}
          >
            {children}
          </motion.div>
        </>
      )}
    </AnimatePresence>,
    document.body
  );
}

/** Takes over the window until it is answered. */
export function Dialog({
  open: shown,
  title,
  width = 560,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  width?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEscape(shown, onClose);
  useEffect(() => {
    if (!shown) return;
    const before = document.activeElement as HTMLElement | null;
    const target = box.current?.querySelector<HTMLElement>('[autofocus], textarea, input') ?? box.current?.querySelector<HTMLElement>(focusable);
    target?.focus({ preventScroll: true });
    const layer = box.current;
    return () => giveFocusBack(before, layer);
  }, [shown]);

  return createPortal(
    <AnimatePresence>
      {shown && (
        <motion.div
          className="fixed inset-0 z-50 grid grid-cols-1 place-items-center overflow-y-auto bg-[var(--veil)] p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.16 }}
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget) return;
            e.preventDefault(); // otherwise the backdrop takes focus back from the opener
            onClose();
          }}
        >
          <motion.div
            ref={box}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            tabIndex={-1}
            initial={{ scale: 0.94, y: 22 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.97, y: 8, transition: { duration: 0.12 } }}
            transition={SETTLE}
            style={{ width: `min(${width}px, 100%)` }}
            className="float min-w-0 rounded-[28px] p-7"
            onKeyDown={keepFocusInside}
          >
            <div className="mb-4 flex items-start justify-between gap-4">
              <h2 className="text-[21px] font-extrabold leading-snug tracking-[-0.01em]">{title}</h2>
              <IconButton label={tr('关闭', 'Close')} onClick={onClose} className="-mr-1.5 -mt-1">
                <X size={17} />
              </IconButton>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

/** Asks before something is gone for good. */
export function Confirm({
  open: shown,
  title,
  text,
  action,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  text: string;
  action: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={shown} title={title} width={420} onClose={onClose}>
      <p className="text-soft">{text}</p>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn btn-plain" onClick={onClose}>
          {tr('取消', 'Cancel')}
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {action}
        </button>
      </div>
    </Dialog>
  );
}
