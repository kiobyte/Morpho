import { conversionNote } from '../../shared/conversionNotes.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowClockwise, ArrowUUpLeft, DownloadSimple, Eye, EyeSlash, FolderOpen, LockSimple, Package, Plus, Repeat, SquaresFour, Stack, Stop, Warning } from '@phosphor-icons/react';
import type { FormatDefinition, InstallableTool, UploadedFileItem } from '../../shared/types';
import { differs, isLocked, isPending, similarTo, type Converter, type HistoryRecord } from '../hooks/useConverter';
import type { PresetStore } from '../hooks/usePresets';
import { useEstimates } from '../hooks/useEstimates';
import type { Near } from '../form/field';
import { FormIcon } from '../form/FormIcon';
import { StageSlot } from '../form/StageCanvas';
import { categoryOf, labelOf } from '../form/formats';
import { soundOf, wordsOf } from '../form/looks';
import { calm, stage } from '../form/stage';
import { groupTargets, type TargetGroup } from '../form/targets';
import { plural, said, tr } from '../i18n/lang';
import { SourcePreview } from '../inspect/SourcePreview';
import { useAccent } from '../ui/accent';
import { IconButton, isComposing } from '../ui/controls';
import { InstallTool, TOOL_NAMES } from '../ui/InstallTool';
import { Popover } from '../ui/layers';
import { Digits, Swap } from '../ui/motion';
import { useWindowSize } from '../ui/useWindowSize';
import { describeChange, describeFile, formatBytes, seconds } from '../utils/formatUtils';
import { reasonOf } from '../utils/reason';
import { FileList, isBusy, pictureOf, sourcePicture } from './FileList';
import { FormatWheel } from './FormatWheel';
import { OptionsPanel } from './OptionsPanel';
import { PresetMenu } from './PresetMenu';
import { SavingRows, parentFolder, savedFileName } from './Saving';

export interface ConvertProps {
  conv: Converter;
  presets: PresetStore;
  /** Files are being dragged over the window. */
  reaching: boolean;
  shortcut?: string;
  onAdd: () => void;
  onInspect: (item: UploadedFileItem) => void;
  onMade: (record: HistoryRecord) => void;
}

type Phase = 'choose' | 'working' | 'done';

/** A conversion that takes no time at all is still seen happening. */
const LEAST = 1100;
/** Long enough to read that everything is done. */
const LAST = 380;
/** Width of what lies on the left when there are several files. */
const LIST = 264;
const COLUMN = 324;

const finishedOf = (item: UploadedFileItem) => (item.status === 'done' && !item.paramsDirty ? item.result : undefined);

function usePhase(item: UploadedFileItem, again: boolean): Phase {
  const busy = isBusy(item);
  const done = Boolean(finishedOf(item));
  const [run, setRun] = useState<{ id: string; since: number } | null>(null);
  useLayoutEffect(() => {
    if (busy) setRun((now) => (now?.id === item.id ? now : { id: item.id, since: performance.now() }));
    else if (!done) setRun(null);
  }, [busy, done, item.id]);
  useEffect(() => {
    if (busy || !run) return;
    const wait = run.id !== item.id || calm() ? 0 : Math.max(LAST, LEAST - (performance.now() - run.since));
    const timer = setTimeout(() => setRun(null), wait);
    return () => clearTimeout(timer);
  }, [busy, run, item.id]);
  if (busy || (done && run?.id === item.id)) return 'working';
  return done && !again ? 'done' : 'choose';
}

/**
 * While several files are converted, the one that is being worked on is shown, until another one is picked by hand. Between
 * two of them nothing is done yet, so the phase stays the same.
 */
function useFollow(conv: Converter, item: UploadedFileItem, phase: Phase): Phase {
  const { items, setSelectedId, followRef: follow } = conv;
  const running = items.length > 1 && items.some(isBusy);
  useEffect(() => {
    if (!running) return;
    if (item.id !== follow.current.id) follow.current.on = false;
    if (!follow.current.on || item.status === 'converting' || (phase === 'working' && item.status !== 'queued')) return;
    const next = items.find((i) => i.status === 'converting');
    if (!next) return;
    follow.current.id = next.id;
    setSelectedId(next.id);
  }, [running, items, item, phase, follow, setSelectedId]);
  return phase === 'done' && running && follow.current.on && follow.current.id === item.id ? 'working' : phase;
}

const wide = (picture: string | null) => picture && `${picture}?wide=1`;

