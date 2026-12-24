import { useEffect } from 'react';
import { AnimatePresence, motion, useMotionTemplate, useMotionValue, useSpring } from 'motion/react';
import { FlowArrow, UploadSimple } from '@phosphor-icons/react';
import type { Lang } from '../i18n/strings';
import { SPRING_FLUID, SPRING_POP } from '../utils/motionConfig';

interface DropPortalOverlayProps {
  visible: boolean;
  targetMode: 'convert' | 'pipeline';
  lang: Lang;
}

/**
 * Full-window magnetic Drag-and-Drop Portal Overlay.
 * Tracks pointer position smoothly with spring physics and renders a calm,
 * translucent frosted glass drop sanctuary without blocking window drop events.
 */
export function DropPortalOverlay({ visible, targetMode, lang }: DropPortalOverlayProps) {
  const rawX = useMotionValue(typeof window !== 'undefined' ? window.innerWidth / 2 : 600);
  const rawY = useMotionValue(typeof window !== 'undefined' ? window.innerHeight / 2 : 400);
  const smoothX = useSpring(rawX, { stiffness: 260, damping: 28, mass: 0.6 });
  const smoothY = useSpring(rawY, { stiffness: 260, damping: 28, mass: 0.6 });
  const spotlight = useMotionTemplate`radial-gradient(420px circle at ${smoothX}px ${smoothY}px, var(--accent-soft), transparent 72%)`;

  useEffect(() => {
    if (!visible) return;
    const onDragOver = (e: DragEvent) => {
      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY) && (e.clientX !== 0 || e.clientY !== 0)) {
        rawX.set(e.clientX);
        rawY.set(e.clientY);
      }
    };
    window.addEventListener('dragover', onDragOver);
    return () => window.removeEventListener('dragover', onDragOver);
  }, [rawX, rawY, visible]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="morpho-drop-portal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-canvas)]/72 backdrop-blur-md"
        >
          {/* Pointer-tracking magnetic cobalt aura */}
          <motion.div
            className="pointer-events-none absolute inset-0"
            style={{ background: spotlight }}
          />

          {/* Subtle architectural inset border frame */}
          <motion.div
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.985 }}
            transition={SPRING_FLUID}
            className="pointer-events-none absolute inset-4 rounded-3xl border-2 border-dashed border-[var(--accent)]/60"
          />

          {/* Centered Tactile Portal Card */}
          <motion.div
            initial={{ opacity: 0, scale: 0.9, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 8 }}
            transition={SPRING_POP}
            className="desk-toast relative flex flex-col items-center rounded-3xl border border-[var(--accent-border)] bg-[var(--bg-canvas)]/95 px-10 py-8 text-center"
          >
            <div className="relative mb-4 flex h-16 w-16 items-center justify-center">
              <span className="morpho-radar-ring absolute inset-0 rounded-2xl border-2 border-[var(--accent)]/45" />
              <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent)] text-white shadow-sm">
                {targetMode === 'pipeline' ? (
                  <FlowArrow size={26} weight="bold" />
                ) : (
                  <UploadSimple size={26} weight="bold" />
                )}
              </div>
            </div>

            <p className="font-display text-[20px] font-bold tracking-tight text-[var(--ink)]">
              {targetMode === 'pipeline'
                ? lang === 'zh'
                  ? '松开以载入当前流水线'
                  : 'Release to feed Pipeline'
                : lang === 'zh'
                  ? '松开鼠标，立即识别并载入'
                  : 'Release to detect & load'}
            </p>
            <p className="mt-1.5 text-[13.5px] text-[var(--ink-2)]">
              {lang === 'zh'
                ? '自动嗅探真实二进制文件头 · 100% 本地离线引擎处理'
                : 'Magic-byte format sniffing · 100% local offline processing'}
            </p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
