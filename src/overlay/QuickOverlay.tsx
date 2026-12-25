import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { FolderOpen, Lightning, SquaresFour } from '@phosphor-icons/react';
import type { ConversionOptions, ConversionResult, QuickInspectFile, QuickOverlayPayload } from '../../shared/types';
import { summarizePresetOptions } from '../../shared/presets';
import { MorphIcon } from '../form/FormIcon';
import { useTheme } from '../hooks/useTheme';
import { applyLang, getLang, plural, readLang, said, tr } from '../i18n/lang';
import { BrandMark } from '../ui/BrandMark';
import { shortTag } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';
import { folderName } from '../views/Saving';
import { Wheel, type WheelForm } from './Wheel';

/** What to turn the files into: a format as it is, or a preset. */
interface Action extends WheelForm {
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
}

interface Run {
  action: Action;
  at: number;
  progress: number;
  results: ConversionResult[];
  failed: Array<{ file: QuickInspectFile; reason: string }>;
  finished: boolean;
}

const RADIUS = 190;

export function QuickOverlay() {
  useTheme();
  const [payload, setPayload] = useState<QuickOverlayPayload | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hovering = useRef(false);

  const dismiss = useCallback(() => {
    clearTimeout(timer.current);
    window.morphoDesktop?.quickOverlayDismiss();
  }, []);
  const closeIn = useCallback(
    (ms: number) => {
      clearTimeout(timer.current);
      if (!hovering.current) timer.current = setTimeout(dismiss, ms);
    },
    [dismiss]
  );

  useEffect(() => {
    const desktop = window.morphoDesktop;
    if (!desktop) return;
    const stop = desktop.onQuickOverlayData((data) => {
      clearTimeout(timer.current);
      hovering.current = false;
      // Both may have been changed in the main window since
      applyLang(readLang());
      soundEngine.recall();
      setPayload(data);
      setRun(null);
      soundEngine.playClick(620);
      if (data.status !== 'ready') closeIn(2600);
    });
    desktop.quickOverlayReady();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && dismiss();
    window.addEventListener('keydown', key);
    return () => {
      clearTimeout(timer.current);
      stop();
      window.removeEventListener('keydown', key);
    };
  }, [closeIn, dismiss]);

  if (!payload) return null;
  const { files } = payload;

  const convert = async (action: Action) => {
    if (run) return;
    soundEngine.playSnap();
    // From here on letting go of the keys must not close it
    window.morphoDesktop?.quickOverlayLock(true);
    const state: Run = { action, at: 0, progress: 0, results: [], failed: [], finished: false };
    setRun({ ...state });
    for (const [i, file] of files.entries()) {
      state.at = i;
      const jobId = `q-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
      const stream = new EventSource(`/api/progress/${jobId}`);
      stream.onmessage = (e) => {
        const { progress } = JSON.parse(e.data) as { progress?: number };
        if (progress === undefined) return;
        state.progress = (i + progress / 100) / files.length;
        setRun({ ...state });
      };
      try {
        const res = await fetch('/api/convert', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId: file.uploadId, targetFormat: action.format, options: action.options, namingTemplate: action.namingTemplate, batchSeq: i + 1, jobId, outputMode: 'source' }),
        });
        const data = (await res.json()) as { result?: ConversionResult; error?: string };
        if (!data.result) throw new Error(data.error);
        state.results.push(data.result);
      } catch (err) {
        // The other files can still be fine
        state.failed.push({ file, reason: err instanceof Error && err.message ? said(err.message) : tr('没有转成', 'Could not be converted') });
      }
      stream.close();
      state.progress = (i + 1) / files.length;
      setRun({ ...state });
    }
    state.finished = true;
    setRun({ ...state });
    if (state.results.length > 0) {
      soundEngine.playComplete();
      const made = files.filter((f) => !state.failed.some((x) => x.file === f));
      window.morphoDesktop?.quickOverlayNotifyConverted({ files: made, results: state.results });
    }
    closeIn(state.failed.length > 0 ? 6000 : 2600);
  };

  const openInMain = (list: QuickInspectFile[]) => {
    clearTimeout(timer.current);
    window.morphoDesktop?.quickOverlayOpenInMain(list.map((f) => f.nativePath));
  };
  const hover = {
    onPointerEnter: () => {
      hovering.current = true;
      clearTimeout(timer.current);
    },
    onPointerLeave: () => {
      hovering.current = false;
      if (payload.status !== 'ready' || run?.finished) closeIn(1500);
    },
  };

  const { x, y } = payload.anchorLocal;
  const presets = payload.matchingPresets ?? [];
  const more = payload.totalValidTargetCount > payload.commonTargets.length;
  // The wheel leaves room on one side only when it is close to the edge of the screen
  const below = y <= payload.windowSize.height / 2;
  const room = 2 * Math.min(x, payload.windowSize.width - x) - 12;

  let body: ReactNode;
  if (payload.status !== 'ready') {
    body = (
      <Disc key={`hint-${payload.sessionId}`} radius={128} {...hover}>
        <BrandMark size={52} />
        <p className="mt-2 max-w-[17em] font-semibold leading-snug">{tr(payload.messageZh ?? '先选中一个或多个文件', payload.messageEn ?? 'The files could not be read')}</p>
        {payload.status === 'incompatible' && files.length > 0 ? (
          <button type="button" className="btn btn-main mt-3 min-h-9 rounded-full px-4" onClick={() => openInMain(files)}>
            {tr('在 Morpho 里分别转', 'Convert them in Morpho')}
          </button>
        ) : (
          <p className="mt-1.5 text-[13px] text-soft">
            {tr('选中后再按 ', 'Then press ')}
            <kbd>{payload.shortcut}</kbd>
          </p>
        )}
      </Disc>
    );
  } else if (!run) {
    const first = files[0];
    body = (
      <motion.div key={`wheel-${payload.sessionId}`} initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.7, opacity: 0, transition: { duration: 0.12 } }} transition={{ type: 'spring', duration: 0.3, bounce: 0.18 }} className="rounded-full shadow-[var(--lift)]">
        <Wheel
          radius={RADIUS}
          source={{ format: first.sourceFormat, category: first.category, label: files.length > 1 ? tr(`${files.length} 个文件`, plural(files.length, 'file')) : first.sourceLabel, hint: files.length > 1 ? undefined : first.originalName }}
          choices={payload.commonTargets.map((t) => ({ id: t.id, format: t.id, category: t.category, label: t.label, hint: tr(t.descriptionZh, t.descriptionEn) || shortTag(t.id) }))}
          onPick={(id) => {
            const t = payload.commonTargets.find((c) => c.id === id)!;
            void convert({ format: t.id, category: t.category, label: t.label, options: { quality: 90 } });
          }}
        />
      </motion.div>
    );
  } else {
    body = (
      <Disc key={`run-${payload.sessionId}`} radius={run.finished ? 140 : 96} {...hover}>
        <Progress run={run} files={files} />
        {run.finished ? (
          <>
            <p className="mt-1.5 max-w-[16em] font-semibold leading-snug">
              {run.failed.length === 0
                ? tr(`放进了 ${folderName(payload.folderPath)}`, `Now in ${folderName(payload.folderPath)}`)
                : run.results.length === 0
                  ? tr('没有转成', 'Could not be converted')
                  : tr(`${run.results.length} 个好了，${run.failed.length} 个没成`, `${run.results.length} done, ${run.failed.length} not`)}
            </p>
            <p className={`mt-0.5 line-clamp-2 max-w-[19em] text-[13px] leading-snug ${run.failed.length > 0 ? 'text-bad' : 'text-soft'}`} title={run.failed.map((f) => `${f.file.originalName}: ${f.reason}`).join('\n') || undefined}>
              {run.failed.length > 0 ? run.failed[0].reason : run.results.length > 1 ? tr(`${run.results.length} 个文件`, plural(run.results.length, 'file')) : run.results[0].outputName}
            </p>
            {run.failed.length > 0 ? (
              <button type="button" className="btn btn-plain mt-2.5 min-h-8 rounded-full px-3.5 text-[13px]" onClick={() => openInMain(run.failed.map((f) => f.file))}>
                {tr('在 Morpho 里再试', 'Try again in Morpho')}
              </button>
            ) : (
              run.results[0].savedPath && (
                <button
                  type="button"
                  className="btn btn-plain mt-2.5 min-h-8 rounded-full px-3.5 text-[13px]"
                  onClick={() => {
                    void window.morphoDesktop?.revealInFolder(run.results[0].savedPath!);
                    dismiss();
                  }}
                >
                  <FolderOpen size={15} />
                  {tr('看看它在哪', 'Show it')}
                </button>
              )
            )}
          </>
        ) : (
          <p className="mt-1 text-[13px] text-soft">{files.length > 1 ? tr(`第 ${run.at + 1} 个，共 ${files.length} 个`, `${run.at + 1} of ${files.length}`) : tr(`变成 ${run.action.label}`, `Into ${run.action.label}`)}</p>
        )}
      </Disc>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative h-screen w-screen overflow-hidden" onPointerDown={(e) => e.target === e.currentTarget && (!run || run.finished) && dismiss()}>
        <div className="pointer-events-none absolute size-0" style={{ left: x, top: y }}>
          <div className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2">
            <AnimatePresence mode="popLayout">{body}</AnimatePresence>
          </div>
        </div>
        <AnimatePresence>
          {payload.status === 'ready' && !run && (presets.length > 0 || more) && (
            <motion.div
              key={`dock-${payload.sessionId}`}
              initial={{ opacity: 0, y: below ? -10 : 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.1 } }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1], delay: 0.06 }}
              className="pointer-events-none absolute flex w-full justify-center"
              style={{ left: x - payload.windowSize.width / 2, top: below ? y + RADIUS + 14 : y - RADIUS - 58 }}
            >
              <div className="float pointer-events-auto flex items-center gap-1 rounded-full p-1" style={{ maxWidth: room }}>
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    title={summarizePresetOptions(p, getLang())}
                    className="btn btn-quiet min-h-9 min-w-0 rounded-full px-3"
                    onClick={() => void convert({ format: p.targetFormat, category: payload.commonTargets.find((t) => t.id === p.targetFormat)?.category ?? files[0].category, label: p.name, options: p.options, namingTemplate: p.namingTemplate })}
                  >
                    <Lightning size={14} weight="fill" className="shrink-0 text-blue-ink" />
                    <span className="max-w-32 truncate">{p.name}</span>
                  </button>
                ))}
                <button type="button" className="btn btn-quiet min-h-9 rounded-full px-3 text-soft" onClick={() => openInMain(files)}>
                  <SquaresFour size={16} />
                  {more ? tr(`全部 ${payload.totalValidTargetCount} 种`, `All ${payload.totalValidTargetCount}`) : tr('在 Morpho 里打开', 'Open in Morpho')}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

function Disc({ radius, children, ...hover }: { radius: number; children: ReactNode; onPointerEnter: () => void; onPointerLeave: () => void; ref?: React.Ref<HTMLDivElement> }) {
  return (
    <motion.div
      initial={{ width: radius * 2, height: radius * 2, scale: 0.7, opacity: 0 }}
      animate={{ width: radius * 2, height: radius * 2, scale: 1, opacity: 1 }}
      exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.1 } }}
      transition={{ type: 'spring', duration: 0.36, bounce: 0.2 }}
      className="flex flex-col items-center justify-center overflow-hidden rounded-full bg-sheet p-4 text-center shadow-[var(--lift)]"
      {...hover}
    >
      {children}
    </motion.div>
  );
}

/** The file turns into the result while the ring around it closes. */
function Progress({ run, files }: { run: Run; files: QuickInspectFile[] }) {
  const size = 100;
  const r = size / 2 - 4;
  const from = files[run.at];
  const share = run.finished ? 1 : run.progress;
  const failed = run.finished && run.results.length === 0;
  const shown = share > 0.5 && !failed ? run.action : { format: from.sourceFormat, category: from.category };
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth="5" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={failed ? 'var(--bad)' : run.failed.length > 0 ? 'var(--warn)' : 'var(--blue)'}
          strokeWidth="5"
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={1 - Math.max(0.03, share)}
          style={{ transition: 'stroke-dashoffset 200ms' }}
        />
      </svg>
      <MorphIcon format={shown.format} category={shown.category} size={58} />
    </span>
  );
}