/** Without a place of its own, the focus would be lost with the button that was pressed. */
function useKeepFocus(page: RefObject<HTMLElement | null>, land: string) {
  const last = useRef(land);
  useEffect(() => {
    if (last.current === land) return;
    last.current = land;
    const { activeElement } = document;
    const leaving = activeElement?.closest<HTMLElement>('[data-land]');
    if (activeElement !== document.body && !(leaving && leaving.dataset.land !== land)) return;
    page.current?.querySelector<HTMLElement>(`[data-land="${CSS.escape(land)}"]`)?.focus({ preventScroll: true });
  }, [page, land]);
}

/** What lies on the wing for a file: its picture, its sound, or how it begins. */
const lookOf = (item: UploadedFileItem): string =>
  wide(sourcePicture(item)) ??
  (item.category === 'audio' ? soundOf(item.sourceFormat, item.previewUrl, item.size) : wordsOf(item.sourceFormat, item.textSnippet));

function lookOfResult(item: UploadedFileItem): string {
  const result = finishedOf(item);
  if (result) {
    const { outputFormat, outputCategory, previewUrl, outputSize, textPreview } = result;
    return (
      wide(pictureOf(outputFormat, outputCategory, previewUrl)) ??
      (outputCategory === 'audio' ? soundOf(outputFormat, previewUrl, outputSize) : wordsOf(outputFormat, textPreview))
    );
  }
  // Until it is there: a picture stays what it was, anything else shows what it is going to be
  const from = sourcePicture(item);
  return from && ['image', 'video'].includes(categoryOf(item.targetFormat)) ? wide(from)! : wordsOf(item.targetFormat);
}

export function Convert(props: ConvertProps) {
  const { conv, reaching, onAdd, onMade, onInspect } = props;
  const item = conv.selectedItem!;
  const { capabilities, items } = conv;
  const targets = useMemo(() => capabilities!.conversionMap[item.sourceFormat] ?? [], [capabilities, item.sourceFormat]);
  const groups = useMemo(() => groupTargets(item.sourceFormat, item.category, targets), [item.sourceFormat, item.category, targets]);
  useAccent(categoryOf(item.targetFormat));

  const [again, setAgain] = useState<string | null>(null);
  const phase = useFollow(conv, item, usePhase(item, again === item.id));
  useEffect(() => {
    if (phase === 'working') setAgain(null);
  }, [phase]);

  const page = useRef<HTMLElement>(null);
  const land = phase === 'choose' ? `choose ${item.id}` : phase;
  useKeepFocus(page, land);

  const [width, height] = useWindowSize();
  const several = items.length > 1;
  const edge = Math.min(64, Math.max(24, width * 0.044));
  const near: Near = {
    ...{
      choose: { margin: 'side', room: COLUMN + edge + Math.min(92, width * 0.05) } as const,
      working: { margin: 'none', room: 0 } as const,
      done: { margin: 'foot', room: 226 } as const,
    }[phase],
    left: several ? LIST : 0,
  };
  const target = { format: item.targetFormat, category: categoryOf(item.targetFormat) };
  const result = finishedOf(item);
  const progress = phase === 'choose' ? 0 : result ? 1 : item.status === 'converting' ? Math.min(0.97, item.progress / 100) : 0;

  return (
    <section ref={page} className="near dark relative h-full" style={{ '--edge-x': `${edge}px` } as CSSProperties} aria-label={item.originalName}>
      <StageSlot
        id={item.id}
        near={near}
        from={{ format: item.sourceFormat, category: item.category }}
        to={target}
        progress={progress}
        working={phase === 'working'}
        pictureFrom={lookOf(item)}
        pictureTo={lookOfResult(item)}
        reaching={reaching}
        className="absolute inset-0 -top-[60px]"
      />
      {several && (
        <div className="pointer-events-none absolute bottom-5 left-5 top-2 flex items-start [&>*]:pointer-events-auto" style={{ maxHeight: phase === 'choose' ? undefined : 'calc(100% - 240px)' }}>
          <FileList conv={conv} selected={item} height={height} reaching={reaching} onAdd={onAdd} onMade={onMade} />
        </div>
      )}
      <p role="status" className="sr-only">
        {phase === 'working' ? tr('正在转换', 'Converting') : phase === 'done' ? outcomeOf(items) : ''}
      </p>
      <Swap id={land} block className="pointer-events-none !absolute inset-0" inner="absolute inset-0 [&>*]:pointer-events-auto">
        {phase === 'choose' ? (
          <Choose {...props} item={item} targets={targets} groups={groups} done={Boolean(result)} onBack={() => setAgain(null)} />
        ) : phase === 'working' ? (
          <Working conv={conv} item={item} />
        ) : (
          <Done conv={conv} item={item} result={result!} onInspect={onInspect} onAgain={() => setAgain(item.id)} />
        )}
      </Swap>
      {reaching && !several && (
        <p className="glass pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-full bg-sheet px-5 py-2.5 font-semibold">{tr('松手就加进来', 'Let go to add them')}</p>
      )}
    </section>
  );
}

