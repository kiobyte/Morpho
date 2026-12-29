import { useEffect, useMemo, useState } from 'react';
import { ArrowClockwise, ArrowsHorizontal, DownloadSimple, FolderOpen, MagnifyingGlass, Package, Trash, X } from '@phosphor-icons/react';
import type { Converter, HistoryRecord } from '../hooks/useConverter';
import { FormIcon } from '../form/FormIcon';
import { StageSlot } from '../form/StageCanvas';
import { labelOf } from '../form/formats';
import { getLang, plural, said, tr } from '../i18n/lang';
import { CheckMark, IconButton } from '../ui/controls';
import { Confirm } from '../ui/layers';
import { describeChange, formatBytes, formatRelativeTime } from '../utils/formatUtils';
import { reasonOf } from '../utils/reason';
import { pictureOf } from './FileList';
import { parentFolder, savedFileName } from './Saving';

interface HistoryProps {
  conv: Converter;
  onInspect: (record: HistoryRecord) => void;
  onGoConvert: () => void;
}

/** ready: this program still has it; saved: only the saved file is left; gone: neither. */
type State = 'ready' | 'saved' | 'gone' | 'checking' | 'unknown';

const dayOf = (time: number) => new Date(time).toDateString();
function dayName(time: number): string {
  if (dayOf(time) === dayOf(Date.now())) return tr('今天', 'Today');
  if (dayOf(time) === dayOf(Date.now() - 86_400_000)) return tr('昨天', 'Yesterday');
  return new Date(time).toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { month: 'long', day: 'numeric', weekday: 'long' });
}

