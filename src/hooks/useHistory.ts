import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversionResult, UploadedFileItem } from '../../shared/types';
import { tr } from '../i18n/lang';

const HISTORY_LIMIT = 1000;
/** Text of older results is not kept for the comparison: there is only room for about 5 MB. */
const HISTORY_WITH_TEXT = 100;
// 2.6.0 only understands an array and rewrites its key on every launch. Keep the new
// snapshot separate so a rollback cannot erase it or switch off its privacy policy.
const HISTORY_STORAGE_KEY = 'mutabo-history-v2';
const LEGACY_KEY = 'mutabo-history-v1';
const PAUSE_KEY = 'mutabo-history-paused';

/** Survives a renderer reload, but not a new app session (or a new browser tab). */
function sessionPause(next?: boolean): boolean {
  try {
    if (window.mutaboDesktop?.historyPaused) return window.mutaboDesktop.historyPaused(next) !== false;
    if (next === undefined) return window.sessionStorage?.getItem(PAUSE_KEY) === '1';
    if (next) window.sessionStorage?.setItem(PAUSE_KEY, '1');
    else window.sessionStorage?.removeItem(PAUSE_KEY);
    return next;
  } catch {
    // If session storage is inaccessible, do not silently resume recording.
    return true;
  }
}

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
  /** May ask a still-running engine for the listing and command, never stored here. */
  hasDetails?: boolean;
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
    hasDetails: record.hasDetails === true || Boolean(result.archiveEntries?.length || result.commandSummary) || undefined,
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

/** Fetch only on inspection. If the job expired the original snapshot is still useful. */
export async function historyResult(record: HistoryRecord): Promise<ConversionResult> {
  const { result } = record;
  if (!record.hasDetails || result.sensitive) return result;
  try {
    const response = await fetch(`/api/results/${encodeURIComponent(result.jobId)}/details`, { cache: 'no-store' });
    if (response.ok) {
      const { archiveEntries, commandSummary } = await response.json();
      return { ...result, archiveEntries, commandSummary };
    }
  } catch {
    // The engine may have stopped since the file availability check.
  }
  return result;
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
export function loadHistory(raw = localStorage.getItem(HISTORY_STORAGE_KEY) ?? localStorage.getItem(LEGACY_KEY)): Snapshot {
  if (raw === null) return { records: [], metadataOnly: false };
  const parsed = JSON.parse(raw);
  const { records, metadataOnly } = Array.isArray(parsed) ? { records: parsed, metadataOnly: false } : parsed;
  if (typeof metadataOnly !== 'boolean' || !Array.isArray(records)) throw new SyntaxError();
  const valid = records.filter(isRecord);
  return { records: compactHistory(valid, metadataOnly), metadataOnly, damaged: valid.length !== records.length };
}

/** An older app may have recorded more jobs between two runs of this one. */
function combinedHistory(raw: string | null, legacy: string | null): Snapshot {
  if (raw === null || legacy === null) return loadHistory(raw ?? legacy);
  const current = loadHistory(raw);
  const earlier = loadHistory(legacy);
  const metadataOnly = current.metadataOnly || earlier.metadataOnly;
  const known = new Set(current.records.map((r) => r.id));
  const records = [...current.records, ...earlier.records.filter((r) => !known.has(r.id))];
  records.sort((a, b) => b.completedAt - a.completedAt);
  return { records: compactHistory(records, metadataOnly), metadataOnly, damaged: current.damaged || earlier.damaged };
}

interface State extends Snapshot {
  paused: boolean;
  /** Disk snapshot and IDs changed by this window since its last successful write. */
  raw?: string | null;
  legacy?: string | null;
  pending?: Set<string>;
  replaced?: Set<string>;
  issue?: 'read' | 'save' | 'remove' | 'policy' | 'lock' | 'legacy';
  reason?: string;
}

function reason(error: unknown): string {
  if (error instanceof SyntaxError || error instanceof TypeError) return tr('记录格式损坏', 'Invalid history data');
  if (error instanceof Error && error.name === 'QuotaExceededError') return tr('本地存储空间不足', 'Local storage quota exceeded');
  return error instanceof Error ? error.message : String(error);
}

/** Never replay an old window's copy of the whole list after a clear or privacy change. */
function readCurrent(previous?: State): State {
  const paused = previous?.paused ?? sessionPause();
  const pending = previous?.pending;
  const replaced = previous?.replaced;
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (previous && raw === previous.raw && legacy === previous.legacy) return previous;
    const disk = combinedHistory(raw, legacy);
    const local = previous?.records.filter((r) => pending?.has(r.id)) ?? [];
    const kept = disk.records.filter((r) => !pending?.has(r.id) && !replaced?.has(r.id));
    const current: State = {
      raw, legacy, paused, pending, replaced, metadataOnly: disk.metadataOnly,
      records: compactHistory([...local, ...kept], disk.metadataOnly),
    };
    if (disk.damaged) return { ...current, issue: 'read', reason: reason(new SyntaxError()) };
    if (pending?.size) return { ...current, issue: 'save', reason: previous?.reason };
    return current;
  } catch (error) {
    // Until the policy can be read, no preview may be added or old record overwritten.
    return {
      records: compactHistory(previous?.records ?? [], true), metadataOnly: true,
      paused, pending, replaced, issue: 'read', reason: reason(error),
    };
  }
}