const roughly = (bytes: number) => formatBytes(Number(bytes.toPrecision(2)));

function Choose({
  conv,
  presets,
  shortcut,
  onAdd,
  item,
  targets,
  groups,
  done,
  onBack,
}: ConvertProps & { item: UploadedFileItem; targets: string[]; groups: TargetGroup[]; done: boolean; onBack: () => void }) {
  const column = useRef<HTMLElement>(null);
  const formats = useMemo(() => groups.flatMap((g) => g.formats), [groups]);
  const target = formats.find((f) => f.id === item.targetFormat);
  const similar = conv.items.filter((i) => i.category === item.category);
  const facts = [labelOf(item.sourceFormat), formatBytes(item.size), ...describeFile(item.metadata)].join(tr('，', ', '));
  const mismatch = item.detection?.extensionMismatch;
  const estimates = useEstimates(item, formats);
  const notes = useMemo(() => Object.fromEntries(Object.entries(estimates).map(([format, size]) => [format, tr(`约 ${roughly(size)}`, `about ${roughly(size)}`)])), [estimates]);

  return (
    <aside ref={column} data-land={`choose ${item.id}`} tabIndex={-1} className="absolute bottom-[clamp(18px,5vh,46px)] right-[var(--edge-x)] top-3 flex w-[324px] flex-col outline-none" aria-label={tr('设置', 'Settings')}>
      <header className="flex shrink-0 items-start gap-1.5">
        <div className="min-w-0 flex-1">
          <h1 className="copyable truncate text-[17px] font-bold" title={item.nativePath ?? item.originalName}>
            {item.originalName}
          </h1>
          <p className="truncate text-[13px] text-soft" title={item.detection && tr(item.detection.detailZh, item.detection.detailEn)}>
            {facts}
          </p>
          {item.inspectionError && <p className="text-[13px] text-warn">{said(item.inspectionError)}</p>}
          {mismatch && (
            <p className="text-[13px] text-warn">
              {tr(
                `后缀写的是 .${item.detection!.originalExtension}，里面其实是 ${labelOf(item.sourceFormat)}`,
                `Named .${item.detection!.originalExtension}, but it is really ${labelOf(item.sourceFormat)}`
              )}
            </p>
          )}
          {item.chainFrom && <p className="truncate text-[13px] text-soft">{tr(`由 ${item.chainFrom.parentName} 转换而来`, `Made from ${item.chainFrom.parentName}`)}</p>}
        </div>
        {!item.locked && <SourcePreview item={item} details={facts} />}
        {done && (
          <IconButton label={tr('回到结果', 'Back to the result')} onClick={onBack}>
            <ArrowUUpLeft size={17} />
          </IconButton>
        )}
        {conv.items.length === 1 && (
          <IconButton label={tr('再加几个文件', 'Add more files')} onClick={onAdd}>
            <Plus size={17} weight="bold" />
          </IconButton>
        )}
        <PresetMenu
          item={item}
          presets={presets.presets}
          allowedTargets={targets}
          categoryOf={categoryOf}
          similar={similar.length}
          namingTemplate={conv.namingTemplate}
          shortcut={shortcut}
          onApply={(preset, scope) => conv.applyUserPreset(preset, scope, item.id)}
          onCreate={async (input) => {
            try {
              const made = await presets.createPreset(input);
              if (made) conv.showToast(tr(`预设「${made.name}」已保存`, `Preset "${made.name}" saved`), 'success');
              return Boolean(made);
            } catch (err) {
              conv.showToast(reasonOf(err, tr('预设没有保存', 'Could not save the preset')), 'error');
              return false;
            }
          }}
          onDelete={(id) => void presets.deletePreset(id)}
        />
      </header>

      <div className="h-[clamp(200px,calc(56vh-140px),330px)] shrink-0">
        <FormatWheel
          formats={formats}
          value={item.targetFormat}
          notes={notes}
          onChange={(id) => {
            conv.setTargetFormatForItem(item.id, id);
            const box = column.current?.getBoundingClientRect();
            if (box) stage.ring(box.left - 40, box.top + 190, 0.3);
          }}
          onTurn={(position) => {
            const at = Math.floor(position);
            const [a, b] = [formats[at], formats[Math.min(formats.length - 1, at + 1)]];
            if (a && b) stage.between({ format: a.id, category: a.category }, { format: b.id, category: b.category }, position - at);
          }}
        >
          <div className="flex items-baseline justify-between gap-4 pt-1">
            <Outlook item={item} target={target} size={estimates[item.targetFormat]} />
            <AllFormats conv={conv} item={item} groups={groups} />
          </div>
        </FormatWheel>
      </div>

      {isLocked(item) && <Unlock key={item.id} conv={conv} item={item} />}

      {item.status === 'error' && (
        <div className="shrink-0 pb-4 pt-2 text-[13px]" role="alert">
          {item.needs ? (
            <>
              <p className="pb-2">
                {tr(`转这个要用 ${TOOL_NAMES[item.needs]}，这台电脑上还没有。装好后会接着转。`, `This needs ${TOOL_NAMES[item.needs]}, which is not on this computer yet. The conversion goes on once it is installed.`)}
              </p>
              <InstallTool key={item.needs} tool={item.needs} onDone={conv.refreshCapabilities} />
            </>
          ) : (
            <p className="copyable line-clamp-4 text-bad" title={item.error && said(item.error)}>
              {item.error && said(item.error)}
            </p>
          )}
        </div>
      )}

      <div className="edge-fade -mx-3 min-h-0 flex-1 overflow-y-auto px-3 [scrollbar-width:none]">
        <div key={`${item.id} ${item.targetFormat}`} className="bloom">
          <OptionsPanel item={item} capabilities={conv.capabilities!} onChange={(patch) => conv.updateItemOptions(item.id, patch)} />
        </div>
        <SavingRows plain conv={conv} sample={item} />
      </div>

      <ForAll conv={conv} item={item} />

      <Go conv={conv} item={item} />
    </aside>
  );
}

