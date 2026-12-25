import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowsClockwise, Check, DotsThree, FolderOpen, Plus, Trash, Warning } from '@phosphor-icons/react';
import type { EngineCapabilities, FormatCategory, FormatDefinition, UserPreset, WatchActivityEvent, WatchRule } from '../../shared/types';
import type { Converter } from '../hooks/useConverter';
import { FormIcon, MorphIcon } from '../form/FormIcon';
import { categoryOf, labelOf } from '../form/formats';
import { CATEGORIES, categoryName, getLang, plural, said, tr } from '../i18n/lang';
import { Choice, IconButton, Switch, SwitchLine, Tick, isComposing } from '../ui/controls';
import { Confirm, Popover } from '../ui/layers';
import { formatRelativeTime } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';
import { BackgroundSwitches } from './BackgroundSwitches';
import { folderName } from './Saving';

interface WatchProps {
  conv: Converter;
  presets: UserPreset[];
  onCount: (active: number) => void;
}

/** What a rule says, without what the server keeps about it. */
type Draft = Pick<WatchRule, 'name' | 'watchDir' | 'outputDir' | 'includeSubdirs' | 'filterMode' | 'categories' | 'extensions' | 'presetId' | 'targetFormat' | 'namingTemplate'>;

const NEW_RULE: Draft = { name: '', watchDir: '', includeSubdirs: false, filterMode: 'category', categories: ['image'], targetFormat: 'webp' };

/** One format to stand for each family. */
const TYPICAL: Record<FormatCategory, string> = { image: 'png', video: 'mp4', audio: 'mp3', document: 'docx', data: 'json', archive: 'zip', code: 'css' };

/** What people use it for, to start from. */
const IDEAS: Array<{ zh: string; en: string; from: string; draft: Partial<Draft> }> = [
  { zh: 'iPhone 照片变成 JPG', en: 'iPhone photos to JPG', from: 'heif', draft: { filterMode: 'extensions', categories: undefined, extensions: ['heic', 'heif'], targetFormat: 'jpg' } },
  { zh: '录音变成 MP3', en: 'Recordings to MP3', from: 'wav', draft: { filterMode: 'category', categories: ['audio'], targetFormat: 'mp3' } },
  { zh: 'Word 文档变成 PDF', en: 'Word documents to PDF', from: 'docx', draft: { filterMode: 'extensions', categories: undefined, extensions: ['docx'], targetFormat: 'pdf' } },
  { zh: '录屏变成 GIF', en: 'Screen recordings to GIF', from: 'mp4', draft: { filterMode: 'category', categories: ['video'], targetFormat: 'gif' } },
];

const autoName = (d: Draft) => tr(`${folderName(d.watchDir)} 转 ${labelOf(d.targetFormat)}`, `${folderName(d.watchDir)} to ${labelOf(d.targetFormat)}`);
/** Names nobody typed follow the rule, in either language. */
const isAutoName = (d: Draft) => !d.name || [`${folderName(d.watchDir)} 转 ${labelOf(d.targetFormat)}`, `${folderName(d.watchDir)} to ${labelOf(d.targetFormat)}`].includes(d.name);

const inputsOf = (d: Draft, caps: EngineCapabilities): FormatDefinition[] =>
  caps.formats.filter((f) => {
    if (!f.canInput) return false;
    if (d.filterMode === 'category') return (d.categories ?? []).includes(f.category);
    if (d.filterMode === 'extensions') return (d.extensions ?? []).some((e) => e === f.ext || e === f.id || f.aliases?.includes(e));
    return true;
  });

function whatItTakes(d: Draft): string {
  if (d.filterMode === 'all') return tr('任何能转的文件', 'any file it can read');
  if (d.filterMode === 'extensions') return (d.extensions ?? []).map((e) => `.${e}`).join(' ') || tr('哪些文件', 'which files');
  const names = (d.categories ?? []).map((c) => (getLang() === 'en' ? categoryName(c).toLowerCase() : categoryName(c)));
  return names.join(tr('、', ', ')) || tr('哪些文件', 'which files');
}