export function History({ conv, onInspect, onGoConvert }: HistoryProps) {
  const { history } = conv;
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [states, setStates] = useState<Record<string, State>>({});
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState('');
  const [attempt, retry] = useState(0);

  // Results of earlier days may have been moved or deleted since
  useEffect(() => {
    if (!history.length) return;
    let sequence = 0;
    const check = async () => {
      const id = ++sequence;
      setProblem('');
      setStates({});
      try {
        const response = await fetch('/api/results/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ results: history.map((r) => ({ jobId: r.result.jobId, savedPath: r.result.savedPath })) }),
        });
        const data = await response.json();
        if (!response.ok || !history.every((r) => ['ready', 'saved', 'gone'].includes(data.states?.[r.result.jobId]))) {
          throw new Error(data.error || tr('未返回完整的文件状态', 'Incomplete file status response'));
        }
        if (id === sequence) setStates(data.states);
      } catch (error) {
        if (id === sequence) setProblem(reasonOf(error, tr('无法检查文件', 'Cannot check files')));
      }
    };
    void check();
    window.addEventListener('focus', check);
    return () => {
      sequence++;
      window.removeEventListener('focus', check);
    };
  }, [history, attempt]);

  const days = useMemo(() => {
    const q = query.trim().toLowerCase();
    const found = q
      ? history.filter((r) => [r.originalName, savedFileName(r.result), labelOf(r.sourceFormat), labelOf(r.result.outputFormat)].some((t) => t.toLowerCase().includes(q)))
      : history;
    const groups: Array<{ day: string; records: HistoryRecord[] }> = [];
    for (const record of found) {
      const day = dayName(record.completedAt);
      const last = groups[groups.length - 1];
      if (last?.day === day) last.records.push(record);
      else groups.push({ day, records: [record] });
    }
    return groups;
  }, [history, query]);

  const packable = history.filter((r) => picked.has(r.id) && states[r.result.jobId] === 'ready').map((r) => r.result.jobId);

  if (history.length === 0 && !conv.historyUnreadable) {
    return (
      <section className="flex h-full flex-col items-center justify-center pb-[8vh]">
        <StageSlot id="start" className="h-[46%] w-full" />
        <div className="rise relative z-10 text-center" style={{ '--d': 2 } as React.CSSProperties}>
          <h1 className="text-[clamp(32px,4vw,52px)] font-black leading-tight tracking-[-0.03em]">{conv.historyPaused ? tr('本次不记录', 'History is paused') : tr('还没有转换记录', 'No conversions recorded')}</h1>
          <p className="mt-3 text-[16px] text-soft">{conv.historyPaused ? tr('可在设置中恢复记录。', 'Resume recording in Settings.') : tr('最多保留最近 1000 条记录，按日期排列。', 'Up to 1000 recent entries are listed by date.')}</p>
          <button type="button" className="btn btn-main mt-7 h-[52px] rounded-full px-8 text-[16px]" onClick={onGoConvert}>
            {tr('去转换文件', 'Convert a file')}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="panel rise from-below relative z-10 mx-auto flex h-[calc(100%-12px)] w-[calc(100%-24px)] max-w-[1120px] flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-3 px-8 pb-2 pt-6">
        <h1 className="title mr-auto">{tr('记录', 'History')}</h1>
        {conv.historyPaused && <span className="text-[13px] text-warn">{tr('本次不记录', 'History paused')}</span>}
        {picked.size > 0 ? (
          <>
            <button type="button" className="btn btn-main" disabled={packable.length === 0} onClick={() => void conv.downloadBatchZip(packable)}>
              <Package size={16} />
              {tr(`把 ${packable.length} 个打包成 ZIP`, `Pack ${packable.length} into a ZIP`)}
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setPicked(new Set())}>
              {tr('取消选择', 'Clear selection')}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-quiet text-soft" onClick={() => setAsking(true)}>
            <Trash size={16} />
            {tr('清空', 'Clear')}
          </button>
        )}
        <label className="relative block w-60">
          <MagnifyingGlass size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-soft" />
          <input className="field pl-9" aria-label={tr('搜索记录', 'Search history')} value={query} placeholder={tr('文件名或格式', 'File name or format')} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </header>
      {problem && (
        <div role="alert" className="flex items-center gap-3 px-8 text-warn">
          {tr('未能核实文件是否存在', 'Could not verify file availability')} · {said(problem)}
          <button type="button" className="btn btn-quiet" onClick={() => retry((n) => n + 1)}>{tr('重试', 'Retry')}</button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        {days.map(({ day, records }) => (
          <div key={day}>
            <h2 className="heading sticky top-0 z-10 bg-sheet px-3 pb-1.5 pt-4">{day}</h2>
            <ul>
              {records.map((record) => (
                <Row
                  key={record.id}
                  record={record}
                  state={states[record.result.jobId] ?? (problem ? 'unknown' : 'checking')}
                  picked={picked.has(record.id)}
                  onPick={() =>
                    setPicked((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(record.id)) next.add(record.id);
                      return next;
                    })
                  }
                  conv={conv}
                  onInspect={onInspect}
                  onGoConvert={onGoConvert}
                />
              ))}
            </ul>
          </div>
        ))}
        {history.length > 0 && days.length === 0 && <p className="py-20 text-center text-soft">{tr(`没有和“${query.trim()}”有关的记录`, `Nothing in the history matches "${query.trim()}"`)}</p>}
      </div>
      <Confirm
        open={asking}
        title={conv.historyUnreadable ? tr('清空无法读取的记录和本次记录？', 'Clear unreadable and current history?') : tr(`清空 ${history.length} 条记录？`, `Clear ${plural(history.length, 'entry', 'entries')}?`)}
        text={tr('只清掉这份清单，已经保存的文件不会动。', 'Only this list is cleared. The files you saved stay where they are.')}
        action={tr('清空记录', 'Clear history')}
        onConfirm={conv.clearHistory}
        onClose={() => setAsking(false)}
      />
    </section>
  );
}

