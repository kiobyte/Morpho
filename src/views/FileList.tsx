import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence, Reorder, motion, useIsPresent, usePresenceData } from 'motion/react';
import { FilePdf, LockSimple, Plus, StackPlus, Trash, Warning, X } from '@phosphor-icons/react';
import { MERGE_TARGETS } from '../../shared/mediaLimits';
import { pictureTooLarge } from '../../shared/preview';
import type { PdfImagePageSize, UploadedFileItem } from '../../shared/types';
import { isLocked, type Converter, type HistoryRecord } from '../hooks/useConverter';
import { FormIcon } from '../form/FormIcon';
import { categoryOf, labelOf } from '../form/formats';
import { plural, said, tr } from '../i18n/lang';
import { CheckMark, Choice, IconButton, Setting } from '../ui/controls';
import { Popover } from '../ui/layers';
import { Digits, EASE, SETTLE } from '../ui/motion';
import { describeChange, formatBytes } from '../utils/formatUtils';
import { ROW, firstRow, moveInOrder, moveTo, rowsNear, withFirst } from './rows';

interface FileListProps {
  conv: Converter;
  selected: UploadedFileItem;
  /** Of the window. The list is never higher. */
  height: number;
  /** Files are being dragged over the window. */
  reaching: boolean;
  onAdd: () => void;
  onMade: (record: HistoryRecord) => void;
}

export const isBusy = (item: UploadedFileItem) => item.status === 'converting' || item.status === 'queued';

/** Where to get what a file looks like, if it looks like anything. The address differs from its preview only in one word. */
export const pictureOf = (format: string, category: string, previewUrl: string | undefined): string | null =>
  previewUrl && (category === 'image' || category === 'video' || format === 'pdf') ? previewUrl.replace('/api/preview/', '/api/picture/') : null;

/** Skip the same oversized originals in the list and on the wing as in the preview. */
export function sourcePicture({ sourceFormat, category, previewUrl, size, metadata }: Pick<
  UploadedFileItem, 'sourceFormat' | 'category' | 'previewUrl' | 'size' | 'metadata'
>) {
  if (category !== 'video' && pictureTooLarge(size, metadata)) return null;
  return pictureOf(sourceFormat, category, previewUrl);
}

/** What the rows show. It changes with every step of a conversion, the rows themselves do not. */
const Items = createContext<UploadedFileItem[]>([]);

export function FileList({ conv, selected, height, reaching, onAdd, onMade }: FileListProps) {
  const { items, reorderItems } = conv;
  const failed = items.filter((i) => i.status === 'error').length;
  // Until they are done, and nothing changes places while files are being converted. The order of the list itself stays, and
  // is that of the file they are combined into
  const front = useRef<ReadonlySet<string>>(new Set());
  if (!items.some(isBusy)) front.current = new Set(items.filter((i) => i.status === 'error' || (front.current.has(i.id) && i.status !== 'done')).map((i) => i.id));
  const shown = useMemo(() => withFirst(items, front.current), [items]);
  // Stays the same array until files come, go or change places
  const order = useRef<string[]>([]);
  if (shown.length !== order.current.length || shown.some((item, i) => item.id !== order.current[i])) order.current = shown.map((i) => i.id);
  const latest = useRef(items);
  latest.current = items;
  const reorder = useCallback(
    (moved: string, next: string[]) => reorderItems(moveInOrder(latest.current.map((i) => i.id), next, moved, front.current)),
    [reorderItems]
  );

  return (
    <div className="panel rise from-left relative z-10 flex max-h-full w-[264px] shrink-0 flex-col self-start">
      <div className="flex h-[60px] shrink-0 items-center gap-0.5 pl-5 pr-2.5">
        <h2 className="heading min-w-0 flex-1 leading-tight">
          {tr(`${items.length} 个文件`, plural(items.length, 'file'))}
          {failed > 0 && <span className="block text-[13px] font-medium text-bad">{tr(`${failed} 个没成功`, `${failed} failed`)}</span>}
        </h2>
        <IconButton label={tr('清空列表', 'Clear the list')} onClick={conv.clearQueue}>
          <Trash size={17} />
        </IconButton>
        <button type="button" className="btn btn-quiet min-h-[34px] rounded-[11px] px-2.5" onClick={onAdd}>
          <Plus size={15} weight="bold" />
          {tr('添加', 'Add')}
        </button>
      </div>
      <Items.Provider value={shown}>
        <Rows ids={order.current} selected={selected.id} height={height} onSelect={conv.setSelectedId} onRemove={conv.removeItem} onReorder={reorder} />
      </Items.Provider>
      <AnimatePresence>
        {reaching && (
          <motion.p
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12 } }}
            transition={SETTLE}
            className="absolute inset-x-2 bottom-2 z-10 grid h-24 max-h-[calc(100%-68px)] place-items-center rounded-[14px] bg-hue font-semibold text-on-hue"
          >
            {tr('松手就加进来', 'Let go to add them')}
          </motion.p>
        )}
      </AnimatePresence>
      <CombineButton conv={conv} onMade={onMade} />
    </div>
  );
}

