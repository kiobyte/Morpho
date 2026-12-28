import { useCallback, useRef, useState } from 'react';
import type { ConversionResult, UploadedFileItem } from '../../shared/types';
import { tr } from '../i18n/lang';

const HISTORY_LIMIT = 1000;
/** Text of older results is not kept for the comparison: there is only room for about 5 MB. */
const HISTORY_WITH_TEXT = 100;
const HISTORY_STORAGE_KEY = 'mutabo-history-v1';

export interface HistoryRecord {
  id: string;
  uploadId: string;
  originalName: string;
  sourceFormat: string;
  sourceCategory: UploadedFileItem['category'];
  sourcePreviewUrl?: string;
  sourceTextSnippet?: string;
  sourceMetadata?: UploadedFileItem['metadata'];
  chainFrom?: UploadedFileItem['chainFrom'];
  result: ConversionResult;
  completedAt: number;
  warningCount?: number;
}

/** Whether a stored entry has everything that the page of the history shows. One that has not would keep the page from opening. */
export function isRecord(entry: unknown): entry is HistoryRecord {
  const has = (value: unknown, texts: string[], numbers: string[]): value is Record<string, unknown> =>
    typeof value === 'object' &&
    value !== null &&
    texts.every((key) => typeof (value as Record<string, unknown>)[key] === 'string') &&
    numbers.every((key) => Number.isFinite((value as Record<string, unknown>)[key]));
  return (
    has(entry, ['id', 'uploadId', 'originalName', 'sourceFormat', 'sourceCategory'], ['completedAt']) &&
    has(entry.result, ['jobId', 'outputName', 'outputFormat', 'outputCategory', 'previewUrl'], ['sourceSize', 'outputSize', 'durationMs']) &&
    ['string', 'undefined'].includes(typeof entry.result.savedPath) &&
    ['string', 'undefined'].includes(typeof entry.sourceTextSnippet) &&
    ['string', 'undefined'].includes(typeof entry.result.textPreview) &&
    ['boolean', 'undefined'].includes(typeof entry.result.sensitive) &&
    (entry.result.warnings === undefined || (Array.isArray(entry.result.warnings) && entry.result.warnings.every((w) => typeof w === 'string')))
  );
}

/** Start with an allowlist. Details such as an archive's file names or a command can also contain private text. */
function forHistory(record: HistoryRecord, metadataOnly: boolean, index: number): HistoryRecord {
  const { id, uploadId, originalName, sourceFormat, sourceCategory, completedAt, result } = record;
  const {
    sensitive, jobId, outputName, outputFormat, outputCategory, outputSize, sourceSize, sizeDeltaPercent, durationMs,
    engineUsed, downloadUrl, previewUrl, savedPath, mimeType,
  } = result;
  const basic: HistoryRecord = {
    id, uploadId, originalName, sourceFormat, sourceCategory, completedAt,
    result: {
      sensitive, jobId, outputName, outputFormat, outputCategory, outputSize, sourceSize, sizeDeltaPercent, durationMs,
      engineUsed, downloadUrl, previewUrl, savedPath, mimeType,
    },
  };
  if (metadataOnly || sensitive) {
    basic.warningCount = result.warnings?.length ?? record.warningCount;
    return basic;
  }
  const kept = index < HISTORY_WITH_TEXT ? 3000 : 0;
  return {
    ...basic,
    warningCount: record.warningCount,
    chainFrom: record.chainFrom,
    sourceMetadata: record.sourceMetadata,
    sourcePreviewUrl: record.sourcePreviewUrl,
    sourceTextSnippet: record.sourceTextSnippet?.slice(0, kept) || undefined,
    result: {
      ...basic.result,
      metadata: result.metadata,
      warnings: result.warnings,
      textPreview: result.textPreview?.slice(0, kept) || undefined,
    },
  };
}

export function compactHistory(records: HistoryRecord[], metadataOnly = false): HistoryRecord[] {
  return records.slice(0, HISTORY_LIMIT).map((record, index) => forHistory(record, metadataOnly, index));
}

interface Snapshot {
  damaged?: boolean;
  records: HistoryRecord[];
  metadataOnly: boolean;
}

/** Older versions stored a bare array. The policy and all redacted records must change in one write. */
export function loadHistory(): Snapshot {
  const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
  if (raw === null) return { records: [], metadataOnly: false };
  const parsed = JSON.parse(raw);
  const { records, metadataOnly } = Array.isArray(parsed) ? { records: parsed, metadataOnly: false } : parsed;
  if (typeof metadataOnly !== 'boolean' || !Array.isArray(records)) throw new SyntaxError();
  const valid = records.filter(isRecord);
  return { records: compactHistory(valid, metadataOnly), metadataOnly, damaged: valid.length !== records.length };
}