export function useHistory() {
  const [state, setState] = useState(() => readCurrent());
  // Several workers can finish before React renders. Commit once, outside React's replayable updaters.
  const latest = useRef(state);
  const update = useCallback((next: State) => {
    latest.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === HISTORY_STORAGE_KEY || event.key === LEGACY_KEY || event.key === null) update(readCurrent(latest.current));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [update]);

  const commit = useCallback((current: State, records: HistoryRecord[], metadataOnly: boolean, operation: 'save' | 'remove' | 'policy') => {
    const next = {
      records: operation === 'policy' ? compactHistory(records, metadataOnly) : records,
      metadataOnly, paused: current.paused,
    };
    let raw: string | null;
    try {
      raw = !next.records.length && !metadataOnly ? null : JSON.stringify({ records: next.records, metadataOnly });
      if (raw === null) localStorage.removeItem(HISTORY_STORAGE_KEY);
      else localStorage.setItem(HISTORY_STORAGE_KEY, raw);
    } catch (error) {
      // Keep completed jobs in memory. Only commit deletion and policy changes after they reach disk.
      update({
        ...current,
        issue: current.issue === 'read' ? 'read' : operation,
        reason: reason(error),
        paused: current.paused || (operation === 'policy' && metadataOnly && sessionPause(true)),
      });
      return;
    }
    // A quota failure must never delete the only copy. Retire the old data only
    // after the replacement has reached disk, and report a failed privacy cleanup.
    if (current.legacy !== null) {
      try {
        localStorage.removeItem(LEGACY_KEY);
      } catch (error) {
        update({ ...next, raw, legacy: current.legacy, issue: 'legacy', reason: reason(error), paused: sessionPause(true) });
        return;
      }
    }
    update({ ...next, raw, legacy: null });
  }, [update]);

  // A storage event can arrive after another tab has already read the old value. Hold the
  // same origin-wide lock from the fresh read through the write, including retries and clears.
  const modify = useCallback(async (apply: (current: State) => void) => {
    const run = () => apply(readCurrent(latest.current));
    try {
      const locks = window.navigator?.locks;
      if (locks) await locks.request(HISTORY_STORAGE_KEY, run);
      else run();
    } catch (error) {
      update({ ...latest.current, paused: sessionPause(true), issue: 'lock', reason: reason(error) });
    }
  }, [update]);

  // A downgrade can leave an additional array of unredacted entries. Apply the
  // already enabled policy to it on return, even if no new conversion is run.
  useEffect(() => {
    if (state.issue || !state.metadataOnly || state.legacy == null) return;
    void modify((current) => {
      if (!current.issue && current.metadataOnly && current.legacy != null) {
        commit(current, current.records, true, 'policy');
      }
    });
  }, [commit, modify, state.issue, state.legacy, state.metadataOnly]);

  const addHistory = useCallback((added: HistoryRecord[], replaces?: string) => {
    if (!added.length || latest.current.paused) return;
    return modify((current) => {
      if (current.paused) return;
      const records = compactHistory([...added, ...current.records.filter((r) => r.id !== replaces)], current.metadataOnly);
      const pending = new Set(records.filter((r, i) => i < added.length || current.pending?.has(r.id)).map((r) => r.id));
      const replaced = new Set(current.replaced);
      if (replaces && !current.pending?.has(replaces)) replaced.add(replaces);
      const staged = { ...current, records, pending, replaced };
      if (current.issue === 'read') update(staged);
      else commit(staged, records, current.metadataOnly, 'save');
    });
  }, [commit, modify, update]);

  const retryHistory = useCallback(() => modify((current) => {
    if (current.issue === 'read' || (!current.pending?.size && current.issue !== 'legacy')) update(current);
    else commit(current, current.records, current.metadataOnly, 'save');
  }), [commit, modify, update]);

  const setHistoryPaused = useCallback((paused: boolean) => update({ ...latest.current, paused: sessionPause(paused) }), [update]);
  const setMetadataOnly = useCallback((metadataOnly: boolean) => modify((current) => {
    if (current.issue === 'read') update(current);
    else commit(current, current.records, metadataOnly, 'policy');
  }), [commit, modify, update]);
  const clearHistory = useCallback(() => modify((current) => {
    if (current.issue === 'read' && latest.current.issue !== 'read') update(current);
    else commit(current, [], current.metadataOnly, 'remove');
  }), [commit, modify, update]);
  const removeHistory = useCallback((id: string) => modify((current) => {
    if (current.issue === 'read') update(current);
    else commit(current, current.records.filter((r) => r.id !== id), current.metadataOnly, 'remove');
  }), [commit, modify, update]);

  const messages = {
    legacy: tr('旧版记录尚未移除，已暂停记录。请重试。', 'Earlier history could not be removed. Recording paused. Please retry.'),
    lock: tr('无法安全更新记录，已暂停记录。', 'Could not safely update history. Recording paused.'),
    read: tr('无法完整读取原记录。新记录仅暂存于本次会话。', 'Cannot read all of the history. New entries are held in memory only.'),
    save: tr('转换记录未保存，关闭后可能丢失。', 'History was not saved. New entries may be lost on exit.'),
    remove: tr('未能删除记录，请重新操作。', 'Could not delete history. Try deleting again.'),
    policy: tr('隐私设置未保存，原记录未更改。请在设置中重试。', 'Privacy setting was not saved. Existing records are unchanged. Retry in Settings.'),
  };
  const message = state.issue && [messages[state.issue], state.pending?.size && state.issue !== 'save' && state.issue !== 'read' && messages.save, state.reason].filter(Boolean).join(' ');
  return {
    history: state.records, historyPaused: state.paused, metadataOnly: state.metadataOnly,
    historyError: message,
    historyUnreadable: state.issue === 'read', canRetryHistory: state.issue === 'read' || state.issue === 'legacy' || Boolean(state.pending?.size),
    addHistory, clearHistory, removeHistory, retryHistory, setMetadataOnly, setHistoryPaused,
  };
}