export function Watch({ conv, presets, onCount }: WatchProps) {
  const caps = conv.capabilities!;
  const [rules, setRules] = useState<WatchRule[] | null>(null);
  const [activity, setActivity] = useState<WatchActivityEvent[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState<WatchRule | null>(null);
  const { showToast } = conv;

  const load = useCallback(async () => {
    const res = await fetch('/api/watch/rules').catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { rules: WatchRule[]; activity: WatchActivityEvent[] };
    setRules(data.rules);
    setActivity(data.activity);
    onCount(data.rules.filter((r) => r.enabled).length);
  }, [onCount]);

  useEffect(() => {
    void load();
    const stream = new EventSource('/api/watch/events');
    stream.onmessage = (e) => {
      const event = JSON.parse(e.data) as WatchActivityEvent;
      setActivity((prev) => [event, ...prev.filter((x) => x.id !== event.id)].slice(0, 60));
      if (event.status === 'done') soundEngine.playComplete();
      // Counts and states of the rules change along with it
      if (event.status !== 'converting') void load();
    };
    return () => stream.close();
  }, [load]);

  const send = async (url: string, method: string, body?: object): Promise<{ rule?: WatchRule; events?: WatchActivityEvent[] } | null> => {
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await load();
      return data;
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : tr('没有改成', 'That did not work'), 'error');
      return null;
    }
  };
  const urlOf = (rule: WatchRule) => `/api/watch/rules/${encodeURIComponent(rule.id)}`;

  const create = async () => {
    setSaving(true);
    const done = await send('/api/watch/rules', 'POST', { ...draft, name: draft!.name || autoName(draft!), enabled: true });
    setSaving(false);
    if (!done) return;
    soundEngine.playComplete();
    setDraft(null);
  };
  const change = (rule: WatchRule, patch: Partial<Draft>) => {
    // Undefined would be left out of the request
    const body: Record<string, unknown> = { ...patch };
    for (const key of ['outputDir', 'presetId', 'namingTemplate'] as const) if (key in patch) body[key] = patch[key] ?? '';
    if (!('name' in patch) && isAutoName(rule)) body.name = autoName({ ...rule, ...patch });
    void send(urlOf(rule), 'PUT', body);
  };
  const scan = async (rule: WatchRule) => {
    const data = await send(`${urlOf(rule)}/scan`, 'POST');
    if (!data) return;
    const done = (data.events ?? []).filter((e) => e.status === 'done').length;
    showToast(done > 0 ? tr(`转换了 ${done} 个文件`, `Converted ${plural(done, 'file')}`) : tr('没有新的文件', 'Nothing new in the folder'), done > 0 ? 'success' : 'info');
  };

  const total = rules?.reduce((sum, r) => sum + r.processedCount, 0) ?? 0;

  return (
    <section className="mx-3 mb-3 flex h-[calc(100%-12px)] overflow-hidden rounded-[28px] bg-sheet">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-start gap-4 px-9 pb-2 pt-7">
          <div className="mr-auto">
            <h1 className="title">{tr('放进文件夹，就转好了', 'Drop it in a folder, and it is done')}</h1>
            {total > 0 && <p className="mt-1 text-soft">{tr(`到现在自动转换了 ${total} 个文件`, `${plural(total, 'file')} converted so far`)}</p>}
          </div>
          {!draft && Boolean(rules?.length) && (
            <button type="button" className="btn btn-main" onClick={() => setDraft(NEW_RULE)}>
              <Plus size={15} weight="bold" />
              {tr('加一条', 'Add a rule')}
            </button>
          )}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8 pt-3">
          <AnimatePresence initial={false}>
            {(draft || rules?.length === 0) && (
              <motion.div key="new" initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }} className="mb-3 rounded-[22px] bg-well px-5 py-6">
                <Sentence caps={caps} presets={presets} rule={draft ?? NEW_RULE} big onChange={(patch) => setDraft({ ...(draft ?? NEW_RULE), ...patch })} />
                <div className="mt-6 flex items-center gap-2">
                  <button type="button" className="btn btn-main h-11 rounded-full px-6" disabled={!draft?.watchDir || saving} onClick={() => void create()}>
                    {tr('开始监控', 'Start watching')}
                  </button>
                  {Boolean(rules?.length) && (
                    <button type="button" className="btn btn-quiet" onClick={() => setDraft(null)}>
                      {tr('取消', 'Cancel')}
                    </button>
                  )}
                  {!draft?.watchDir && <p className="ml-1 text-soft">{tr('点蓝色的字来改，先选一个文件夹', 'Click the blue words to change them. Start with a folder')}</p>}
                </div>
                {rules?.length === 0 && (
                  <div className="mt-7 flex flex-wrap gap-1.5 border-t border-line pt-5">
                    {IDEAS.map((idea) => (
                      <button
                        key={idea.zh}
                        type="button"
                        className="btn btn-quiet gap-2 px-2.5"
                        onClick={() => {
                          soundEngine.playSnap();
                          setDraft({ ...(draft ?? NEW_RULE), ...idea.draft });
                        }}
                      >
                        <span className="flex">
                          <FormIcon format={idea.from} category={categoryOf(idea.from)} size={22} />
                          <FormIcon format={idea.draft.targetFormat!} category={categoryOf(idea.draft.targetFormat!)} size={22} className="-ml-1.5" />
                        </span>
                        {tr(idea.zh, idea.en)}
                      </button>
                    ))}
                  </div>
                )}
              </motion.div>
            )}
            {rules?.map((rule) => (
              <motion.div key={rule.id} layout="position" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}>
                <Rule
                  rule={rule}
                  caps={caps}
                  presets={presets}
                  last={activity.find((e) => e.ruleId === rule.id)}
                  onChange={(patch) => change(rule, patch)}
                  onToggle={(enabled) => void send(urlOf(rule), 'PUT', { enabled })}
                  onScan={() => scan(rule)}
                  onRemove={() => setLeaving(rule)}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </div>
      <aside className="flex w-[312px] shrink-0 flex-col border-l border-line" aria-label={tr('最近', 'Recent')}>
        <h2 className="heading shrink-0 px-6 pb-2 pt-7">{tr('最近发生的', 'What happened')}</h2>
        <ul className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4">
          {activity.slice(0, 40).map((event) => (
            <Activity key={event.id} event={event} rule={rules?.find((r) => r.id === event.ruleId)} />
          ))}
          {activity.length === 0 && (
            <li className="px-2.5 text-soft">{tr('还没有动静。新文件写完整以后才会开始转，不会碰到下载了一半的文件。', 'Nothing yet. A new file is converted once it is written completely, so half a download is never touched.')}</li>
          )}
        </ul>
        {window.morphoDesktop && (
          <div className="shrink-0 border-t border-line px-6 py-5">
            <BackgroundSwitches />
          </div>
        )}
      </aside>
      <Confirm
        open={leaving !== null}
        title={tr('不再监控这个文件夹？', 'Stop watching this folder?')}
        text={tr('规则会删掉，已经转好的文件都留着。', 'The rule is deleted. Files that were converted stay.')}
        action={tr('删除规则', 'Delete the rule')}
        onConfirm={() => void send(urlOf(leaving!), 'DELETE')}
        onClose={() => setLeaving(null)}
      />
    </section>
  );
}