interface State extends Snapshot {
  paused: boolean;
  unsaved?: boolean;
  issue?: 'read' | 'save' | 'remove' | 'policy';
  reason?: string;
}

function reason(error: unknown): string {
  if (error instanceof SyntaxError || error instanceof TypeError) return tr('记录格式损坏', 'Invalid history data');
  if (error instanceof Error && error.name === 'QuotaExceededError') return tr('本地存储空间不足', 'Local storage quota exceeded');
  return error instanceof Error ? error.message : String(error);
}

function initial(): State {
  try {
    const history = loadHistory();
    if (history.damaged) return { ...history, paused: false, issue: 'read', reason: reason(new SyntaxError()) };
    return { ...history, paused: false };
  } catch (error) {
    // Until the old policy is known, keep only basic information about new results in memory.
    return { records: [], metadataOnly: true, paused: false, issue: 'read', reason: reason(error) };
  }
}

export function useHistory() {
  const [state, setState] = useState(initial);
  // Several workers can finish before React renders. Commit once, outside React's replayable updaters.
  const latest = useRef(state);
  const update = useCallback((next: State) => {
    latest.current = next;
    setState(next);
  }, []);

  const commit = useCallback((records: HistoryRecord[], metadataOnly: boolean, operation: 'save' | 'remove' | 'policy') => {
    const current = latest.current;
    const next = { records: compactHistory(records, metadataOnly), metadataOnly, paused: current.paused };
    try {
      if (!next.records.length && !metadataOnly) localStorage.removeItem(HISTORY_STORAGE_KEY);
      else localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify({ records: next.records, metadataOnly }));
    } catch (error) {
      // An output still exists if recording it fails. A deletion or a change of privacy mode did not happen.
      const keep = operation === 'save' ? next : current;
      const issue = operation !== 'save' && current.issue === 'read' ? 'read' : operation;
      update({
        ...keep, issue, reason: reason(error),
        unsaved: operation === 'save' || current.unsaved,
        paused: keep.paused || (operation === 'policy' && metadataOnly),
      });
      return;
    }
    update(next);
  }, [update]);

  const addHistory = useCallback((added: HistoryRecord[], replaces?: string) => {
    const current = latest.current;
    if (!added.length || current.paused) return;
    const records = [...added, ...current.records.filter((r) => r.id !== replaces)];
    if (current.issue === 'read') update({ ...current, records: compactHistory(records, true) });
    else commit(records, current.metadataOnly, 'save');
  }, [commit, update]);

  const retryHistory = useCallback(() => {
    const current = latest.current;
    if (current.issue === 'read') {
      let old: Snapshot;
      try {
        old = loadHistory();
      } catch (error) {
        update({ ...current, reason: reason(error) });
        return;
      }
      if (old.damaged) {
        update({ ...current, reason: reason(new SyntaxError()) });
        return;
      }
      const restored = new Set(old.records.map((r) => r.id));
      const added = current.records.filter((r) => !restored.has(r.id));
      if (!added.length) update({ ...old, paused: current.paused });
      else commit([...added, ...old.records], old.metadataOnly, 'save');
    } else if (current.unsaved) commit(current.records, current.metadataOnly, 'save');
  }, [commit, update]);

  const setHistoryPaused = useCallback((paused: boolean) => update({ ...latest.current, paused }), [update]);
  const setMetadataOnly = useCallback((metadataOnly: boolean) => {
    const current = latest.current;
    if (current.issue !== 'read') commit(current.records, metadataOnly, 'policy');
  }, [commit]);
  const clearHistory = useCallback(() => commit([], latest.current.metadataOnly, 'remove'), [commit]);
  const removeHistory = useCallback((id: string) => {
    const current = latest.current;
    if (current.issue !== 'read') commit(current.records.filter((r) => r.id !== id), current.metadataOnly, 'remove');
  }, [commit]);

  const messages = {
    read: tr('无法读取原记录。新记录仅暂存于本次会话。', 'Cannot read history. New entries are held in memory only.'),
    save: tr('转换记录未保存，关闭后可能丢失。', 'History was not saved. New entries may be lost on exit.'),
    remove: tr('未能删除记录，请重新操作。', 'Could not delete history. Try deleting again.'),
    policy: tr('隐私设置未保存，原记录未更改。请在设置中重试。', 'Privacy setting was not saved. Existing records are unchanged. Retry in Settings.'),
  };
  const message = state.issue && [messages[state.issue], state.unsaved && state.issue !== 'save' && messages.save, state.reason].filter(Boolean).join(' ');
  return {
    history: state.records, historyPaused: state.paused, metadataOnly: state.metadataOnly,
    historyError: message,
    historyUnreadable: state.issue === 'read', canRetryHistory: state.issue === 'read' || Boolean(state.unsaved),
    addHistory, clearHistory, removeHistory, retryHistory, setMetadataOnly, setHistoryPaused,
  };
}
