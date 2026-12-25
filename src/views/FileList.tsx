import { useRef, useState } from 'react';
import { Reorder } from 'motion/react';
import { FilePdf, Plus, Trash, X } from '@phosphor-icons/react';
import type { PdfImagePageSize, UploadedFileItem } from '../../shared/types';
import type { Converter, HistoryRecord } from '../hooks/useConverter';
import { FormIcon } from '../form/FormIcon';
import { categoryOf, labelOf } from '../form/formats';
import { plural, tr } from '../i18n/lang';
import { Choice, IconButton, Setting } from '../ui/controls';
import { Popover } from '../ui/layers';
import { describeChange, formatBytes } from '../utils/formatUtils';

interface FileListProps {
  conv: Converter;
  selected: UploadedFileItem;
  onAdd: () => void;
  onMade: (record: HistoryRecord) => void;
}

export const isPending = (item: UploadedFileItem) => item.status === 'idle' || item.status === 'error' || Boolean(item.paramsDirty);
export const isBusy = (item: UploadedFileItem) => item.status === 'converting' || item.status === 'queued';

/** Where to get what a file looks like, if it looks like anything. The address differs from its preview only in one word. */
export const pictureOf = (format: string, category: string, previewUrl: string | undefined): string | null =>
  previewUrl && (category === 'image' || category === 'video' || format === 'pdf') ? previewUrl.replace('/api/preview/', '/api/picture/') : null;

