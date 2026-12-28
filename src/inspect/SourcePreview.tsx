import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CaretLeft, CaretRight, Eye } from '@phosphor-icons/react';
import { hasTextSnippet, MAX_PREVIEW_BYTES, MAX_PREVIEW_PIXELS, pictureTooLarge } from '../../shared/preview';
import type { UploadedFileItem } from '../../shared/types';
import { FormIcon } from '../form/FormIcon';
import { labelOf } from '../form/formats';
import { tr } from '../i18n/lang';
import { IconButton } from '../ui/controls';
import { Dialog } from '../ui/layers';
import { CodePanes } from './CodePanes';

/** Lives with the selected file, independently of the target and the conversion queue. */
export function SourcePreview({ item, details }: { item: UploadedFileItem; details: string }) {
  const [open, setOpen] = useState(false);
  // Motion can keep the old contents mounted if the user reopens the dialog during its exit.
  const [opening, setOpening] = useState(0);
  const Preview = item.nativePath ? NativeContent : Content;
  const title = tr('预览原文件', 'Preview original');
  return (
    <>
      <button
        type="button"
        className="btn glass min-h-8 rounded-full bg-sheet px-3 text-[13px] shadow-[var(--raise)] hover:text-hue-ink min-[800px]:absolute min-[800px]:right-full min-[800px]:mr-3"
        aria-haspopup="dialog"
        title={title}
        onClick={() => {
          setOpening((n) => n + 1);
          setOpen(true);
        }}
      >
        <Eye size={16} />
        {tr('预览', 'Preview')}
      </button>
      <Dialog open={open} title={title} width={900} onClose={() => setOpen(false)}>
        <div className="mb-3 flex items-baseline gap-3">
          <p className="copyable min-w-0 flex-1 truncate font-semibold" title={item.originalName}>{item.originalName}</p>
          <p className="max-w-[65%] shrink-0 truncate text-[13px] text-soft" title={details}>{details}</p>
        </div>
        <Preview key={`${item.id}-${opening}`} item={item} />
      </Dialog>
    </>
  );
}

function Notice({ item, message }: { item: UploadedFileItem; message: string }) {
  return (
    <div role="status" className="grid h-full place-content-center justify-items-center gap-3 rounded-[14px] bg-well px-6 py-12 text-center">
      <FormIcon format={item.sourceFormat} category={item.category} size={76} />
      <p className="max-w-[46ch] text-soft">{message}</p>
    </div>
  );
}

// Revalidate even when both the snippet and the first picture are already in memory.
function NativeContent({ item }: { item: UploadedFileItem }) {
  const [status, setStatus] = useState<number>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(`/api/preview/upload/${encodeURIComponent(item.id)}`, { method: 'HEAD', signal })
      .then((response) => setStatus(response.status))
      .catch(() => { if (!signal.aborted) setStatus(0); });
    return () => controller.abort();
  }, [item.id]);

  if (status === undefined) return <Notice item={item} message={tr('正在加载预览…', 'Loading preview…')} />;
  if (status === 409) return <Notice item={item} message={tr('原文件已更改，请重新添加', 'The original file has changed. Add it again')} />;
  if (status !== 200) return <Notice item={item} message={tr('无法打开预览，请检查原文件并重新添加', 'Could not open the preview. Check the original file and add it again.')} />;
  return <Content item={item} />;
}