/** The Go button belongs to this form too, and converts the file once it is open. */
const UNLOCK = 'unlock';

/** Where the password of a file is typed. */
function Unlock({ conv, item }: { conv: Converter; item: UploadedFileItem }) {
  const field = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const others = conv.items.filter((file) => file.locked && file.id !== item.id).map((file) => file.id);
  const [visible, setVisible] = useState(false);
  const [trying, setTrying] = useState(false);
  const [takesLong, setTakesLong] = useState(false);
  const [problem, setProblem] = useState('');
  const [needs, setNeeds] = useState<InstallableTool>();
  useEffect(() => {
    if (document.activeElement === document.body) field.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!trying) return setTakesLong(false);
    const timer = setTimeout(() => setTakesLong(true), 3000);
    return () => clearTimeout(timer);
  }, [trying]);

  const openIt = async (convert: boolean) => {
    if (trying) return;
    if (!password) {
      field.current?.focus();
      setProblem(tr('先输入密码', 'Type the password first'));
      return;
    }
    setTrying(true);
    setProblem('');
    const { open, needs, error } = await conv.unlock(item.id, password, selected);
    setTrying(false);
    setNeeds(needs);
    if (open) {
      if (convert) void conv.convertSingleItem(item);
    } else if (!needs) {
      setProblem(error ? said(error) : tr('密码不对，再试一次', 'That is not the password. Try again'));
      field.current?.select();
    }
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void openIt(((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'convert');
  };
  // Elsewhere these keys convert all files that are ready, which this one is not until its password has been tried
  const keyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || isComposing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    void openIt(true);
  };

  const Visibility = visible ? EyeSlash : Eye;
  return (
    <form id={UNLOCK} className="shrink-0 pb-4 pt-2 text-[13px]" onSubmit={submit} onKeyDown={keyDown}>
      <label htmlFor="password" className="flex items-center gap-1.5 text-[14px] font-semibold">
        <LockSimple size={15} weight="fill" className="text-warn" />
        {item.sourceFormat === 'pdf' ? tr('这个 PDF 设了密码', 'This PDF has a password') : tr('这个压缩包设了密码', 'This archive has a password')}
      </label>
      <div className="flex gap-2 pt-2">
        <span className="relative min-w-0 flex-1">
          <input
            ref={field}
            id="password"
            className="field pr-10"
            type={visible ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            maxLength={500}
            value={password}
            placeholder={tr('输入密码', 'Type it here')}
            aria-invalid={Boolean(problem)}
            aria-describedby="password-note"
            onChange={(e) => {
              setPassword(e.target.value);
              setProblem('');
            }}
          />
          <IconButton label={visible ? tr('隐藏密码', 'Hide the password') : tr('显示密码', 'Show the password')} className="!absolute right-1 top-1/2 !size-8 -translate-y-1/2" onClick={() => setVisible(!visible)}>
            <Visibility size={16} />
          </IconButton>
        </span>
        <button type="submit" className="btn btn-plain" disabled={trying}>
          {trying ? tr('正在打开', 'Opening') : tr('打开', 'Open')}
        </button>
      </div>
      {others.length > 0 && (
        <label className="flex items-center gap-2 pt-2">
          <input type="checkbox" disabled={trying} checked={selected.length > 0}
            onChange={(event) => setSelected(event.target.checked ? others : [])} />
          {tr(`也尝试打开队列中另外 ${selected.length || others.length} 个锁定文件`, `Also try this password on ${selected.length || others.length} other locked file(s)`)}
        </label>
      )}
      <p id="password-note" role={problem ? 'alert' : undefined} className={`pt-1.5 ${problem ? 'text-bad' : 'text-soft'}`}>
        {problem ||
          (takesLong && tr('大的压缩包要检查一会儿，这时可以先转别的文件。', 'Checking a large archive takes a while. You can convert other files in the meantime.')) ||
          (item.error && said(item.error)) ||
          tr('转好的文件不带密码。', 'The new file will have no password.')}
      </p>
      {needs && !(needs === '7zip' && conv.capabilities?.sevenZipAvailable) && (
        <div className="pt-2">
          <p className="pb-2">{tr(`打开它要用 ${TOOL_NAMES[needs]}，这台电脑上还没有。`, `Opening it needs ${TOOL_NAMES[needs]}, which is not on this computer yet.`)}</p>
          <InstallTool tool={needs} onDone={conv.refreshCapabilities} />
        </div>
      )}
    </form>
  );
}

/** Below the chosen name: about how large the result will be, or what the format is good for. */
function Outlook({ item, target, size }: { item: UploadedFileItem; target?: FormatDefinition; size?: number }) {
  const note = conversionNote(item.sourceFormat, item.targetFormat, item.options.ocrMode);
  if (note) return <span className="min-w-0 flex-1 text-[13px] leading-snug text-warn">{said(note)}</span>;
  const change = size ? describeChange(item.size, size) : null;
  return (
    <Swap id={size ? 'size' : (target?.id ?? '')} block className="min-w-0 flex-1 text-[13px] leading-snug">
      {size && change ? (
        <span className={`text-[14px] font-semibold ${change.smaller ? 'text-good' : 'text-soft'}`}>{tr(`约 ${roughly(size)}，${change.text}`, `About ${roughly(size)}, ${change.text}`)}</span>
      ) : (
        <span className="line-clamp-2 text-soft">{target && tr(target.descriptionZh, target.descriptionEn)}</span>
      )}
    </Swap>
  );
}

/** Once one file is set differently from the others: a way to set all of them like it. */
function ForAll({ conv, item }: { conv: Converter; item: UploadedFileItem }) {
  const similar = similarTo(item, conv.items, conv.capabilities);
  const others = similar.filter((i) => differs(i, item));
  if (others.length === 0) return null;
  const format = labelOf(item.targetFormat);
  return (
    <button type="button" className="btn btn-raised bloom -mb-2 mt-3 h-10 w-full shrink-0 rounded-full" onClick={() => conv.copyToSimilar(item.id)}>
      <Stack size={17} weight="fill" />
      {others.some((i) => i.targetFormat !== item.targetFormat)
        ? tr(`全部 ${similar.length} 个都变成 ${format}`, `Turn all ${similar.length} into ${format}`)
        : tr(`这些设置用于全部 ${similar.length} 个`, `Use these settings for all ${similar.length}`)}
    </button>
  );
}

/** The one button that starts everything. */
function Go({ conv, item }: { conv: Converter; item: UploadedFileItem }) {
  const pending = conv.items.filter(isPending);
  const busy = conv.items.filter(isBusy);
  const big = 'h-[54px] rounded-full';
  if (busy.length > 0) {
    return (
      <div className={`glass mt-4 flex shrink-0 items-center gap-3 bg-sheet pl-6 pr-2 ${big}`}>
        <span className="min-w-0 flex-1 truncate">{tr(`正在转另外 ${busy.length} 个`, `Converting ${plural(busy.length, 'other')}`)}</span>
        <button type="button" className="btn btn-raised h-10 rounded-full px-4" onClick={() => conv.cancelItems(busy.map((i) => i.id))}>
          <Stop size={14} weight="fill" />
          {busy.length > 1 ? tr('全部停止', 'Stop all') : tr('停止', 'Stop')}
        </button>
      </div>
    );
  }
  const all = pending.length > 1 || (pending.length === 1 && !isPending(item));
  const one = (
    <span className="flex items-baseline gap-1.5">
      {tr('变成', 'Turn into')}
      <Swap id={item.targetFormat}>{labelOf(item.targetFormat)}</Swap>
    </span>
  );
  // Opens the file first, with the password that was typed
  const alone: ButtonHTMLAttributes<HTMLButtonElement> = isLocked(item)
    ? { type: 'submit', form: UNLOCK, value: 'convert' }
    : { type: 'button', onClick: () => void conv.convertSingleItem(item) };
  return (
    <div className="mt-4 flex shrink-0 gap-2">
      {all && (
        <button {...alone} className={`btn btn-raised px-5 ${big}`}>
          {tr('只转这个', 'Only this one')}
        </button>
      )}
      <button {...(all ? { type: 'button', onClick: () => void conv.convertAllPending() } : alone)} className={`btn btn-main min-w-0 flex-1 text-[16px] ${big}`} title="Ctrl+Enter">
        {all ? tr(`转换 ${pending.length} 个文件`, `Convert ${plural(pending.length, 'file')}`) : one}
      </button>
    </div>
  );
}

function Working({ conv, item }: { conv: Converter; item: UploadedFileItem }) {
  const busy = conv.items.filter(isBusy);
  const share = finishedOf(item) ? 100 : item.status === 'converting' ? Math.round(item.progress) : 0;
  const several = conv.items.length > 1;
  const from = labelOf(item.sourceFormat);
  const to = labelOf(item.targetFormat);
  const pill = 'name glass absolute top-5 rounded-full bg-sheet px-[18px] py-2 text-[14px] font-extrabold leading-tight [font-stretch:125%]';
  return (
    <div data-land="working" tabIndex={-1} className="outline-none">
      <span className={pill} style={{ left: several ? LIST + 40 : 40 }}>
        {to}
      </span>
      <span className={`${pill} right-10`}>{from}</span>
      <div className="absolute inset-x-[var(--edge-x)] bottom-9 flex items-end justify-between gap-8">
        <div className="min-w-0">
          <div
            role="progressbar"
            aria-label={item.originalName}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={share}
            className="name flex text-[clamp(72px,8vw,116px)] font-extrabold leading-none tracking-[-0.01em] [font-stretch:140%]"
          >
            <Digits value={String(share)} />
            <span className="leading-[1.1]">%</span>
          </div>
          <p className="mt-3 truncate text-[15px]">{tr(`${item.originalName} 正在变成 ${to}`, `Turning ${item.originalName} into ${to}`)}</p>
          <p className="mt-0.5 min-h-[21px] truncate text-soft">
            {[
              item.status === 'queued' ? tr('前面的完成后就开始', 'Starts when the ones before are done') : item.status === 'converting' && (item.progress >= 100 ? tr('马上就好', 'Nearly there') : item.stageMessage && said(item.stageMessage)),
              busy.length > 1 && tr(`还剩 ${busy.length} 个`, `${busy.length} to go`),
            ]
              .filter(Boolean)
              .join(tr('，', ', '))}
          </p>
        </div>
        <div className="mb-1 flex shrink-0 gap-2.5">
          {busy.length > 1 && isBusy(item) && (
            <button type="button" className="btn btn-raised h-12 rounded-full px-6" onClick={() => conv.cancelItems([item.id])}>
              {tr('只停这个', 'Stop this one')}
            </button>
          )}
          <button type="button" className="btn btn-raised h-12 rounded-full px-7" disabled={busy.length === 0} onClick={() => conv.cancelItems(busy.map((i) => i.id))}>
            <Stop size={14} weight="fill" />
            {busy.length > 1 ? tr('全部停止', 'Stop all') : tr('停止', 'Stop')}
          </button>
        </div>
      </div>
    </div>
  );
}

function Done({
  conv,
  item,
  result,
  onInspect,
  onAgain,
}: {
  conv: Converter;
  item: UploadedFileItem;
  result: NonNullable<UploadedFileItem['result']>;
  onInspect: (item: UploadedFileItem) => void;
  onAgain: () => void;
}) {
  const finished = conv.items.flatMap((i) => finishedOf(i) ?? []);
  const pending = conv.items.filter(isPending);
  const busy = conv.items.filter(isBusy);
  const saved = window.mutaboDesktop && result.savedPath;
  // Once nothing but failures is left, it is about all of them together
  const together = finished.length > 1 && conv.items.every((i) => finishedOf(i) || i.status === 'error');
  const warnings = together
    ? finished.flatMap((r) => (r.warnings ?? []).map((warning) => `${r.outputName} · ${said(warning)}`))
    : (result.warnings ?? []).map(said);
  const flagged = finished.filter((r) => r.warnings?.length).length;
  const [before, after] = together ? [sum(finished.map((r) => r.sourceSize)), sum(finished.map((r) => r.outputSize))] : [result.sourceSize, result.outputSize];
  const change = describeChange(before, after);
  const name = savedFileName(result);
  const original = item.category === 'image' ? tr('原图', 'the original') : tr('原文件', 'the original');
  const beside = (i: UploadedFileItem) => Boolean(window.mutaboDesktop && i.nativePath && i.result?.savedPath && folderOf(i.nativePath) === folderOf(i.result.savedPath));
  const folders = new Set(finished.map((r) => (window.mutaboDesktop && r.savedPath ? folderOf(r.savedPath) : '')));
  const where = !together
    ? beside(item)
      ? tr(`${name} 就在${original}旁边`, `${name} is next to ${original}`)
      : saved
        ? tr(`${name} 在 ${parentFolder(result.savedPath!)} 里`, `${name} is in ${parentFolder(result.savedPath!)}`)
        : name
    : folders.has('')
      ? ''
      : conv.items.every((i) => !finishedOf(i) || beside(i))
        ? tr('都在各自的原文件旁边', 'Each is next to its original')
        : folders.size === 1
          ? tr(`都在 ${parentFolder(result.savedPath!)} 里`, `All in ${parentFolder(result.savedPath!)}`)
          : tr(`放在 ${folders.size} 个文件夹里`, `In ${folders.size} folders`);
  return (
    <div data-land="done" tabIndex={-1} className="absolute inset-x-[var(--edge-x)] bottom-6 outline-none">
      <div className="flex items-start justify-between gap-8">
        <div className="min-w-0 max-w-[36%] flex-1">
          <h1 className="text-[clamp(28px,2.7vw,38px)] font-bold leading-[1.25] tracking-[-0.01em]">{outcomeOf(conv.items)}</h1>
          <p className="mt-1.5 truncate text-soft" title={together ? undefined : (result.savedPath ?? name)}>
            {where}
          </p>
        </div>
        <div className="min-w-0 flex-1">
          <p className="name truncate text-[clamp(34px,3.6vw,52px)] font-extrabold leading-[1.1] [font-stretch:140%]">{together ? tr(`共 ${formatBytes(after)}`, formatBytes(after)) : formatBytes(after)}</p>
          <p className={`mt-1 truncate font-semibold ${change.smaller ? 'text-good' : 'text-soft'}`}>
            {together
              ? [tr(`原来共 ${formatBytes(before)}`, `Was ${formatBytes(before)} in all`), change.smaller ? tr(`省了 ${formatBytes(before - after)}`, `${formatBytes(before - after)} saved`) : change.text].join(tr('，', ', '))
              : [tr(`原来 ${formatBytes(before)}`, `Was ${formatBytes(before)}`), change.text].filter(Boolean).join(tr('，', ', '))}
            {!together && <span className="font-normal text-soft">{tr(`，用时 ${seconds(result.durationMs)}`, `, in ${seconds(result.durationMs)}`)}</span>}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3 pt-1.5">
          <button type="button" className="btn btn-raised h-12 rounded-full px-[30px]" onClick={() => onInspect(item)}>
            {item.category === 'image' ? tr('对比原图', 'Compare') : tr('对比', 'Compare')}
          </button>
          {busy.length > 0 ? (
            <button type="button" className="btn btn-white h-12 rounded-full px-9 text-[15px]" onClick={() => conv.setSelectedId((busy.find((i) => i.status === 'converting') ?? busy[0]).id)}>
              {tr(`看剩下 ${busy.length} 个的进度`, `See the other ${busy.length === 1 ? 'one' : busy.length} convert`)}
            </button>
          ) : pending.length > 0 ? (
            <button type="button" className="btn btn-white h-12 rounded-full px-9 text-[15px]" onClick={() => void conv.convertAllPending()}>
              {pending.every((i) => i.status === 'error')
                ? tr(`没成功的 ${pending.length} 个再试一次`, `Try the failed ${pending.length === 1 ? 'one' : pending.length} again`)
                : tr(`转换剩下 ${pending.length} 个`, `Convert the other ${pending.length}`)}
            </button>
          ) : (
            <button type="button" className="btn btn-white h-12 rounded-full px-9 text-[15px]" onClick={conv.startOver}>
              {together ? tr('再转一批', 'Convert more') : tr('再转一个', 'Convert another')}
            </button>
          )}
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between gap-6">
        <div className="flex shrink-0 gap-2">
          {saved ? (
            <Also icon={<FolderOpen size={18} weight="bold" />} onClick={() => void conv.revealOutput(result)}>
              {tr('打开所在文件夹', 'Show in folder')}
            </Also>
          ) : (
            <Also icon={<DownloadSimple size={18} weight="bold" />} onClick={() => void conv.saveOrDownloadResult(result)}>
              {tr('下载', 'Download')}
            </Also>
          )}
          <Also icon={<Repeat size={18} weight="bold" />} onClick={onAgain}>
            {tr('换个格式再转', 'Another format')}
          </Also>
          <Also icon={<ArrowClockwise size={18} weight="bold" />} onClick={() => void conv.chainOutputToInput(result.jobId, result.savedPath, result.sensitive)}>
            {tr('拿结果接着转', 'Convert the result')}
          </Also>
          {finished.length > 1 && (
            <Also icon={<Package size={18} weight="bold" />} onClick={() => void conv.downloadBatchZip()}>
              {tr('打包成 ZIP', 'Pack into a ZIP')}
            </Also>
          )}
        </div>
        {warnings.length > 0 && (
          <p className="line-clamp-2 min-w-0 text-right text-[13px] text-warn" title={warnings.join('\n')}>
            <Warning size={14} weight="fill" className="mr-1 inline align-[-2px]" />
            {together ? tr(`${flagged} 个结果需复核，请在列表中查看`, `Review ${plural(flagged, 'result')} in the list`) : warnings.join(' ')}
          </p>
        )}
      </div>
    </div>
  );
}

const sum = (numbers: number[]) => numbers.reduce((all, n) => all + n, 0);

/** How it went, in a few words. */
function outcomeOf(items: UploadedFileItem[]): string {
  const done = items.filter(finishedOf).length;
  const failed = items.filter((i) => i.status === 'error').length;
  if (done < 2 || done + failed < items.length) return tr('转好了', 'Done');
  return failed > 0 ? tr(`${done} 个转好了，${failed} 个没成功`, `${done} done, ${failed} failed`) : tr(`${done} 个都转好了`, `All ${done} are done`);
}

const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '');