export function FileList({ conv, selected, onAdd, onMade }: FileListProps) {
  const { items } = conv;
  const list = useRef<HTMLUListElement>(null);
  const ids = items.map((i) => i.id);

  const focusRow = (id: string) => requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-file="${id}"]`)?.focus());

  return (
    <div className="flex w-[272px] shrink-0 flex-col pb-9">
      <div className="flex h-14 shrink-0 items-center gap-1 pl-5 pr-3">
        <h2 className="heading flex-1">{tr(`${items.length} 个文件`, plural(items.length, 'file'))}</h2>
        <IconButton label={tr('清空列表', 'Clear the list')} onClick={conv.clearQueue}>
          <Trash size={17} />
        </IconButton>
        <button type="button" className="btn btn-quiet min-h-[34px] px-2.5" onClick={onAdd}>
          <Plus size={15} weight="bold" />
          {tr('添加', 'Add')}
        </button>
      </div>
      <Reorder.Group
        ref={list}
        as="ul"
        axis="y"
        values={ids}
        onReorder={conv.reorderItems}
        role="listbox"
        aria-label={tr('文件', 'Files')}
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto py-1 pl-3 [scrollbar-width:none]"
        onKeyDown={(e) => {
          const at = ids.indexOf(selected.id);
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (step) {
            e.preventDefault();
            const next = at + step;
            if (next < 0 || next >= ids.length) return;
            if (e.altKey) {
              const order = [...ids];
              [order[at], order[next]] = [order[next], order[at]];
              conv.reorderItems(order);
            } else {
              conv.setSelectedId(ids[next]);
              focusRow(ids[next]);
            }
          } else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            const next = ids[at + 1] ?? ids[at - 1];
            conv.removeItem(selected.id);
            if (next) {
              conv.setSelectedId(next);
              focusRow(next);
            }
          }
        }}
      >
        {items.map((item) => (
          <FileRow key={item.id} item={item} selected={item.id === selected.id} movable={items.length > 1} conv={conv} />
        ))}
      </Reorder.Group>
      <CombineButton conv={conv} onMade={onMade} />
      {items.length > 1 && <p className="px-5 pt-2 text-[13px] text-soft">{tr('拖动可以调整顺序', 'Drag to change the order')}</p>}
    </div>
  );
}

function FileRow({ item, selected, movable, conv }: { item: UploadedFileItem; selected: boolean; movable: boolean; conv: Converter }) {
  const target = { format: item.targetFormat, category: categoryOf(item.targetFormat) };
  const done = item.status === 'done' && !item.paramsDirty;
  const share = done ? 100 : item.status === 'converting' ? item.progress : 0;
  const change = done && item.result ? describeChange(item.result.sourceSize, item.result.outputSize) : null;
  const picture = pictureOf(item.sourceFormat, item.category, item.previewUrl);

  return (
    <Reorder.Item
      as="li"
      value={item.id}
      drag={movable ? 'y' : false}
      role="option"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      data-file={item.id}
      onPointerDown={() => conv.setSelectedId(item.id)}
      onFocus={(e) => e.target === e.currentTarget && conv.setSelectedId(item.id)}
      whileDrag={{ scale: 1.02 }}
      transition={{ type: 'spring', duration: 0.35, bounce: 0.15 }}
      className={`group relative flex items-center gap-3 rounded-l-2xl py-2 pl-2 pr-3 -outline-offset-2 ${selected ? 'bg-sheet' : 'hover:bg-[color-mix(in_srgb,var(--sheet)_45%,transparent)]'}`}
    >
      <span className="relative size-11 shrink-0">
        <FormIcon format={item.sourceFormat} category={item.category} size={44} picture={picture} className={share > 0 && share < 100 ? 'opacity-45' : ''} />
        <span
          className="absolute inset-0 transition-[clip-path] duration-300 ease-linear"
          style={{ clipPath: `inset(${100 - share}% -4px -4px -4px)` }}
        >
          <FormIcon {...target} size={44} picture={done && item.result ? pictureOf(target.format, target.category, item.result.previewUrl) : null} />
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" title={item.nativePath ?? item.originalName}>
          {item.originalName}
        </span>
        <span className="flex items-baseline justify-between gap-2 text-[13px]">
          <span className="truncate text-soft">
            {done && item.result ? `${labelOf(item.result.outputFormat)} ${formatBytes(item.result.outputSize)}` : `${labelOf(item.sourceFormat)} ${formatBytes(item.size)}`}
          </span>
          <span className="shrink-0">
            {item.status === 'converting' ? (
              `${Math.round(item.progress)}%`
            ) : item.status === 'queued' ? (
              <span className="text-soft">{tr('排队中', 'Waiting')}</span>
            ) : item.status === 'error' ? (
              <span className="text-bad">{tr('没成功', 'Failed')}</span>
            ) : change?.text ? (
              <span className={change.smaller ? 'font-medium text-good' : 'text-soft'}>{change.text}</span>
            ) : (
              <span className="name">{labelOf(item.targetFormat)}</span>
            )}
          </span>
        </span>
      </span>
      <button
        type="button"
        tabIndex={-1}
        aria-label={tr(`移除 ${item.originalName}`, `Remove ${item.originalName}`)}
        title={tr('移除', 'Remove')}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => conv.removeItem(item.id)}
        className="absolute right-2 top-1.5 grid size-6 place-items-center rounded-lg bg-well text-soft opacity-0 hover:text-ink group-hover:opacity-100"
      >
        <X size={12} weight="bold" />
      </button>
    </Reorder.Item>
  );
}

/** Several pictures or PDFs can become one PDF. */
function CombineButton({ conv, onMade }: { conv: Converter; onMade: (record: HistoryRecord) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [kind, setKind] = useState<'image' | 'pdf'>('image');
  const [paper, setPaper] = useState<PdfImagePageSize>('A4');
  const [encoding, setEncoding] = useState<'high' | 'compact' | 'lossless'>('high');

  const images = conv.items.filter((i) => i.category === 'image');
  const pdfs = conv.items.filter((i) => i.sourceFormat === 'pdf');
  if (images.length < 2 && pdfs.length < 2) return null;

  const both = images.length >= 2 && pdfs.length >= 2;
  const shown = both ? kind : images.length >= 2 ? 'image' : 'pdf';
  const files = shown === 'image' ? images : pdfs;
  const chosen = files.filter((f) => !left.has(f.id));
  const busy = conv.pdfToolboxBusy !== null;

  const combine = async () => {
    const ids = chosen.map((f) => f.id);
    const [quality, imageEncoding] = { high: [88, 'jpeg'], compact: [72, 'jpeg'], lossless: [100, 'png'] }[encoding] as [number, 'jpeg' | 'png'];
    const record = await (shown === 'pdf' ? conv.mergePdfItems(ids) : conv.combineImagesToPdf(ids, { pageSize: paper, quality, imageEncoding }));
    if (!record) return;
    setOpen(false);
    onMade(record);
  };

  return (
    <div className="px-3 pt-3">
      <button ref={button} type="button" aria-expanded={open} className="btn w-full bg-sheet hover:bg-well" onClick={() => setOpen(!open)}>
        <FilePdf size={17} />
        {both
          ? tr('合成一个 PDF', 'Combine into one PDF')
          : shown === 'image'
            ? tr(`${images.length} 张图合成一个 PDF`, `${images.length} pictures into one PDF`)
            : tr(`${pdfs.length} 份 PDF 合成一份`, `${pdfs.length} PDFs into one`)}
      </button>
      <Popover anchor={button} open={open} side="above" width={320} label={tr('合成一个 PDF', 'Combine into one PDF')} onClose={() => setOpen(false)}>
        <div className="space-y-4 p-2">
          {both && (
            <Choice
              label={tr('合并哪些', 'What to combine')}
              value={shown}
              options={[
                { value: 'image', label: tr(`${images.length} 张图片`, plural(images.length, 'picture')) },
                { value: 'pdf', label: tr(`${pdfs.length} 份 PDF`, plural(pdfs.length, 'PDF')) },
              ]}
              onChange={setKind}
            />
          )}
          <div className="-mx-2 max-h-52 overflow-y-auto">
            {files.map((f) => (
              <button
                key={f.id}
                type="button"
                role="checkbox"
                aria-checked={!left.has(f.id)}
                className="menu-item min-h-9 py-1.5"
                onClick={() =>
                  setLeft((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(f.id)) next.add(f.id);
                    return next;
                  })
                }
              >
                <span className="tick">
                  <svg width="11" height="9" viewBox="0 0 11 9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m1 4.5 3 3L10 1" />
                  </svg>
                </span>
                <span className="min-w-0 truncate">{f.originalName}</span>
              </button>
            ))}
          </div>
          {shown === 'image' && (
            <>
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
              <Setting label={tr('画质', 'Quality')}>
                <Choice
                  label={tr('画质', 'Quality')}
                  value={encoding}
                  options={[
                    { value: 'high', label: tr('清晰', 'Sharp') },
                    { value: 'compact', label: tr('小体积', 'Compact') },
                    { value: 'lossless', label: tr('无损', 'Lossless') },
                  ]}
                  onChange={(v) => setEncoding(v as typeof encoding)}
                />
              </Setting>
            </>
          )}
          <button type="button" className="btn btn-main w-full" disabled={busy || chosen.length < 2} onClick={() => void combine()}>
            {busy ? tr('正在合成', 'Combining') : tr(`按列表顺序合成 ${chosen.length} 个`, `Combine ${chosen.length} in this order`)}
          </button>
        </div>
      </Popover>
    </div>
  );
}
