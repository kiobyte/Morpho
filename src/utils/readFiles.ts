import type { FormatDefinition, UploadedFileItem } from '../../shared/types';
import { tr } from '../i18n/lang';

/** A file the server has taken in, before anything is set for it. */
export type ReadFile = Omit<UploadedFileItem, 'options' | 'status' | 'progress'>;

export interface SkippedFile {
  name: string;
  reason: string;
}

/** The app hands over where files are; a browser has to upload them. */
export type Picked = { paths: string[] } | { files: File[] };

export interface ReadResult {
  files: ReadFile[];
  skipped: SkippedFile[];
}

/** The server takes at most 100 files per upload. */
const UPLOAD_BATCH = 50;

/** What the file dialog is limited to: one format, or several under one name. */
export type Only = Pick<FormatDefinition, 'label' | 'ext' | 'aliases'>;

/** Opens the system's file dialog; null if it was closed without choosing. */
export async function pickFiles(only?: Only): Promise<Picked | null> {
  const extensions = only && [only.ext, ...(only.aliases ?? [])];
  if (window.mutaboDesktop) {
    const paths = await window.mutaboDesktop.openFiles(extensions && [{ name: only!.label, extensions }]);
    return paths.length > 0 ? { paths } : null;
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = extensions?.map((e) => `.${e}`).join(',') ?? '';
    input.onchange = () => resolve(input.files?.length ? { files: Array.from(input.files) } : null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** Files that were dropped or pasted. In the app most of them have a path, so nothing has to be copied. */
export function fromFiles(files: File[]): Picked {
  const paths = window.mutaboDesktop ? files.map((f) => window.mutaboDesktop!.getPathForFile(f)).filter(Boolean) : [];
  return files.length > 0 && paths.length === files.length ? { paths } : { files };
}

async function post(url: string, init: RequestInit): Promise<ReadResult> {
  const res = await fetch(url, { method: 'POST', ...init });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || tr('没能读取文件', 'Could not read the files'));
  return { files: data.files, skipped: data.skipped ?? [] };
}

/** `onBatch` gets the files as they arrive, for long lists. */
export async function readFiles(picked: Picked, onBatch: (files: ReadFile[]) => void): Promise<ReadResult> {
  if ('paths' in picked) {
    const result = await post('/api/register-paths', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: picked.paths }) });
    onBatch(result.files);
    return result;
  }
  const total: ReadResult = { files: [], skipped: [] };
  for (let i = 0; i < picked.files.length; i += UPLOAD_BATCH) {
    const batch = picked.files.slice(i, i + UPLOAD_BATCH);
    const form = new FormData();
    batch.forEach((f) => form.append('files', f));
    try {
      const { files, skipped } = await post('/api/upload', { body: form });
      onBatch(files);
      total.files.push(...files);
      total.skipped.push(...skipped);
    } catch (err) {
      // One batch that fails must not take the others with it
      total.skipped.push(...batch.map((f) => ({ name: f.name, reason: err instanceof Error ? err.message : String(err) })));
    }
  }
  if (total.files.length === 0) throw new Error(total.skipped[0]?.reason);
  return total;
}