function Rule({
  rule,
  caps,
  presets,
  last,
  onChange,
  onToggle,
  onScan,
  onRemove,
}: {
  rule: WatchRule;
  caps: EngineCapabilities;
  presets: UserPreset[];
  last?: WatchActivityEvent;
  onChange: (patch: Partial<Draft>) => void;
  onToggle: (enabled: boolean) => void;
  onScan: () => Promise<void>;
  onRemove: () => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const busy = last?.status === 'converting' || last?.status === 'detected' || scanning;
  const from = useMemo(() => inputsOf(rule, caps)[0]?.id, [rule, caps]);
  const source = rule.filterMode === 'category' && rule.categories?.[0] ? TYPICAL[rule.categories[0]] : (from ?? 'png');
  const shown = busy ? rule.targetFormat : source;
  const problem =
    rule.state === 'folder-missing'
      ? tr('找不到这个文件夹，可能被移走了，或者磁盘没有连接。它回来以后会自动继续。', 'The folder is not there. It may have been moved, or its drive is not connected. Watching goes on when it is back.')
      : rule.state === 'preset-missing'
        ? tr('用到的预设已经删掉了，重新选一个要变成的格式。', 'Its preset was deleted. Choose again what files should turn into.')
        : null;

  return (
    <div className="group flex items-start gap-4 rounded-[22px] px-4 py-4 hover:bg-well">
      <span className={`mt-0.5 shrink-0 transition-opacity ${rule.enabled ? '' : 'opacity-30'}`}>
        <MorphIcon format={shown} category={categoryOf(shown)} size={44} />
      </span>
      <div className="min-w-0 flex-1">
        {!isAutoName(rule) && <p className="heading mb-0.5">{rule.name}</p>}
        <div className={rule.enabled ? '' : 'text-soft'}>
          <Sentence caps={caps} presets={presets} rule={rule} onChange={onChange} />
        </div>
        {problem ? (
          <p className="mt-1.5 flex items-start gap-1.5 text-warn">
            <Warning size={16} weight="fill" className="mt-0.5 shrink-0" />
            {problem}
          </p>
        ) : (
          <p className="mt-1 text-[13px] text-soft">
            {!rule.enabled
              ? tr('已停下', 'Paused')
              : rule.processedCount > 0
                ? tr(
                    `转换了 ${rule.processedCount} 个文件${rule.lastTriggeredAt ? `，上一个在${formatRelativeTime(rule.lastTriggeredAt)}` : ''}`,
                    `${plural(rule.processedCount, 'file')} converted${rule.lastTriggeredAt ? `, the last one ${formatRelativeTime(rule.lastTriggeredAt)}` : ''}`
                  )
                : tr('正在等第一个文件', 'Waiting for the first file')}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1 pt-1.5">
        <IconButton ref={more} label={tr('更多', 'More')} aria-expanded={open} onClick={() => setOpen(!open)}>
          <DotsThree size={20} weight="bold" />
        </IconButton>
        <Switch label={tr(`监控 ${folderName(rule.watchDir)}`, `Watch ${folderName(rule.watchDir)}`)} checked={rule.enabled} onChange={onToggle} />
      </div>
      <Popover anchor={more} open={open} align="end" width={280} label={tr('更多', 'More')} onClose={() => setOpen(false)}>
        <button
          type="button"
          className="menu-item"
          disabled={scanning}
          onClick={() => {
            setOpen(false);
            setScanning(true);
            void onScan().finally(() => setScanning(false));
          }}
        >
          <ArrowsClockwise size={17} />
          {tr('现在就看一遍文件夹', 'Look through the folder now')}
        </button>
        {window.morphoDesktop && (
          <button type="button" className="menu-item" onClick={() => void window.morphoDesktop!.openPath(rule.outputDir ?? `${rule.watchDir}/Morpho Output`).then(() => setOpen(false))}>
            <FolderOpen size={17} />
            {tr('打开放结果的文件夹', 'Open the folder with the results')}
          </button>
        )}
        <button
          type="button"
          className="menu-item text-bad"
          onClick={() => {
            setOpen(false);
            onRemove();
          }}
        >
          <Trash size={17} />
          {tr('删除这条规则', 'Delete this rule')}
        </button>
        <label className="mt-2 block space-y-1.5 border-t border-line px-2.5 pb-2 pt-3">
          <span className="font-medium">{tr('名字', 'Name')}</span>
          <Typed value={isAutoName(rule) ? '' : rule.name} placeholder={autoName(rule)} maxLength={64} onCommit={(name) => onChange({ name: name || autoName(rule) })} />
        </label>
      </Popover>
    </div>
  );
}

/** Text that counts once it is finished, not letter by letter. */
function Typed({ value, onCommit, className = '', ...rest }: { value: string; onCommit: (value: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text.trim() !== value && onCommit(text.trim());
  return <input {...rest} className={`field ${className}`} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && commit()} />;
}

/** A word of the sentence that can be changed. */
function Slot({ label, width, empty, value, title, children }: { label: string; width: number; empty?: boolean; value: ReactNode; title?: string; children: (close: () => void) => ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`${label}: ${typeof value === 'string' ? value : ''}`}
        aria-expanded={open}
        title={title}
        onClick={() => setOpen(!open)}
        className={`-mx-[0.02em] inline max-w-full rounded-md px-[0.08em] text-left font-bold text-blue-ink underline decoration-[1.5px] underline-offset-[0.26em] transition-colors hover:bg-tint ${open ? 'bg-tint' : ''} ${empty ? 'decoration-dashed' : 'decoration-[color-mix(in_srgb,var(--blue-ink)_40%,transparent)]'}`}
      >
        {value}
      </button>
      <Popover anchor={button} open={open} width={width} label={label} onClose={() => setOpen(false)}>
        {children(() => setOpen(false))}
      </Popover>
    </>
  );
}

function FolderField({ label, value, placeholder, onChange }: { label: string; value: string; placeholder: string; onChange: (path: string) => void }) {
  return (
    <div className="flex gap-1.5">
      <Typed aria-label={label} className="font-mono text-[13px]" value={value} placeholder={placeholder} onCommit={onChange} />
      {window.morphoDesktop && (
        <button type="button" className="btn btn-plain" onClick={() => void window.morphoDesktop!.openFolder().then((path) => path && onChange(path))}>
          <FolderOpen size={16} />
          {tr('选择', 'Choose')}
        </button>
      )}
    </div>
  );
}

function Sentence({ rule, caps, presets, big, onChange }: { rule: Draft; caps: EngineCapabilities; presets: UserPreset[]; big?: boolean; onChange: (patch: Partial<Draft>) => void }) {
  const preset = presets.find((p) => p.id === rule.presetId);
  const target = preset?.targetFormat ?? rule.targetFormat;

  const folder = (
    <Slot label={tr('文件夹', 'Folder')} width={400} empty={!rule.watchDir} title={rule.watchDir || undefined} value={rule.watchDir ? folderName(rule.watchDir) : tr('某个文件夹', 'a folder')}>
      {() => (
        <div className="space-y-4 p-2.5">
          <FolderField label={tr('要监控的文件夹', 'Folder to watch')} value={rule.watchDir} placeholder={tr('文件夹的完整路径', 'Full path of the folder')} onChange={(watchDir) => watchDir && onChange({ watchDir })} />
          <SwitchLine label={tr('里面的文件夹也算', 'Folders inside it too')} checked={rule.includeSubdirs} onChange={(includeSubdirs) => onChange({ includeSubdirs })} />
        </div>
      )}
    </Slot>
  );
  const what = (
    <Slot label={tr('哪些文件', 'Which files')} width={320} value={whatItTakes(rule)}>
      {() => (
        <div className="space-y-3 p-2.5">
          <Choice
            label={tr('哪些文件', 'Which files')}
            value={rule.filterMode}
            options={[
              { value: 'category', label: tr('按种类', 'By kind') },
              { value: 'extensions', label: tr('按后缀', 'By extension') },
              { value: 'all', label: tr('全部', 'All') },
            ]}
            onChange={(filterMode) => onChange({ filterMode, ...(filterMode === 'extensions' && !rule.extensions?.length ? { extensions: ['png', 'jpg'] } : {}), ...(filterMode === 'category' && !rule.categories?.length ? { categories: ['image'] } : {}) })}
          />
          {rule.filterMode === 'category' && (
            <div className="grid grid-cols-2">
              {CATEGORIES.map((c) => {
                const on = (rule.categories ?? []).includes(c);
                return (
                  <Tick
                    key={c}
                    label={categoryName(c)}
                    checked={on}
                    onChange={(add) => {
                      const next = add ? [...(rule.categories ?? []), c] : (rule.categories ?? []).filter((x) => x !== c);
                      if (next.length > 0) onChange({ categories: next });
                    }}
                  />
                );
              })}
            </div>
          )}
          {rule.filterMode === 'extensions' && (
            <Typed
              aria-label={tr('文件后缀', 'File extensions')}
              value={(rule.extensions ?? []).join(' ')}
              placeholder="png jpg heic"
              onCommit={(text) => {
                const extensions = text
                  .toLowerCase()
                  .split(/[,，、;\s]+/)
                  .map((e) => e.replace(/^\.+/, ''))
                  .filter(Boolean);
                if (extensions.length > 0) onChange({ extensions });
              }}
            />
          )}
        </div>
      )}
    </Slot>
  );
  const into = (
    <Slot label={tr('变成', 'Turn into')} width={344} value={preset ? tr(`${labelOf(target)}（${preset.name}）`, `${labelOf(target)} (${preset.name})`) : labelOf(target)}>
      {(close) => (
        <Targets
          rule={rule}
          caps={caps}
          presets={presets}
          onFormat={(targetFormat) => {
            onChange({ targetFormat, presetId: undefined });
            close();
          }}
          onPreset={(p) => {
            onChange({ presetId: p.id, targetFormat: p.targetFormat });
            close();
          }}
        />
      )}
    </Slot>
  );
  const out = (
    <Slot label={tr('放结果的文件夹', 'Folder for the results')} width={400} title={rule.outputDir ?? (rule.watchDir ? `${rule.watchDir}/Morpho Output` : undefined)} value={rule.outputDir ? folderName(rule.outputDir) : 'Morpho Output'}>
      {() => (
        <div className="space-y-4 p-2.5">
          <div className="space-y-2">
            <button type="button" role="radio" aria-checked={!rule.outputDir} className="menu-item -mx-1 w-[calc(100%+8px)]" onClick={() => onChange({ outputDir: undefined })}>
              <Check size={16} weight="bold" className={rule.outputDir ? 'invisible' : 'text-blue-ink'} />
              <span>
                <span className="block font-medium">Morpho Output</span>
                <span className="block text-[13px] text-soft">{tr('在被监控的文件夹里新建一个', 'A new folder inside the watched one')}</span>
              </span>
            </button>
            <FolderField label={tr('别的文件夹', 'Another folder')} value={rule.outputDir ?? ''} placeholder={tr('或者别的文件夹', 'Or another folder')} onChange={(path) => onChange({ outputDir: path || undefined })} />
          </div>
          <label className="block space-y-1.5">
            <span className="font-medium">{tr('结果怎么命名', 'How results are named')}</span>
            <Typed className="font-mono text-[13px]" value={rule.namingTemplate ?? ''} placeholder={tr('{name}，可以加 {date} {seq}', '{name}, with {date} or {seq} if you like')} onCommit={(t) => onChange({ namingTemplate: t || undefined })} />
          </label>
        </div>
      )}
    </Slot>
  );

  return (
    <p className={`${big ? 'text-[25px] font-semibold leading-[1.7]' : 'text-[17px] font-medium leading-[1.75]'} max-w-[34em]`}>
      {getLang() === 'zh' ? (
        <>
          当 {folder} 里出现 {what}，变成 {into}，放进 {out}。
        </>
      ) : (
        <>
          When {what} arrive in {folder}, turn them into {into} and put them in {out}.
        </>
      )}
    </p>
  );
}

function Targets({ rule, caps, presets, onFormat, onPreset }: { rule: Draft; caps: EngineCapabilities; presets: UserPreset[]; onFormat: (id: string) => void; onPreset: (preset: UserPreset) => void }) {
  const reachable = new Set(inputsOf(rule, caps).flatMap((f) => caps.conversionMap[f.id] ?? []));
  const fitting = presets.filter((p) => reachable.has(p.targetFormat));
  return (
    <div className="p-1">
      {fitting.length > 0 && <p className="px-1.5 pb-1 pt-1 text-[13px] text-soft">{tr('用预设，以后改预设这里也会跟着变', 'With a preset. Changing the preset later changes this too')}</p>}
      {fitting.map((p) => (
        <button key={p.id} type="button" className="menu-item" onClick={() => onPreset(p)}>
          <FormIcon format={p.targetFormat} category={categoryOf(p.targetFormat)} size={26} />
          <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
          {rule.presetId === p.id && <Check size={16} weight="bold" className="text-blue-ink" />}
        </button>
      ))}
      {CATEGORIES.map((category) => {
        const formats = caps.formats.filter((f) => f.category === category && reachable.has(f.id));
        if (formats.length === 0) return null;
        return (
          <div key={category}>
            <p className="px-1.5 pb-1 pt-2 text-[13px] text-soft">{categoryName(category)}</p>
            <div className="grid grid-cols-5">
              {formats.map((f) => {
                const on = !rule.presetId && f.id === rule.targetFormat;
                return (
                  <button key={f.id} type="button" aria-pressed={on} title={tr(f.descriptionZh, f.descriptionEn)} onClick={() => onFormat(f.id)} className={`flex flex-col items-center gap-0.5 rounded-xl py-1.5 ${on ? 'bg-ink text-sheet' : 'hover:bg-well'}`}>
                    <FormIcon format={f.id} category={f.category} size={30} />
                    <span className="name max-w-full truncate text-[12px]" style={{ fontStretch: f.label.length > 6 ? '70%' : undefined }}>{f.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Activity({ event, rule }: { event: WatchActivityEvent; rule?: WatchRule }) {
  const reveal = window.morphoDesktop && event.savedPath ? () => void window.morphoDesktop!.revealInFolder(event.savedPath!) : undefined;
  const format = event.status === 'done' && event.outputName ? (event.outputName.split('.').pop()?.toLowerCase() ?? '') : (rule?.targetFormat ?? 'png');
  const id = rule && event.outputName?.toLowerCase().endsWith(labelOf(rule.targetFormat).toLowerCase()) ? rule.targetFormat : format;
  const text = {
    detected: tr('写入中，等它写完', 'Being written, waiting for it to finish'),
    converting: tr('正在转换', 'Converting'),
    done: event.outputName ?? '',
    skipped: event.error ? said(event.error) : tr('跳过了', 'Skipped'),
    error: event.error ? said(event.error) : tr('没有成功', 'Did not work'),
  }[event.status];
  const line = (
    <>
      <FormIcon format={id} category={categoryOf(id)} size={26} muted={event.status !== 'done'} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" title={event.sourcePath}>
          {event.fileName}
        </span>
        <span className={`block text-[13px] leading-snug ${event.status === 'error' ? 'text-bad' : 'text-soft'}`}>{text}</span>
        <span className="block text-[13px] text-soft">{formatRelativeTime(event.timestamp)}</span>
      </span>
    </>
  );
  return (
    <li>
      {reveal ? (
        <button type="button" className="menu-item items-start" title={tr('打开所在文件夹', 'Show in folder')} onClick={reveal}>
          {line}
        </button>
      ) : (
        <div className="flex items-start gap-2.5 px-2.5 py-2">{line}</div>
      )}
    </li>
  );
}