function Also({ icon, onClick, children }: { icon: ReactNode; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="btn btn-raised h-10 rounded-full px-4" onClick={onClick}>
      {icon}
      {children}
    </button>
  );
}

function AllFormats({ conv, item, groups }: { conv: Converter; item: UploadedFileItem; groups: TargetGroup[] }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const pick = (id: string) => {
    conv.setTargetFormatForItem(item.id, id);
    setOpen(false);
  };
  const pdfTools = item.sourceFormat === 'pdf' && groups.some((g) => g.formats.some((f) => f.id === 'pdf'));
  return (
    <>
      <button ref={button} type="button" aria-expanded={open} className="btn btn-raised -my-2 shrink-0 rounded-full" onClick={() => setOpen(!open)}>
        <SquaresFour size={17} weight="fill" />
        {tr(`全部 ${groups.reduce((n, g) => n + g.formats.length, 0)} 种`, `All ${groups.reduce((n, g) => n + g.formats.length, 0)}`)}
      </button>
      <Popover anchor={button} open={open} side="below" align="end" width={480} label={tr('选择格式', 'Choose a format')} onClose={() => setOpen(false)}>
        <div className="space-y-3 p-2">
          {pdfTools && (
            <div className="flex gap-2">
              {(['compress', 'split'] as const).map((pdfOperation) => (
                <button
                  key={pdfOperation}
                  type="button"
                  className="btn btn-plain flex-1"
                  onClick={() => {
                    pick('pdf');
                    conv.updateItemOptions(item.id, { pdfOperation });
                  }}
                >
                  {pdfOperation === 'compress' ? tr('压缩这份 PDF', 'Compress this PDF') : tr('拆分这份 PDF', 'Split this PDF')}
                </button>
              ))}
            </div>
          )}
          {groups.map((group) => (
            <div key={group.title}>
              <h3 className="px-1.5 pb-1 text-[13px] text-soft">{group.title}</h3>
              <div className="grid grid-cols-4 gap-1">
                {group.formats.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    data-active={f.id === item.targetFormat}
                    title={said(conversionNote(item.sourceFormat, f.id, item.options.ocrMode) ?? tr(f.descriptionZh, f.descriptionEn))}
                    className="menu-item gap-2 px-2"
                    onClick={() => pick(f.id)}
                  >
                    <FormIcon format={f.id} category={f.category} size={24} />
                    <span className="name truncate text-[13px]" style={{ fontStretch: f.label.length > 6 ? '72%' : undefined }}>
                      {f.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}