function Row({
  record,
  state,
  picked,
  onPick,
  conv,
  onInspect,
  onGoConvert,
}: {
  record: HistoryRecord;
  state: State;
  picked: boolean;
  onPick: () => void;
  conv: Converter;
  onInspect: (record: HistoryRecord) => void;
  onGoConvert: () => void;
}) {
  const { result } = record;
  const name = savedFileName(result);
  const change = describeChange(result.sourceSize, result.outputSize);
  const picture = state === 'ready' ? pictureOf(result.outputFormat, result.outputCategory, result.previewUrl) : null;
  return (
    <li className="group flex items-center gap-4 rounded-[14px] px-3 py-2 transition-colors duration-150 hover:bg-well">
      <button type="button" role="checkbox" aria-checked={picked} aria-label={tr(`选择 ${name}`, `Select ${name}`)} disabled={state !== 'ready'} onClick={onPick} className="disabled:opacity-30">
        <span className="tick">
          <CheckMark />
        </span>
      </button>
      <FormIcon format={result.outputFormat} category={result.outputCategory} size={42} picture={picture} muted={state === 'gone'} />
      <div className="min-w-0 flex-1">
        <p className={`copyable truncate font-medium ${state === 'gone' ? 'text-soft' : ''}`} title={result.savedPath ?? name}>
          {(result.warnings?.length || record.warningCount) ? (
            <span className="mr-2 text-[13px] text-warn" title={result.warnings?.map(said).join('\n') ?? tr('隐私设置未保留详情', 'Details omitted for privacy')}>{tr('需复核', 'Review')}</span>
          ) : null}
          {name}
        </p>
        <p className="truncate text-[13px] text-soft">
          {tr(`${labelOf(record.sourceFormat)} 转 ${labelOf(result.outputFormat)}`, `${labelOf(record.sourceFormat)} to ${labelOf(result.outputFormat)}`)}
          {result.savedPath && tr(`，在 ${parentFolder(result.savedPath)}`, `, in ${parentFolder(result.savedPath)}`)}
        </p>
      </div>
      <div className="hidden w-36 shrink-0 text-right min-[1060px]:block">
        <p>{formatBytes(result.outputSize)}</p>
        <p className={`text-[13px] ${change.smaller ? 'text-good' : 'text-soft'}`}>{change.text}</p>
      </div>
      <p className="w-24 shrink-0 text-right text-[13px] text-soft">{formatRelativeTime(record.completedAt)}</p>
      <div className="flex w-[142px] shrink-0 justify-end">
        {state === 'unknown' || state === 'checking' ? (
          <span className="mr-1 self-center text-[13px] text-soft">{state === 'unknown' ? tr('状态未知', 'Unknown') : tr('检查中', 'Checking')}</span>
        ) : state === 'gone' ? (
          <span className="mr-1 self-center text-[13px] text-soft">{tr('文件已移走', 'File is gone')}</span>
        ) : (
          <>
            {state === 'ready' && (
              <IconButton label={tr('对比', 'Compare')} onClick={() => onInspect(record)}>
                <ArrowsHorizontal size={18} />
              </IconButton>
            )}
            {window.mutaboDesktop && result.savedPath ? (
              <IconButton label={tr('打开所在文件夹', 'Show in folder')} onClick={() => void conv.revealOutput(result)}>
                <FolderOpen size={18} />
              </IconButton>
            ) : (
              state === 'ready' && (
                <IconButton label={tr('下载', 'Download')} onClick={() => void conv.saveOrDownloadResult(result)}>
                  <DownloadSimple size={18} />
                </IconButton>
              )
            )}
            <IconButton
              label={tr('接着转换', 'Convert it again')}
              onClick={() => {
                void conv.chainOutputToInput(result.jobId, state === 'saved' ? result.savedPath : undefined, result.sensitive).then(onGoConvert);
              }}
            >
              <ArrowClockwise size={18} />
            </IconButton>
          </>
        )}
        {!conv.historyUnreadable && <IconButton label={tr('从记录里去掉', 'Remove from the history')} onClick={() => conv.removeHistory(record.id)}>
          <X size={16} />
        </IconButton>}
      </div>
    </li>
  );
}