interface RowsProps {
  ids: string[];
  selected: string;
  height: number;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onReorder: (moved: string, ids: string[]) => void;
}

const fileAt = (e: SyntheticEvent) => (e.target as Element).closest<HTMLElement>('[data-file]')?.dataset.file;

/** Only the rows near the visible part are in the page, empty space stands for the others. Short lists are there as a whole. */
const Rows = memo(function Rows({ ids, selected, height, onSelect, onRemove, onReorder }: RowsProps) {
  const list = useRef<HTMLUListElement>(null);
  const [first, setFirst] = useState(0);
  // The rows that were last pressed and focused are not taken away from under the pointer and the keyboard.
  // Pressing draws the rows again, which tells Reorder where they are.
  const [pressed, setPressed] = useState<string>();
  const focused = useRef<string>(undefined);

  // Files that were here before do not come in again when they are scrolled into view
  const known = useRef(new Set(ids));
  useEffect(() => {
    known.current = new Set(ids);
  }, [ids]);

  const at = ids.indexOf(selected);
  // What failed stands there and is chosen
  useEffect(() => {
    if (at === 0) list.current?.scrollTo({ top: 0 });
  }, [at]);

  const focusRow = (id: string) => requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-file="${id}"]`)?.focus());
  const inUse = [selected, pressed, focused.current].map((id) => (id === undefined ? -1 : ids.indexOf(id)));
  const shown = rowsNear(ids.length, first, height, inUse);

  return (
    <Reorder.Group
      ref={list}
      as="ul"
      axis="y"
      values={ids}
      onReorder={(next) => pressed !== undefined && onReorder(pressed, moveTo(ids, pressed, next.indexOf(pressed)))}
      role="listbox"
      aria-label={tr('文件', 'Files')}
      className="edge-fade relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-2 [scrollbar-width:none]"
      onPointerDownCapture={(e) => setPressed(fileAt(e))}
      onFocusCapture={(e) => (focused.current = fileAt(e))}
      onScroll={(e) => {
        const now = firstRow(e.currentTarget.scrollTop);
        if (now !== first) flushSync(() => setFirst(now)); // before the empty part is painted
      }}
      onKeyDown={(e) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step) {
          e.preventDefault();
          const next = at + step;
          if (next < 0 || next >= ids.length) return;
          if (e.altKey) {
            onReorder(selected, moveTo(ids, selected, next));
          } else {
            onSelect(ids[next]);
            focusRow(ids[next]);
          }
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          const next = ids[at + 1] ?? ids[at - 1];
          onRemove(selected);
          if (next) {
            onSelect(next);
            focusRow(next);
          }
        }
      }}
    >
      <AnimatePresence initial={false} mode="popLayout" custom={ids}>
        {shown.map((place, i) => (
          <FileRow
            key={ids[place]}
            id={ids[place]}
            place={place}
            of={ids.length}
            gap={place - 1 - (shown[i - 1] ?? -1)}
            fresh={!known.current.has(ids[place])}
            selected={place === at}
            onSelect={onSelect}
            onRemove={onRemove}
          />
        ))}
      </AnimatePresence>
      {/* As high as all rows together. It does not change while scrolling, so the list stays where it is */}
      {shown.length < ids.length && <li role="presentation" className="pointer-events-none absolute left-0 top-0 w-px" style={{ height: ids.length * ROW + 8 }} />}
    </Reorder.Group>
  );
});

interface FileRowProps extends Pick<RowsProps, 'onSelect' | 'onRemove'> {
  id: string;
  place: number;
  of: number;
  /** How many rows before this one are not in the page. */
  gap: number;
  /** Was just added. */
  fresh: boolean;
  selected: boolean;
}

function FileRow({ id, place, of, gap, fresh, selected, onSelect, onRemove }: FileRowProps) {
  const present = useIsPresent();
  const ids = usePresenceData() as string[];
  // Coming back to the window gives the focus back to the row that had it, which picks nothing
  const leftWindow = useRef(false);
  // Only files that are removed fade out, not those that are scrolled away
  if (!present && (gap > 0 || ids.includes(id))) return null;
  const movable = of > 1;

  return (
    <Reorder.Item
      as="li"
      value={id}
      drag={movable ? 'y' : false}
      role="option"
      aria-selected={selected}
      aria-setsize={of}
      aria-posinset={place + 1}
      tabIndex={selected ? 0 : -1}
      data-file={id}
      onPointerDown={() => onSelect(id)}
      onBlur={() => (leftWindow.current = !document.hasFocus())}
      onFocus={(e) => {
        if (e.target === e.currentTarget && !leftWindow.current) onSelect(id);
        leftWindow.current = false;
      }}
      title={movable ? tr('拖动可以调整顺序', 'Drag to change the order') : undefined}
      initial={fresh && { opacity: 0, x: -28 }}
      animate={{ opacity: 1, x: 0, transition: { duration: 0.42, ease: EASE, delay: Math.min(place, 12) * 0.035 } }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.14 } }}
      whileDrag={{ scale: 1.03, zIndex: 2 }}
      transition={SETTLE}
      // Without a transition, which reduced motion gives to everything: it would leave the row in its old place for a moment
      style={gap > 0 ? { marginTop: gap * ROW } : undefined}
      className="group relative flex h-[60px] items-center gap-3 rounded-[14px] py-2 pl-2 pr-3 -outline-offset-2 transition-none"
    >
      {selected && <motion.span layoutId="chosen file" transition={SETTLE} className="absolute inset-0 rounded-[14px] bg-well" />}
      <span className="absolute inset-0 rounded-[14px] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-aria-[selected=false]:bg-[color-mix(in_srgb,var(--well)_60%,transparent)]" />
      <RowOf id={id} place={place} onRemove={onRemove} />
    </Reorder.Item>
  );
}

/** Picks the file out of the list, so that a change to one draws one row. */
function RowOf({ id, place, onRemove }: { id: string; place: number; onRemove: (id: string) => void }) {
  const items = useContext(Items);
  const last = useRef<UploadedFileItem>(null);
  const item = items[place]?.id === id ? items[place] : (items.find((i) => i.id === id) ?? last.current);
  last.current = item; // still shown while it fades out
  return item && <RowContent item={item} onRemove={onRemove} />;
}

const RowContent = memo(function RowContent({ item, onRemove }: { item: UploadedFileItem; onRemove: (id: string) => void }) {
  const target = { format: item.targetFormat, category: categoryOf(item.targetFormat) };
  const done = item.status === 'done' && !item.paramsDirty;
  const share = done ? 100 : item.status === 'converting' ? item.progress : 0;
  const change = done && item.result ? describeChange(item.result.sourceSize, item.result.outputSize) : null;
  const picture = sourcePicture(item);
  const reason = item.status === 'error' ? (item.error ? said(item.error) : tr('没成功', 'Failed')) : '';

  return (
    <>
      {reason && <span className="absolute inset-0 rounded-[14px] bg-[color-mix(in_srgb,var(--bad)_24%,transparent)]" />}
      <span className="relative size-11 shrink-0">
        <FormIcon format={item.sourceFormat} category={item.category} size={44} picture={picture} className={share > 0 && share < 100 ? 'opacity-45' : ''} />
        <span
          className="absolute inset-0 transition-[clip-path] duration-300 ease-linear"
          style={{ clipPath: `inset(${100 - share}% -4px -4px -4px)` }}
        >
          <FormIcon {...target} size={44} picture={done && item.result ? pictureOf(target.format, target.category, item.result.previewUrl) : null} />
        </span>
      </span>
      <span className="relative min-w-0 flex-1">
        <span className="block truncate font-medium" title={item.nativePath ?? item.originalName}>
          {item.originalName}
        </span>
        {reason ? (
          <span className="flex items-center gap-1 text-[13px] text-bad" title={reason}>
            <Warning size={13} weight="fill" className="shrink-0" />
            <span className="truncate">{reason}</span>
          </span>
        ) : (
          <span className="flex items-baseline justify-between gap-2 text-[13px]">
            <span className="truncate text-soft">
              {done && item.result ? `${labelOf(item.result.outputFormat)} ${formatBytes(item.result.outputSize)}` : `${labelOf(item.sourceFormat)} ${formatBytes(item.size)}`}
            </span>
            <span className="shrink-0">
              {item.status === 'converting' ? (
                <span className="font-semibold">
                  <Digits value={`${Math.round(item.progress)}%`} />
                </span>
              ) : item.status === 'queued' ? (
                <span className="text-soft">{tr('排队中', 'Waiting')}</span>
              ) : isLocked(item) ? (
                <span className="flex items-center gap-1 text-warn">
                  <LockSimple size={13} weight="fill" />
                  {tr('要密码', 'Password')}
                </span>
              ) : done && item.result?.warnings?.length ? (
                <span className="flex items-center gap-1 text-warn" title={item.result.warnings.map(said).join('\n')}>
                  <Warning size={13} weight="fill" />
                  {tr('需复核', 'Review')}
                </span>
              ) : change?.text ? (
                <span className={change.smaller ? 'font-medium text-good' : 'text-soft'}>{change.text}</span>
              ) : (
                <span className="name">{labelOf(item.targetFormat)}</span>
              )}
            </span>
          </span>
        )}
      </span>
      <button
        type="button"
        tabIndex={-1}
        aria-label={tr(`移除 ${item.originalName}`, `Remove ${item.originalName}`)}
        title={tr('移除', 'Remove')}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => onRemove(item.id)}
        className="absolute right-2 top-1.5 grid size-6 place-items-center rounded-lg bg-sheet text-soft opacity-0 shadow-[var(--lid-shadow)] transition-[opacity,color,scale] duration-150 hover:text-ink active:scale-90 group-hover:opacity-100"
      >
        <X size={12} weight="bold" />
      </button>
    </>
  );
});

type Kind = 'image' | 'pdf' | 'video' | 'audio';

/** What of the list can become one file, and what the button for it says. */
function combinable(items: UploadedFileItem[]): Array<{ kind: Kind; files: UploadedFileItem[]; name: string; title: string }> {
  const files = (kind: Kind) => items.filter((i) => (kind === 'pdf' ? i.sourceFormat === 'pdf' && !i.locked : i.category === kind));
  const [image, pdf, video, audio] = (['image', 'pdf', 'video', 'audio'] as const).map(files);
  const [n, p, v, a] = [image.length, pdf.length, video.length, audio.length];
  return [
    { kind: 'image' as const, files: image, name: tr(`${n} 张图片`, plural(n, 'picture')), title: tr(`${n} 张图合成一个 PDF`, `${n} pictures into one PDF`) },
    { kind: 'pdf' as const, files: pdf, name: tr(`${p} 份 PDF`, plural(p, 'PDF')), title: tr(`${p} 份 PDF 合成一份`, `${p} PDFs into one`) },
    { kind: 'video' as const, files: video, name: tr(`${v} 个视频`, plural(v, 'video')), title: tr(`${v} 个视频接成一个`, `${v} videos into one`) },
    { kind: 'audio' as const, files: audio, name: tr(`${a} 个音频`, plural(a, 'sound file')), title: tr(`${a} 个音频接成一个`, `${a} sound files into one`) },
  ].filter((k) => k.files.length >= 2);
}

/** Several pictures or PDFs can become one PDF, and videos or sound files can follow each other in one. */
function CombineButton({ conv, onMade }: { conv: Converter; onMade: (record: HistoryRecord) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [wanted, setWanted] = useState<Kind>('image');
  const [paper, setPaper] = useState<PdfImagePageSize>('A4');
  const [encoding, setEncoding] = useState<'high' | 'compact' | 'lossless'>('high');
  const [sound, setSound] = useState('mp3');
  const start = useRef<HTMLButtonElement>(null);
  const busy = conv.pdfToolboxBusy !== null;
  // The button that stops it takes the focus with it when it goes
  useEffect(() => {
    if (!busy && document.activeElement === document.body) start.current?.focus();
  }, [busy]);

  const kinds = combinable(conv.items);
  if (kinds.length === 0) return null;

  const shown = kinds.find((k) => k.kind === wanted) ?? kinds[0];
  const { kind, files } = shown;
  const chosen = files.filter((f) => !left.has(f.id));
  const share = conv.pdfToolboxBusy === 'media' ? ` ${conv.mergeProgress}%` : '';
  const isPlayed = kind === 'video' || kind === 'audio';
  const title = kinds.length > 1 ? tr('合成一个文件', 'Combine into one file') : shown.title;

  const combine = async () => {
    const ids = chosen.map((f) => f.id);
    const [quality, imageEncoding] = { high: [88, 'jpeg'], compact: [72, 'jpeg'], lossless: [100, 'png'] }[encoding] as [number, 'jpeg' | 'png'];
    const record = await (kind === 'pdf'
      ? conv.mergePdfItems(ids)
      : kind === 'image'
        ? conv.combineImagesToPdf(ids, { pageSize: paper, quality, imageEncoding })
        : conv.mergeMediaItems(ids, kind === 'video' ? { target: 'mp4', quality: encoding === 'compact' ? 'compact' : 'high' } : { target: sound }));
    if (!record) return;
    setOpen(false);
    onMade(record);
  };

  return (
    <div className="shrink-0 border-t border-line p-2.5">
      <button ref={button} type="button" aria-expanded={open} className="btn btn-quiet w-full" onClick={() => setOpen(!open)}>
        {isPlayed || kinds.length > 1 ? <StackPlus size={17} /> : <FilePdf size={17} />}
        {share ? tr(`正在合成${share}`, `Combining${share}`) : title}
      </button>
      <Popover anchor={button} open={open} side="above" width={320} label={title} onClose={() => setOpen(false)}>
        <div className="space-y-4 p-2">
          {kinds.length > 1 && (
            <Choice label={tr('合并哪些', 'What to combine')} value={kind} disabled={busy} options={kinds.map((k) => ({ value: k.kind, label: k.name }))} onChange={setWanted} />
          )}
          <Parts
            files={files}
            left={left}
            onToggle={(id) =>
              setLeft((prev) => {
                const next = new Set(prev);
                if (!next.delete(id)) next.add(id);
                return next;
              })
            }
          />
          {kind === 'image' && (
            <Setting label={tr('页面', 'Page')}>
              <Choice
                label={tr('页面', 'Page')}
                value={paper}
                options={[
                  { value: 'A4', label: 'A4' },
                  { value: 'Letter', label: 'Letter' },
                  { value: 'original', label: tr('和图片一样大', 'Same as picture') },
                ]}
                onChange={(v) => setPaper(v as PdfImagePageSize)}
              />
            </Setting>
          )}
          {(kind === 'image' || kind === 'video') && (
            <Setting
              label={tr('画质', 'Quality')}
              hint={
                kind === 'video'
                  ? tr('规格一样的视频直接接上，不损失画质。不一样的按第一个的画面大小来。', 'Videos of the same kind are joined as they are, without loss. Others get the picture size of the first.')
                  : undefined
              }
            >
              <Choice
                label={tr('画质', 'Quality')}
                value={kind === 'video' && encoding === 'lossless' ? 'high' : encoding}
                options={[
                  { value: 'high', label: tr('清晰', 'Sharp') },
                  { value: 'compact', label: tr('小体积', 'Compact') },
                  ...(kind === 'image' ? [{ value: 'lossless', label: tr('无损', 'Lossless') }] : []),
                ]}
                onChange={(v) => setEncoding(v as typeof encoding)}
              />
            </Setting>
          )}
          {kind === 'audio' && (
            <Setting label={tr('存成', 'Save as')}>
              <Choice label={tr('存成', 'Save as')} value={sound} options={MERGE_TARGETS.audio.map((value) => ({ value, label: labelOf(value) }))} onChange={setSound} />
            </Setting>
          )}
          <div className="flex gap-2">
            <button ref={start} type="button" className="btn btn-main min-w-0 flex-1" disabled={busy || chosen.length < 2} onClick={() => void combine()}>
              {busy ? tr(`正在合成${share}`, `Combining${share}`) : tr(`按列表顺序合成 ${chosen.length} 个`, `Combine ${chosen.length} in this order`)}
            </button>
            {share && (
              <button type="button" className="btn btn-raised" onClick={conv.stopMerging}>
                {tr('停止', 'Stop')}
              </button>
            )}
          </div>
        </div>
      </Popover>
    </div>
  );
}

/** By itself, so that a long list is made only while it is open. */
function Parts({ files, left, onToggle }: { files: UploadedFileItem[]; left: Set<string>; onToggle: (id: string) => void }) {
  return (
    <div className="-mx-2 max-h-52 overflow-y-auto">
      {files.map((f) => (
        <button key={f.id} type="button" role="checkbox" aria-checked={!left.has(f.id)} className="menu-item min-h-9 py-1.5" onClick={() => onToggle(f.id)}>
          <span className="tick">
            <CheckMark />
          </span>
          <span className="min-w-0 truncate">{f.originalName}</span>
        </button>
      ))}
    </div>
  );
}
