import { useMemo, useState } from 'react';
import {
  Archive,
  ArrowClockwise,
  CheckSquare,
  Code,
  DownloadSimple,
  Eye,
  FileAudio,
  FileDoc,
  FileImage,
  FileVideo,
  FolderOpen,
  MagnifyingGlass,
  Package,
  Square,
  Trash,
} from '@phosphor-icons/react';
import type { FormatCategory } from '../../shared/types';
import type { HistoryRecord } from '../hooks/useConverter';
import type { Lang } from '../i18n/strings';
import { formatBytes, formatDelta, formatRelativeTime } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';

interface HistoryViewProps {
  history: HistoryRecord[];
  lang: Lang;
  onDownloadAllZip: (jobIds: string[]) => void;
  onInspectHistory: (rec: HistoryRecord) => void;
  onRevealHistory: (rec: HistoryRecord) => void;
  onSaveHistory: (rec: HistoryRecord) => void;
  onChainBack: (jobId: string) => void;
  onClearHistory: () => void;
  onGoConvert: () => void;
}

function HistoryGlyph({ category }: { category: FormatCategory }) {
  switch (category) {
    case 'image':
      return <FileImage size={20} weight="duotone" />;
    case 'video':
      return <FileVideo size={20} weight="duotone" />;
    case 'audio':
      return <FileAudio size={20} weight="duotone" />;
    case 'archive':
      return <Archive size={20} weight="duotone" />;
    case 'data':
    case 'code':
      return <Code size={20} weight="duotone" />;
    default:
      return <FileDoc size={20} weight="duotone" />;
  }
}

