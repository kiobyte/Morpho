import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowsHorizontal } from '@phosphor-icons/react';
import { tr } from '../i18n/lang';
import { Choice, Toggle, isTyping } from '../ui/controls';
import { useSize } from '../ui/useSize';
import { soundEngine } from '../utils/soundEngine';

interface CompareImagesProps {
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
  busy: boolean;
}

const ZOOMS = [1, 2, 4, 8];
/** Differences are hard to see, so they are shown this much stronger. */
const BOOST = 8;

/**
 * Both pictures on top of each other with an edge to pull across. The wheel zooms where the pointer is,
 * dragging moves the picture, and holding the space bar shows the original.
 */
export function CompareImages({ before, after, beforeLabel, afterLabel, busy }: CompareImagesProps) {
  const box = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(1);
  /** Under the hand it follows at once, otherwise it glides. */
  const [held, setHeld] = useState(false);
  const glide = (parts: string[], ms: number) => (held ? undefined : parts.map((part) => `${part} ${ms}ms cubic-bezier(0.22, 1, 0.36, 1)`).join());
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [differences, setDifferences] = useState(false);
  const [holding, setHolding] = useState(false);
  const drag = useRef<{ what: 'split' | 'picture'; x: number; y: number } | null>(null);

  const release = () => {
    drag.current = null;
    setHeld(false);
  };
  const moveSplit = (clientX: number) => {
    const rect = box.current!.getBoundingClientRect();
    let next = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    if (Math.abs(next - 0.5) < 0.012) next = 0.5;
    setSplit((prev) => {
      if (next === 0.5 && prev !== 0.5) soundEngine.playClick(760);
      return next;
    });
  };

  /** Keeps the spot under the pointer where it is. */
  const zoomTo = useCallback((zoom: number, clientX?: number, clientY?: number) => {
    const rect = box.current!.getBoundingClientRect();
    const px = clientX === undefined ? 0 : clientX - rect.left - rect.width / 2;
    const py = clientY === undefined ? 0 : clientY - rect.top - rect.height / 2;
    setView((v) => {
      const next = Math.min(16, Math.max(1, zoom || v.zoom));
      if (next === 1) return { zoom: 1, x: 0, y: 0 };
      const k = next / v.zoom;
      return { zoom: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  }, []);

  const zoomNow = useRef(view.zoom);
  zoomNow.current = view.zoom;
  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomTo(zoomNow.current * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomTo]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        setHolding(true);
      }
    };
    const up = (e: KeyboardEvent) => e.code === 'Space' && setHolding(false);
    const blur = () => setHolding(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
  // The largest place with the shape of the original; the checks that stand for transparency fill only that
  const room = useSize(box);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const fit = natural ? Math.min(room.width / natural.width, room.height / natural.height) : 0;
  const place = natural
    ? { width: natural.width * fit, height: natural.height * fit, left: (room.width - natural.width * fit) / 2, top: (room.height - natural.height * fit) / 2 }
    : { inset: 0, opacity: 0 };
  const frame = { ...place, transform, transition: glide(['transform'], 260), imageRendering: view.zoom >= 4 ? ('pixelated' as const) : undefined };
  // The new picture is drawn over the original once, then the edge stays in the middle
  useEffect(() => {
    if (!natural) return;
    const t = window.setTimeout(() => setSplit(0.5), 260);
    return () => window.clearTimeout(t);
  }, [natural === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const edge = holding ? 1 : split;

  return (
    <div className="flex h-full flex-col">
      <div
        ref={box}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden rounded-[14px] bg-well ${view.zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-ew-resize'}`}
        onDoubleClick={() => {
          setSplit(0.5);
          setView({ zoom: 1, x: 0, y: 0 });
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || differences) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const rect = e.currentTarget.getBoundingClientRect();
          const near = Math.abs(e.clientX - rect.left - split * rect.width) < 26;
          drag.current = { what: view.zoom > 1 && !near ? 'picture' : 'split', x: e.clientX, y: e.clientY };
          // Pressed away from the edge, the edge comes to the hand
          if (drag.current.what === 'split') moveSplit(e.clientX);
        }}
        onPointerMove={(e) => {
          const from = drag.current;
          if (!from) return;
          if (!held) {
            if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < 3) return;
            setHeld(true);
          }
          if (from.what === 'split') return moveSplit(e.clientX);
          const dx = e.clientX - from.x;
          const dy = e.clientY - from.y;
          from.x = e.clientX;
          from.y = e.clientY;
          setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
        }}
        onPointerUp={release}
        onPointerCancel={release}
      >
        {differences ? (
          <Differences before={before} after={after} className="absolute" style={frame} />
        ) : (
          <>
            <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${edge * 100}%)`, transition: glide(['clip-path'], 640) }}>
              <div className="checker absolute" style={frame}>
                <img src={after} alt={afterLabel} draggable={false} className={`size-full object-contain transition-opacity duration-200 ${busy ? 'opacity-50' : ''}`} />
              </div>
            </div>
            <div className="absolute inset-0" style={{ clipPath: `inset(0 ${(1 - edge) * 100}% 0 0)`, transition: glide(['clip-path'], 640) }}>
              <div className="checker absolute" style={frame}>
                <img src={before} alt={beforeLabel} draggable={false} className="size-full object-contain" onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth || 800, height: e.currentTarget.naturalHeight || 600 })} />
              </div>
            </div>
            {!holding && (
              <div
                role="slider"
                tabIndex={0}
                aria-label={tr('对比的分界线', 'Edge between before and after')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(split * 100)}
                onKeyDown={(e) => {
                  const step = { ArrowLeft: -0.02, ArrowRight: 0.02, Home: -1, End: 1 }[e.key];
                  if (!step) return;
                  e.preventDefault();
                  setSplit((v) => Math.min(1, Math.max(0, v + step)));
                }}
                className="absolute inset-y-0 w-[3px] -translate-x-1/2 cursor-ew-resize bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.28)]"
                style={{ left: `${split * 100}%`, transition: glide(['left'], 640) }}
              >
                <span className="absolute left-1/2 top-1/2 grid h-11 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white text-black shadow-[0_0_0_1px_rgb(0_0_0/0.2),0_6px_16px_rgb(0_0_0/0.25)] transition-[scale] duration-200 ease-out active:scale-90">
                  <ArrowsHorizontal size={17} weight="bold" />
                </span>
              </div>
            )}
            <Tag side="left" shown={edge > 0.12}>
              {beforeLabel}
            </Tag>
            <Tag side="right" shown={edge < 0.88}>
              {afterLabel}
            </Tag>
          </>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-1 pt-2.5">
        <Choice
          label={tr('放大', 'Zoom')}
          value={ZOOMS.find((z) => Math.abs(z - view.zoom) < 0.05)}
          options={ZOOMS.map((value) => ({ value, label: value === 1 ? tr('完整', 'Fit') : `${value}×` }))}
          onChange={(zoom) => zoomTo(zoom ?? 1)}
        />
        <Toggle label={tr('只看差别', 'Differences only')} title={tr('变了的地方会亮起来，越亮差得越多', 'Lights up what changed, brighter for more')} on={differences} onChange={setDifferences} />
        <p className="ml-auto pr-2 text-[13px] text-soft">
          {differences
            ? tr('越亮的地方差得越多，全黑就是一模一样', 'Brighter means more different. Black means the same')
            : tr('按住空格看原图，滚轮放大', 'Hold space for the original, scroll to zoom')}
        </p>
      </div>
    </div>
  );
}

function Tag({ side, shown, children }: { side: 'left' | 'right'; shown: boolean; children: string }) {
  return (
    <span className={`pointer-events-none absolute top-3 rounded-full bg-black px-3 py-1 text-[13px] font-medium text-white transition-opacity duration-150 ${side === 'left' ? 'left-3' : 'right-3'} ${shown ? '' : 'opacity-0'}`}>
      {children}
    </span>
  );
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });

function Differences({ before, after, className, style }: { before: string; after: string; className: string; style: React.CSSProperties }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    let current = true;
    void Promise.all([loadImage(before), loadImage(after)])
      .then(([a, b]) => {
        const target = canvas.current;
        if (!current || !target) return;
        const width = Math.min(1400, a.naturalWidth || 800);
        const height = Math.max(1, Math.round((width * (a.naturalHeight || 600)) / (a.naturalWidth || 800)));
        const pixels = (image: HTMLImageElement) => {
          const c = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
          c.drawImage(image, 0, 0, width, height);
          return c.getImageData(0, 0, width, height).data;
        };
        const from = pixels(a);
        const to = pixels(b);
        target.width = width;
        target.height = height;
        const context = target.getContext('2d')!;
        const out = context.createImageData(width, height);
        for (let i = 0; i < from.length; i += 4) {
          const d = (Math.abs(from[i] - to[i]) + Math.abs(from[i + 1] - to[i + 1]) + Math.abs(from[i + 2] - to[i + 2]) + Math.abs(from[i + 3] - to[i + 3])) / 4;
          const v = Math.min(1, (d * BOOST) / 255);
          // Black, then blue, then white
          out.data[i] = 255 * Math.max(0, v * 2 - 1);
          out.data[i + 1] = 255 * Math.max(0, v * 1.6 - 0.35);
          out.data[i + 2] = 255 * Math.min(1, v * 2);
          out.data[i + 3] = 255;
        }
        context.putImageData(out, 0, 0);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [before, after]);
  return <canvas ref={canvas} role="img" aria-label={tr('两张图的差别', 'Differences between the pictures')} className={`${className} bg-black`} style={style} />;
}
