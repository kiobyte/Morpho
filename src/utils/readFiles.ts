import { describeSkipped, type SkippedFile } from '../../shared/skippedFiles';
import type { FormatDefinition, UploadedFileItem } from '../../shared/types';
import { tr } from '../i18n/lang';
import { reasonOf } from './reason';

/** A file the server has taken in, before anything is set for it. */
export type ReadFile = Omit<UploadedFileItem, 'options' | 'status' | 'progress'>;

/** The app hands over where files are; a browser has to upload them. */
export type Picked = { paths: string[]; mayBeFolders?: boolean } | { files: File[] };

export interface ReadResult {
  files: ReadFile[];
  skipped: SkippedFile[];
  /** What was not read any more, because the list it was for is gone. */
  rest?: Picked;
}

/** The list that files are read for. It is `gone` once it was emptied, unless that is taken back. */
export interface List {
  gone: boolean;
  /** What it would still have got. */
  unread?: Array<{ picked: Picked; target?: string }>;
}

/** Long lists are read in parts, a small one first, so that some files are there right away. The server takes at most 100 per upload. */
const FIRST_BATCH = 16;
const BATCH = 50;
/** If the rest will not take longer than this, it is not worth handing over what is there already. */
const SHORT_WAIT_MS = 500;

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
  return files.length > 0 && paths.length === files.length ? { paths, mayBeFolders: true } : { files };
}

/** `error` is set if nothing in the request could be used. */
async function post(url: string, init: RequestInit): Promise<ReadResult & { error?: string }> {
  const res = await fetch(url, { method: 'POST', ...init });
  const data = await res.json();
  if (!res.ok && !data.skipped) throw new Error(data.error || tr('没能读取文件', 'Could not read the files'));
  return { files: data.files ?? [], skipped: data.skipped ?? [], error: data.error };
}

const registerPaths = (paths: string[]) =>
  post('/api/register-paths', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }) });

const upload = (files: File[]) => {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));
  return post('/api/upload', { body: form });
};

/** Puts the files of a dropped folder in its place. */
async function openFolders(paths: string[]): Promise<{ paths: string[]; skipped: SkippedFile[] }> {
  const res = await fetch('/api/open-folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || tr('没能读取文件', 'Could not read the files'));
  return data;
}

/** `onBatch` gets the files in their order, those of a long list as they arrive. If the list they went to is emptied after that, the rest is left out. */
export async function readFiles(picked: Picked, onBatch: (files: ReadFile[]) => void, listNow: () => List = () => ({ gone: false })): Promise<ReadResult> {
  if ('files' in picked) {
    const { left, ...read } = await readInBatches(picked.files, (f) => f.name, upload, onBatch, listNow);
    return left ? { ...read, rest: { files: left } } : read;
  }
  const { paths, skipped } = picked.mayBeFolders ? await openFolders(picked.paths) : { paths: picked.paths, skipped: [] };
  const { left, ...read } = await readInBatches(paths, (p) => p.split(/[\\/]/).pop()!, registerPaths, onBatch, listNow);
  return left ? { ...read, rest: { paths: left } } : { files: read.files, skipped: [...skipped, ...read.skipped] };
}

async function readInBatches<T>(
  all: T[],
  nameOf: (one: T) => string,
  send: (batch: T[]) => ReturnType<typeof post>,
  onBatch: (files: ReadFile[]) => void,
  listNow: () => List
): Promise<ReadResult & { left?: T[] }> {
  const total: ReadResult = { files: [], skipped: [] };
  const started = performance.now();
  let handedOver = 0;
  let list: List | undefined;
  let inList = 0;
  let unusable: string | undefined;
  let failure: unknown;
  for (let read = 0; read < all.length; ) {
    const batch = all.slice(read, read + (read === 0 ? FIRST_BATCH : BATCH));
    try {
      const { files, skipped, error } = await send(batch);
      total.files.push(...files);
      total.skipped.push(...skipped);
      unusable ??= error;
    } catch (err) {
      // One batch that fails must not take the others with it
      failure ??= err;
      total.skipped.push(...batch.map((f) => ({ name: nameOf(f), reason: reasonOf(err, String(err)) })));
    }
    if (list?.gone) return { files: [], skipped: [], left: all.slice(inList) };
    read += batch.length;
    const wait = ((performance.now() - started) / read) * (all.length - read);
    const arrived = total.files.slice(handedOver);
    // The whole list is drawn anew each time. Waiting until it doubles keeps that to a few times, however long it gets
    if (arrived.length > 0 && (read === all.length || (wait > SHORT_WAIT_MS && arrived.length >= handedOver))) {
      list ??= listNow();
      onBatch(arrived);
      handedOver = total.files.length;
      inList = read;
    }
  }
  if (total.files.length === 0) throw failure ?? new Error(describeSkipped(total.skipped) ?? unusable);
  return total;
}
