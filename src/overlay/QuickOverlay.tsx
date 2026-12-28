import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { CaretRight, Check, Lightning, SquaresFour, StackSimple, Stop, X } from '@phosphor-icons/react';
import type { ConversionOptions, ConversionResult, FormatCategory, QuickGroup, QuickInspectFile, QuickOverlayPayload } from '../../shared/types';
import { conversionNote } from '../../shared/conversionNotes';
import { summarizePresetOptions } from '../../shared/presets';
import { FormIcon, MorphIcon } from '../form/FormIcon';
import { useTheme } from '../hooks/useTheme';
import { applyLang, categoryName, getLang, plural, readLang, said, tr } from '../i18n/lang';
import { BrandMark } from '../ui/BrandMark';
import { SETTLE } from '../ui/motion';
import { useSize } from '../ui/useSize';
import { shortTag } from '../utils/formatUtils';
import { runJob } from '../utils/live';
import { reasonOf } from '../utils/reason';
import { soundEngine } from '../utils/soundEngine';
import { folderName, parentFolder } from '../views/Saving';
import { ScaleRing } from './ScaleRing';
import { Wheel, type WheelForm } from './Wheel';

/** What to turn files into: a format as it is, or a preset. */
interface Action extends WheelForm {
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
  preset?: boolean;
}

interface Job {
  file: QuickInspectFile;
  action: Action;
}

interface Run {
  jobs: Job[];
  /** What they all become, if it is one thing. */
  into: Action | null;
  /** Files that had the wanted format already. */
  kept: number;
  progress: number;
  done: number;
  results: ConversionResult[];
  failed: Array<{ file: QuickInspectFile; reason: string }>;
  finished: boolean;
}

/** Nobody has moved over it for this long: it was opened by mistake. */
const FORGOTTEN = 8000;
const AT_ONCE = 3;

const filesOf = (group: QuickGroup, files: QuickInspectFile[]) => files.filter((f) => group.uploadIds.includes(f.uploadId));

/** One format by its name, several of a kind by the kind. */
function nameOf(files: QuickInspectFile[]): string {
  const [first] = files;
  if (files.every((f) => f.sourceFormat === first.sourceFormat)) return first.sourceLabel;
  return files.every((f) => f.category === first.category) ? categoryName(first.category) : tr('文件', 'files');
}

/** 文档和字幕: only the first word, as there may be seven of them in a row. */
const shortName = (category: FormatCategory): string => categoryName(category).split('和')[0];

const countOf = (files: QuickInspectFile[], name = nameOf(files)): string => tr(`${files.length} 个${/^\w/.test(name) ? ' ' : ''}${name}`, `${files.length} ${files.length === 1 ? name.replace(/(?<=[a-z])s$/, '') : name}`);