function Content({ item }: { item: UploadedFileItem }) {
  const { sourceFormat, size, metadata, textSnippet } = item;
  const format = labelOf(sourceFormat);
  if (!size || textSnippet === '') return <Notice item={item} message={tr('这个文件是空的', 'This file is empty')} />;

  // Keep markup inert, including SVG. No second read, even for very large tables.
  if (hasTextSnippet(sourceFormat)) {
    if (!textSnippet) return <Notice item={item} message={tr('读不到这份文件的文字，仍可尝试转换。', 'Could not read the text. You can still try converting the file.')} />;
    const partial = metadata?.snippetTruncated ?? (metadata?.chars === undefined || metadata.chars > textSnippet.length);
    const title = partial ? tr('仅显示文件开头，转换时会读取完整文件', 'Only the beginning is shown. Conversion uses the entire file.') : tr('原文', 'Original text');
    return (
      <div className="h-[min(66vh,720px)]">
        <CodePanes panes={[{ title, text: textSnippet }]} />
      </div>
    );
  }

  if (item.category !== 'image' && sourceFormat !== 'pdf') {
    return <Notice item={item} message={tr(`暂不支持预览 ${format}，可以直接转换。`, `Preview is unavailable for ${format}. You can still convert the file.`)} />;
  }
  if (pictureTooLarge(size, metadata)) {
    const mb = MAX_PREVIEW_BYTES / (1024 * 1024);
    const mp = MAX_PREVIEW_PIXELS / 1_000_000;
    const message = size > MAX_PREVIEW_BYTES
      ? tr(`文件太大，预览上限为 ${mb} MB。可以直接转换。`, `This file is too large to preview (limit ${mb} MB). You can still convert it.`)
      : tr(`图片尺寸太大，预览上限为 ${mp * 100} 万像素。可以直接转换。`, `This image is too large to preview (limit ${mp} megapixels). You can still convert it.`);
    return <Notice item={item} message={message} />;
  }
  return <Picture item={item} />;
}

function Picture({ item }: { item: UploadedFileItem }) {
  const [index, setIndex] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const pdf = item.sourceFormat === 'pdf';
  const pages = pdf ? item.metadata?.pages ?? 1 : 1;
  const url = `/api/picture/upload/${encodeURIComponent(item.id)}?wide=1${index ? `&page=${index}` : ''}`;

  // Only one page request at a time. aria-disabled keeps focus on the button at either end.
  const step = (by: -1 | 1) => {
    const next = index + by;
    const disabled = state === 'loading' || next < 0 || next >= pages;
    return (
      <IconButton
        label={by < 0 ? tr('上一页', 'Previous page') : tr('下一页', 'Next page')}
        aria-disabled={disabled}
        className="aria-disabled:opacity-45"
        onClick={() => {
          if (disabled) return;
          setState('loading');
          setIndex(next);
        }}
      >
        {by < 0 ? <CaretLeft size={17} /> : <CaretRight size={17} />}
      </IconButton>
    );
  };

  return (
    <div className="flex h-[min(66vh,720px)] flex-col gap-2">
      <div className="relative min-h-0 flex-1">
        {state === 'failed' ? (
          <Notice item={item} message={tr('无法打开预览，请检查原文件。如有更改，请重新添加。', 'Could not open the preview. If the original file changed, add it again.')} />
        ) : (
          <Zoom key={url} pdf={pdf} loading={state === 'loading'}>
            <img
              src={url}
              alt={item.originalName}
              onLoad={() => setState('ready')}
              onError={() => setState('failed')}
              className="size-full object-contain"
            />
          </Zoom>
        )}
        {state === 'loading' && <p role="status" className="absolute inset-0 grid place-items-center text-soft">{tr('正在加载预览…', 'Loading preview…')}</p>}
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-center gap-3">
          {step(-1)}
          <span aria-live="polite">{index + 1} / {pages}</span>
          {step(1)}
        </div>
      )}
      {!pdf && (item.metadata?.pages ?? 1) > 1 && <p className="text-center text-[13px] text-soft">{tr('仅预览第一帧', 'Only the first frame is shown')}</p>}
    </div>
  );
}

function Zoom({ pdf, loading, children }: { pdf: boolean; loading: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null);
  // At twice the size, scrolling by the original offset keeps that spot under the pointer.
  useLayoutEffect(() => {
    if (zoom) box.current?.scrollTo(zoom.x, zoom.y);
  }, [zoom]);

  return (
    <div ref={box} className={`absolute inset-0 overflow-auto rounded-[14px] ${pdf ? 'bg-well' : 'checker'}`}>
      <button
        type="button"
        disabled={loading}
        aria-label={zoom ? tr('缩小', 'Zoom out') : tr('放大', 'Zoom in')}
        className={`block -outline-offset-4 transition-none ${zoom ? 'size-[200%] cursor-zoom-out' : 'size-full cursor-zoom-in'}`}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setZoom(zoom ? null : e.detail ? { x: e.clientX - rect.left, y: e.clientY - rect.top } : { x: rect.width / 2, y: rect.height / 2 });
        }}
      >
        {children}
      </button>
    </div>
  );
}