export function HistoryView({
  history,
  lang,
  onDownloadAllZip,
  onInspectHistory,
  onRevealHistory,
  onSaveHistory,
  onChainBack,
  onClearHistory,
  onGoConvert,
}: HistoryViewProps) {
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (h) =>
        h.result.outputName.toLowerCase().includes(q) ||
        h.originalName.toLowerCase().includes(q) ||
        h.sourceFormat.includes(q) ||
        h.result.outputFormat.includes(q)
    );
  }, [history, query]);

  const toggleSelect = (jobId: string) => {
    soundEngine.playClick(540);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  };

  const allSelected = filtered.length > 0 && filtered.every((h) => selectedIds.has(h.result.jobId));
  const toggleAll = () => {
    soundEngine.playClick(540);
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(filtered.map((h) => h.result.jobId)));
  };

  const exportIds =
    selectedIds.size > 0 ? Array.from(selectedIds) : filtered.map((h) => h.result.jobId);

  if (history.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-8 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-3)]">
          <Archive size={26} />
        </div>
        <h2 className="font-display text-[20px] font-bold text-[var(--ink)]">
          {lang === 'zh' ? '暂无转换记录' : 'No conversion history yet'}
        </h2>
        <p className="mt-2 max-w-[40ch] text-[14px] text-[var(--ink-2)]">
          {lang === 'zh'
            ? '完成文件转换后，记录与输出路径会自动归档到这里，方便随时定位或对比。'
            : 'Completed conversions and their local save paths will appear here.'}
        </p>
        <button
          type="button"
          onClick={onGoConvert}
          className="desk-btn-primary mt-6 h-10.5 rounded-full px-6 text-[14px] font-medium cursor-pointer"
        >
          {lang === 'zh' ? '开始转换文件' : 'Start Converting'}
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="shrink-0 border-b border-[var(--border)] px-8 py-5">
        <div className="mx-auto flex max-w-[940px] flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-[22px] font-bold tracking-tight text-[var(--ink)]">
              {lang === 'zh' ? '转换记录' : 'History'}
            </h1>
            <p className="mt-0.5 text-[13.5px] text-[var(--ink-2)]">
              {lang === 'zh' ? `共记录 ${history.length} 次本地转换` : `${history.length} local conversions`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56">
              <MagnifyingGlass
                size={15}
                className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[var(--ink-3)]"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={lang === 'zh' ? '搜索文件名或格式...' : 'Search history...'}
                className="desk-input h-9.5 w-full rounded-full pr-3.5 pl-9.5 text-[13px]"
              />
            </div>

            <button
              type="button"
              onClick={toggleAll}
              className="desk-btn flex h-9.5 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium cursor-pointer"
            >
              {allSelected ? (
                <CheckSquare size={16} weight="fill" className="text-[var(--accent)]" />
              ) : (
                <Square size={16} className="text-[var(--ink-3)]" />
              )}
              <span>{lang === 'zh' ? '全选' : 'Select All'}</span>
            </button>

            <button
              type="button"
              onClick={() => onDownloadAllZip(exportIds)}
              className="desk-btn-primary flex h-9.5 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium cursor-pointer"
            >
              <Package size={15} />
              <span>
                {selectedIds.size > 0
                  ? `${lang === 'zh' ? '打包已选 ZIP' : 'ZIP Selected'} (${selectedIds.size})`
                  : `${lang === 'zh' ? '打包全部 ZIP' : 'ZIP All'} (${exportIds.length})`}
              </span>
            </button>

            <button
              type="button"
              onClick={onClearHistory}
              className="desk-ghost flex h-9.5 items-center gap-1.5 rounded-full px-3 text-[13px] hover:text-[var(--danger)] cursor-pointer"
            >
              <Trash size={15} />
              <span>{lang === 'zh' ? '清空' : 'Clear'}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-[940px] space-y-3">
          {filtered.map((rec) => {
            const delta = formatDelta(rec.result.sizeDeltaPercent, rec.sourceFormat, rec.result.outputFormat);
            const checked = selectedIds.has(rec.result.jobId);
            const isImageThumb =
              rec.result.outputCategory === 'image' &&
              ['png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico'].includes(rec.result.outputFormat);

            return (
              <div
                key={rec.id}
                className={`desk-card flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-2xl px-5 py-4 transition-colors ${
                  checked ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]/35' : ''
                }`}
              >
                <div className="flex min-w-[240px] flex-1 items-center gap-3.5">
                  <button
                    type="button"
                    onClick={() => toggleSelect(rec.result.jobId)}
                    aria-label="Select item"
                    className="shrink-0 text-[var(--ink-3)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    {checked ? (
                      <CheckSquare size={18} weight="fill" className="text-[var(--accent)]" />
                    ) : (
                      <Square size={18} />
                    )}
                  </button>

                  <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)]">
                    {isImageThumb ? (
                      <img src={rec.result.previewUrl} alt={rec.result.outputName} className="h-full w-full object-cover" />
                    ) : (
                      <HistoryGlyph category={rec.result.outputCategory} />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="truncate text-[14.5px] font-semibold text-[var(--ink)]">
                      {rec.result.outputName}
                    </h3>
                    <div className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[12.5px] text-[var(--ink-3)]">
                      <span className="font-mono-tech shrink-0">
                        {formatBytes(rec.result.sourceSize)} → {formatBytes(rec.result.outputSize)}
                      </span>
                      <span
                        className={`font-mono-tech shrink-0 font-medium ${
                          delta.tone === 'good' ? 'text-[var(--success)]' : 'text-[var(--ink-2)]'
                        }`}
                      >
                        ({delta.text})
                      </span>
                      <span className="shrink-0 opacity-50">·</span>
                      <span className="font-mono-tech shrink-0">{rec.result.durationMs} ms</span>
                      {rec.result.savedPath && (
                        <>
                          <span className="shrink-0 opacity-50">·</span>
                          <span className="truncate" title={rec.result.savedPath}>
                            {rec.result.savedPath.split(/[\\/]/).slice(-2, -1)[0]}
                          </span>
                        </>
                      )}
                      <span className="shrink-0 opacity-50">·</span>
                      <span className="shrink-0">{formatRelativeTime(rec.completedAt, lang)}</span>
                    </div>
                  </div>
                </div>

                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
                  <span className="font-mono-tech inline-flex w-[118px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--ink-2)]">
                    {rec.sourceFormat.toUpperCase()} → {rec.result.outputFormat.toUpperCase()}
                  </span>

                  <button
                    type="button"
                    onClick={() => onInspectHistory(rec)}
                    className="desk-btn flex h-9 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium cursor-pointer"
                  >
                    <Eye size={15} />
                    <span>{lang === 'zh' ? '预览对比' : 'Compare'}</span>
                  </button>

                  {window.morphoDesktop && rec.result.savedPath ? (
                    <button
                      type="button"
                      onClick={() => onRevealHistory(rec)}
                      title={rec.result.savedPath}
                      className="desk-btn flex h-9 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium cursor-pointer"
                    >
                      <FolderOpen size={15} className="text-[var(--accent)]" />
                      <span>{lang === 'zh' ? '打开位置' : 'Reveal'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSaveHistory(rec)}
                      className="desk-btn flex h-9 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium cursor-pointer"
                    >
                      <DownloadSimple size={15} />
                      <span>{lang === 'zh' ? '保存' : 'Save'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onChainBack(rec.result.jobId)}
                    title={lang === 'zh' ? '作为源文件继续二次转换' : 'Convert output again'}
                    className="desk-btn flex h-9 w-9 items-center justify-center rounded-xl text-[var(--ink-2)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <ArrowClockwise size={15} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