export function QuickOverlay() {
  useTheme();
  const [payload, setPayload] = useState<QuickOverlayPayload | null>(null);
  /** What is on screen shrinks away when it is closed, so its content stays until the next one. */
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  /** One target for each kind of file: which kind is asked about, and what has been picked. `null` leaves the files as they are. */
  const [apart, setApart] = useState(false);
  const [asked, setAsked] = useState(0);
  const [picked, setPicked] = useState<Array<Action | null | undefined>>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hovering = useRef(false);
  /** A conversion stays on screen however long it takes. The wheel that shrinks away still reports the pointer leaving it. */
  const busy = useRef(false);
  /** The session on screen. A conversion can go on after its window has been closed, and must not show up in the next one. */
  const current = useRef<number | null>(null);
  const stop = useRef<(() => void) | null>(null);
  /** How many conversions are under way: another one can be started while the last one goes on unseen. */
  const works = useRef(0);

  const dismiss = useCallback(() => {
    clearTimeout(timer.current);
    window.mutaboDesktop?.quickOverlayDismiss();
  }, []);
  const cancel = useCallback(() => {
    stop.current?.();
    dismiss();
  }, [dismiss]);
  const closeIn = useCallback(
    (ms: number) => {
      clearTimeout(timer.current);
      if (!hovering.current && !busy.current) timer.current = setTimeout(dismiss, ms);
    },
    [dismiss]
  );

  useEffect(() => {
    const desktop = window.mutaboDesktop;
    if (!desktop) return;
    const off = desktop.onQuickOverlayData((data, cancelled) => {
      clearTimeout(timer.current);
      hovering.current = false;
      busy.current = false;
      if (cancelled) stop.current?.();
      stop.current = null;
      current.current = data?.sessionId ?? null;
      setOpen(data !== null);
      if (!data) return;
      setPayload(data);
      setApart(data.together === null);
      setAsked(0);
      setPicked([]);
      setRun(null);
      // Both may have been changed in the main window since
      applyLang(readLang());
      soundEngine.recall();
      soundEngine.playClick(620);
      closeIn(data.status === 'ready' ? FORGOTTEN : 2600);
    });
    desktop.quickOverlayReady();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && cancel();
    window.addEventListener('keydown', key);
    return () => {
      clearTimeout(timer.current);
      off();
      window.removeEventListener('keydown', key);
    };
  }, [cancel, closeIn]);

  if (!payload) return null;
  const { files, sessionId, place } = payload;
  const choosing = payload.status === 'ready' && !run;

  const convert = async (wanted: Job[]) => {
    if (run) return;
    clearTimeout(timer.current);
    busy.current = true;
    // From here on letting go of the keys must not close it
    window.mutaboDesktop?.quickOverlayKeep();
    window.mutaboDesktop?.quickOverlayWorks(++works.current > 0);
    // Among several formats some files can be what is wanted already. A preset does more than change the format
    const mixed = new Set(wanted.map((j) => j.file.sourceFormat)).size > 1;
    const jobs = wanted.filter(({ file, action }) => !mixed || action.preset || file.sourceFormat !== action.format);
    const same = jobs.every((j) => j.action.format === jobs[0].action.format);
    const state: Run = { jobs, into: same ? jobs[0].action : null, kept: wanted.length - jobs.length, progress: 0, done: 0, results: [], failed: [], finished: false };
    const onScreen = () => current.current === sessionId;
    const show = () => onScreen() && setRun({ ...state });
    show();

    const shares = jobs.map(() => 0);
    const outcome: Array<ConversionResult | undefined> = [];
    const running = new Set<string>();
    let stopped = false;
    stop.current = () => {
      stopped = true;
      for (const jobId of running) void fetch(`/api/cancel/${jobId}`, { method: 'POST' });
    };
    const report = (i: number, share: number) => {
      shares[i] = share;
      state.progress = shares.reduce((sum, s) => sum + s, 0) / jobs.length;
      show();
    };
    const one = async (i: number) => {
      const { file, action } = jobs[i];
      const jobId = `q-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
      running.add(jobId);
      const body = { uploadId: file.uploadId, targetFormat: action.format, options: action.options, namingTemplate: action.namingTemplate, batchSeq: i + 1, jobId, outputMode: 'source' };
      const onProgress = ({ progress }: { progress?: number }) => {
        if (progress !== undefined) report(i, progress / 100);
      };
      try {
        const res = await runJob('/api/convert', jobId, body, onProgress);
        const data = (await res.json()) as { result?: ConversionResult; error?: string };
        if (!data.result) throw new Error(data.error);
        outcome[i] = data.result;
      } catch (err) {
        // The other files can still be fine
        if (!stopped) state.failed.push({ file, reason: said(reasonOf(err, tr('没有转成', 'Could not be converted'))) });
      }
      running.delete(jobId);
      state.done++;
      report(i, 1);
    };
    let next = 0;
    const lane = async () => {
      while (next < jobs.length && !stopped) await one(next++);
    };
    await Promise.all(Array.from({ length: AT_ONCE }, lane));

    state.finished = true;
    state.results = outcome.filter((r) => r !== undefined);
    if (state.results.length > 0) {
      window.mutaboDesktop?.quickOverlayNotifyConverted({ files: jobs.filter((_, i) => outcome[i]).map((j) => j.file), results: state.results });
    }
    if (!onScreen() && !stopped) {
      const { title, detail } = summary(state);
      new Notification(title, { body: detail });
    }
    window.mutaboDesktop?.quickOverlayWorks(--works.current > 0);
    if (stopped) return;
    show();
    if (state.results.length > 0) soundEngine.playComplete();
    if (onScreen()) {
      stop.current = null;
      busy.current = false;
      closeIn(state.failed.length > 0 || needsReview(state) || movedElsewhere(state) ? 7000 : 2200);
    }
  };

  /** One kind is settled. Asks about the next one, or begins when there is none left. */
  const settle = (at: number, action: Action | null) => {
    window.mutaboDesktop?.quickOverlayKeep();
    const now = payload.apart.map((_, i) => (i === at ? action : picked[i]));
    setPicked(now);
    const left = now.findIndex((a) => a === undefined);
    if (left !== -1) return setAsked(left);
    begin(now);
  };
  const begin = (now: Array<Action | null | undefined>) => {
    const jobs = payload.apart.flatMap((g, i) => (now[i] ? filesOf(g, files).map((file) => ({ file, action: now[i]! })) : []));
    if (jobs.length === 0) dismiss();
    else void convert(jobs);
  };

  const openInMain = (list: QuickInspectFile[]) => {
    clearTimeout(timer.current);
    window.mutaboDesktop?.quickOverlayOpenInMain(list.map((f) => f.nativePath));
  };
  const hover = {
    // It often appears under a pointer that is only resting there, so entering says nothing
    onPointerMove: (e: React.PointerEvent) => {
      if (!e.movementX && !e.movementY) return;
      if (choosing) return closeIn(FORGOTTEN);
      hovering.current = true;
      clearTimeout(timer.current);
    },
    onPointerLeave: () => {
      hovering.current = false;
      if (choosing) closeIn(FORGOTTEN);
      else if (!run || run.finished) closeIn(1500);
    },
  };

  const group = apart ? payload.apart[asked] : payload.together;
  const members = group ? filesOf(group, files) : files;
  const kinds = payload.apart.map((g) => filesOf(g, files));
  const kindName = ([first]: QuickInspectFile[]) => (kinds.filter((k) => k[0].category === first.category).length > 1 ? first.sourceLabel : shortName(first.category));
  const below = place.bar > place.y;
  const ring = place.hole + 16;

  let body: ReactNode = null;
  if (payload.status !== 'ready') {
    body = (
      <Disc key={`hint-${sessionId}`} radius={128} {...hover}>
        <BrandMark size={52} />
        <p className="mt-2 max-w-[17em] font-semibold leading-snug">{tr(payload.messageZh ?? '先选中一个或多个文件', payload.messageEn ?? 'The files could not be read')}</p>
        <p className="mt-1.5 text-[13px] text-soft">
          {tr('选好后再按 ', 'Then press ')}
          <kbd>{payload.shortcut}</kbd>
        </p>
      </Disc>
    );
  } else if (run) {
    body = <Ring key={`run-${sessionId}`} radius={ring} run={run} open={place.around} hover={hover} />;
  } else if (group) {
    const [first] = members;
    const label = apart ? countOf(members, kindName(members)) : files.length > 1 ? countOf(members) : first.sourceLabel;
    body = (
      <motion.div key={`wheel-${sessionId}-${apart ? asked : 'all'}`} initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: run ? 0.72 : 0.82, opacity: 0, transition: { duration: 0.12 } }} transition={{ type: 'spring', duration: 0.3, bounce: 0.18 }} {...hover}>
        <Wheel
          hole={place.hole}
          outer={place.outer}
          from={place.from}
          sweep={place.sweep}
          label={label}
          source={place.around ? undefined : { format: first.sourceFormat, category: first.category, label, hint: files.length > 1 ? undefined : first.originalName }}
          choices={group.targets.slice(0, place.room).map((t) => {
            const note = members.map((file) => conversionNote(file.sourceFormat, t.id)).find(Boolean);
            return { id: t.id, format: t.id, category: t.category, label: t.label, hint: note ? said(note) : tr(t.descriptionZh, t.descriptionEn) || shortTag(t.id) };
          })}
          onPick={(id) => {
            soundEngine.playSnap();
            const t = group.targets.find((c) => c.id === id)!;
            const action: Action = { format: t.id, category: t.category, label: t.label, options: { quality: 90 } };
            if (apart) settle(asked, action);
            else void convert(members.map((file) => ({ file, action })));
          }}
          onCancel={cancel}
        />
      </motion.div>
    );
  }

  const presets = apart ? [] : (payload.matchingPresets ?? []);
  const more = group && group.totalTargets > Math.min(group.targets.length, place.room);
  const closeButton = (
    <button type="button" className="btn btn-plain min-h-9 shrink-0 rounded-full px-3" onClick={cancel}>
      <X size={14} weight="bold" />
      {tr('关闭', 'Close')}
      <kbd>Esc</kbd>
    </button>
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="dark relative h-screen w-screen overflow-hidden text-ink" onPointerDown={(e) => e.target === e.currentTarget && dismiss()}>
        <div
          className="pointer-events-none absolute size-0"
          style={payload.status === 'ready' ? { left: place.x, top: place.y } : { left: within(place.x, 140, place.width), top: within(place.y, 140, place.height) }}
        >
          <div className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2">
            <AnimatePresence mode="popLayout">{open && body}</AnimatePresence>
          </div>
        </div>
        <AnimatePresence>
          {open && choosing && group && (
            <Bar key={`bar-${sessionId}`} x={place.x} top={place.bar} width={place.width} from={below ? -10 : 10} {...hover}>
              {place.sweep < 6.2 && !apart && <span className="min-w-0 truncate pl-3 pr-1 font-semibold">{files.length > 1 ? countOf(members) : members[0].sourceLabel}</span>}
              {apart ? (
                <>
                  {payload.apart.length > 1 &&
                    kinds.map((list, i) => <Kind key={list[0].uploadId} name={kindName(list)} files={list} action={picked[i]} asked={i === asked} onClick={() => setAsked(i)} />)}
                  {payload.apart.length > 1 && (
                    <button type="button" className="btn btn-quiet min-h-9 shrink-0 rounded-full px-3 text-soft" onClick={() => settle(asked, null)}>
                      {tr('这些不转', 'Skip')}
                    </button>
                  )}
                </>
              ) : (
                presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    title={summarizePresetOptions(p, getLang())}
                    className="btn btn-quiet min-h-9 min-w-0 rounded-full px-3"
                    onClick={() => {
                      soundEngine.playSnap();
                      const category = group.targets.find((t) => t.id === p.targetFormat)?.category ?? files[0].category;
                      void convert(files.map((file) => ({ file, action: { format: p.targetFormat, category, label: p.name, options: p.options, namingTemplate: p.namingTemplate, preset: true } })));
                    }}
                  >
                    <Lightning size={14} weight="fill" className="shrink-0 text-hue-ink" />
                    <span className="max-w-32 truncate">{p.name}</span>
                  </button>
                ))
              )}
              {payload.unusable > 0 && <span className="shrink-0 px-2 text-[13px] text-soft">{tr(`${payload.unusable} 个转不了`, `${payload.unusable} not supported`)}</span>}
              {!apart && payload.apart.length > 1 && (
                <button type="button" className="btn btn-quiet min-h-9 shrink-0 rounded-full px-3" onClick={() => setApart(true)}>
                  <StackSimple size={16} />
                  {tr('按种类分开选', 'Pick for each kind')}
                </button>
              )}
              {apart && payload.together && (
                <button type="button" className="btn btn-quiet min-h-9 shrink-0 rounded-full px-3 text-soft" onClick={() => setApart(false)}>
                  {tr('一起选', 'All at once')}
                </button>
              )}
              {(!apart || payload.apart.length === 1) && (
                <button type="button" className="btn btn-quiet min-h-9 shrink-0 rounded-full px-3 text-soft" onClick={() => openInMain(files)}>
                  <SquaresFour size={16} />
                  {more ? tr(`全部 ${group.totalTargets} 种`, `All ${group.totalTargets}`) : tr('在 Mutabo 里打开', 'Open in Mutabo')}
                </button>
              )}
              {closeButton}
            </Bar>
          )}
          {open && run && (
            <Bar key={`state-${sessionId}`} x={place.x} top={within(place.y + (below ? ring + 22 : -ring - 22 - 46), 4, place.height - 46, 0)} width={place.width} from={below ? -10 : 10} {...hover}>
              <Status run={run} onStop={cancel} onRetry={() => openInMain(run.failed.map((f) => f.file))} />
            </Bar>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

/** Keeps something of half the size `half` within 0 and `end`. */
const within = (at: number, half: number, end: number, least = half) => Math.max(least, Math.min(end - half, at));

/** The folder of the source could not be written to, so the result is somewhere else. */
function movedElsewhere({ jobs, results }: Run): string | null {
  const own = new Set(jobs.map((j) => j.file.folderPath));
  const moved = results.find((r) => r.savedPath && !own.has(r.savedPath.replace(/[\\/][^\\/]*$/, '')));
  return moved?.savedPath ? parentFolder(moved.savedPath) : null;
}

const needsReview = (run: Run) => run.results.some((result) => result.warnings?.length);

function summary(run: Run): { title: string; detail: string } {
  const { results, failed, kept, into } = run;
  const elsewhere = movedElsewhere(run);
  const already = kept > 0 && into ? tr(`另外 ${kept} 个本来就是 ${into.label}`, `${kept} already ${kept === 1 ? 'was' : 'were'} ${into.label}`) : '';
  if (results.length === 0) return { title: tr('没有转成', 'Could not be converted'), detail: failed[0]?.reason ?? '' };
  const review = results.filter((r) => r.warnings?.length);
  const notes = review.map((r) => `${r.outputName} · ${r.warnings!.map(said).join(' ')}`);
  if (failed.length > 0) return { title: tr(`${results.length} 个好了，${failed.length} 个没成`, `${results.length} done, ${failed.length} not`), detail: [`${failed[0].file.originalName}: ${failed[0].reason}`, ...notes].join('\n') };
  const title = results.length === 1 ? results[0].outputName : into ? tr(`${results.length} 个已变成 ${into.label}`, `${plural(results.length, 'file')} turned into ${into.label}`) : tr(`${results.length} 个都好了`, `${plural(results.length, 'file')} done`);
  const location = elsewhere ? tr(`原来的文件夹写不进去，放到了 ${folderName(elsewhere)}`, `The original folder is read-only, so it is in ${folderName(elsewhere)}`) : already;
  if (review.length) return {
    title: tr(`已完成，${review.length} 个需复核`, `Done, ${review.length} need review`),
    detail: [...notes, location].filter(Boolean).join('\n'),
  };
  return { title, detail: location };
}

function Status({ run, onStop, onRetry }: { run: Run; onStop: () => void; onRetry: () => void }) {
  if (!run.finished) {
    return (
      <>
        <span className="px-3 font-semibold">{run.into ? tr(`变成 ${run.into.label}`, `Into ${run.into.label}`) : tr('正在转换', 'Converting')}</span>
        {run.jobs.length > 1 && (
          <span className="pr-1 text-[13px] text-soft">
            {run.done} / {run.jobs.length}
          </span>
        )}
        <button type="button" className="btn btn-plain min-h-9 shrink-0 rounded-full px-3" onClick={onStop}>
          <Stop size={13} weight="fill" />
          {tr('停止', 'Stop')}
        </button>
      </>
    );
  }
  const { title, detail } = summary(run);
  return (
    <>
      <span className={`ml-1.5 grid size-6 shrink-0 place-items-center rounded-full text-sheet ${run.failed.length === 0 && !needsReview(run) ? 'bg-good' : run.results.length === 0 ? 'bg-bad' : 'bg-warn'}`}>
        {run.failed.length === 0 ? <Check size={14} weight="bold" /> : <X size={13} weight="bold" />}
      </span>
      <span className="min-w-0 py-1.5 pl-1 pr-3 text-left leading-snug">
        <span className="block truncate font-semibold">{title}</span>
        {detail && (
          <span className="block truncate text-[13px] text-soft" title={detail}>
            {detail}
          </span>
        )}
      </span>
      {run.failed.length > 0 && (
        <button type="button" className="btn btn-plain min-h-9 shrink-0 rounded-full px-3" onClick={onRetry}>
          {tr('在 Mutabo 里再试', 'Try again in Mutabo')}
        </button>
      )}
    </>
  );
}

/** One kind of file, and what it will become. */
function Kind({ name, files, action, asked, onClick }: { name: string; files: QuickInspectFile[]; action: Action | null | undefined; asked: boolean; onClick: () => void }) {
  const [first] = files;
  return (
    <button type="button" aria-pressed={asked} title={countOf(files)} className={`btn min-h-9 rounded-full px-2.5 ${action ? 'shrink-0' : 'min-w-12'} ${asked ? 'bg-tint text-hue-ink' : 'btn-quiet'} ${action === null ? 'opacity-70' : ''}`} onClick={onClick}>
      <FormIcon format={first.sourceFormat} category={first.category} size={20} />
      {action ? (
        <>
          <CaretRight size={11} weight="bold" className="-mx-0.5 shrink-0 text-soft" />
          <span className="shrink-0">{action.label}</span>
        </>
      ) : (
        <>
          <span className={`truncate ${action === null ? 'line-through' : ''}`}>{name}</span>
          <span className="shrink-0 text-[13px] font-medium">{files.length}</span>
        </>
      )}
    </button>
  );
}

/** Stands as close to the middle of the wheel as the screen allows. */
function Bar({ x, top, width, from, children, ...hover }: { x: number; top: number; width: number; from: number; children: ReactNode; onPointerMove: (e: React.PointerEvent) => void; onPointerLeave: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  return (
    <motion.div
      ref={box}
      initial={{ opacity: 0, y: from }}
      animate={{ opacity: size.width ? 1 : 0, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1], delay: 0.05 }}
      className="float absolute flex min-h-[46px] w-max items-center gap-1 rounded-full p-[5px]"
      style={{ top, left: within(x, size.width / 2 + 6, width) - size.width / 2, maxWidth: width - 12 }}
      {...hover}
    >
      {children}
    </motion.div>
  );
}

function Disc({ radius, children, ...hover }: { radius: number; children: ReactNode; onPointerMove: (e: React.PointerEvent) => void; onPointerLeave: () => void; ref?: React.Ref<HTMLDivElement> }) {
  return (
    <motion.div
      initial={{ scale: 0.7, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.1 } }}
      transition={{ type: 'spring', duration: 0.36, bounce: 0.2 }}
      className="flex flex-col items-center justify-center overflow-hidden rounded-full bg-sheet p-4 text-center shadow-[var(--lift)]"
      style={{ width: radius * 2, height: radius * 2 }}
      {...hover}
    >
      {children}
    </motion.div>
  );
}

/** The wheel draws together into a ring, which closes around the files as they are converted. */
function Ring({ radius, run, open, hover, ref }: { radius: number; run: Run; open: boolean; hover: { onPointerMove: (e: React.PointerEvent) => void; onPointerLeave: () => void }; ref?: React.Ref<HTMLDivElement> }) {
  const none = run.finished && run.results.length === 0;
  const share = run.finished ? 1 : Math.max(0.03, run.progress);
  const [first] = run.jobs;
  const form = run.progress > 0.5 && !none ? (run.into ?? first.action) : { format: first.file.sourceFormat, category: first.file.category };
  const [inner, outer] = [radius - 14, radius + 14];
  const colour = none ? '--bad' : run.finished ? (run.failed.length > 0 || needsReview(run) ? '--warn' : '--good') : `--wave-${(run.into ?? first.action).category}`;
  const size = 2 * outer;
  return (
    <motion.div ref={ref} initial={{ scale: 1.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.12 } }} transition={SETTLE} className="relative grid place-items-center rounded-full" style={{ width: size, height: size }} {...hover}>
      <svg width={size} height={size} viewBox={`${-outer} ${-outer} ${size} ${size}`} className="absolute inset-0 overflow-visible" aria-hidden="true">
        <circle r={radius} fill={open ? 'none' : '#0f111c'} stroke="#0a0c15" strokeWidth="26" style={{ filter: 'drop-shadow(0 0 1px rgb(255 255 255 / 0.22)) drop-shadow(0 8px 14px rgb(6 8 16 / 0.36))' }} />
      </svg>
      <ScaleRing inner={inner} outer={outer} start={Math.PI} slice={Math.PI * 2} parts={1} share={share} colour={colour} />
      {!open && <MorphIcon format={form.format} category={form.category} size={radius} className="relative" />}
    </motion.div>
  );
}
