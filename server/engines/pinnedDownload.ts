import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A download whose exact content is known in advance, so it does not matter which mirror answers. */
export interface PinnedDownload {
  fileName: string;
  sha256: string;
  mirrors: string[];
}

export interface DownloadOptions {
  onChunk?: (downloaded: number, total?: number) => void;
  signal?: AbortSignal;
}

/** Large files may take minutes on a slow line, so only silence counts as a failure. */
const STALL_TIMEOUT_MS = 45_000;
/** Each time it goes on where the line broke. */
const ROUNDS = 3;

const plainFetch: typeof fetch = (...args) => fetch(...args);
let request = plainFetch;

/** The app passes the way its browser goes online, which knows the proxy that is set in Windows. */
export function configureDownloads(goOnline: typeof fetch = plainFetch): void {
  request = goOnline;
}

/** What is there of the file from an earlier attempt. */
async function readPart(filePath: string) {
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk);
      size += chunk.length;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return { hash, size };
}

async function downloadFrom(url: string, partPath: string, { onChunk, signal }: DownloadOptions): Promise<string> {
  const stalled = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(new Error('下载长时间没有响应')), STALL_TIMEOUT_MS);
  };
  restartTimer();
  try {
    let { hash, size } = await readPart(partPath);
    const resp = await request(url, {
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit', // the app's browser would keep the cookies of these sites
      signal: signal ? AbortSignal.any([stalled.signal, signal]) : stalled.signal,
      ...(size > 0 ? { headers: { Range: `bytes=${size}-` } } : {}),
    });
    if (resp.status === 416) return hash.digest('hex'); // nothing is missing any more
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const goesOn = resp.status === 206 && resp.headers.get('content-range')?.startsWith(`bytes ${size}-`);
    if (resp.status === 206 && !goesOn) throw new Error('HTTP 206');
    if (!goesOn) [hash, size] = [createHash('sha256'), 0];
    const length = Number(resp.headers.get('content-length') || 0);
    const total = length ? size + length : undefined;
    const body = Readable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream);
    body.on('data', (chunk: Buffer) => {
      restartTimer();
      hash.update(chunk);
      size += chunk.length;
      onChunk?.(size, total);
    });
    await pipeline(body, createWriteStream(partPath, { flags: goesOn ? 'a' : 'w' }));
    return hash.digest('hex');
  } catch (err) {
    throw stalled.signal.aborted ? stalled.signal.reason : err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Saves the file only if its SHA-256 matches; every mirror is tried before giving up. What has arrived when the line breaks
 * stays there as a `.part` file, and the next attempt goes on from it.
 */
export async function downloadPinned(file: PinnedDownload, destPath: string, options: DownloadOptions = {}): Promise<void> {
  // It has arrived before, but could not be put to use
  if ((await readPart(destPath)).hash.digest('hex') === file.sha256) return;
  const partPath = `${destPath}.part`;
  const failures = new Map<string, string>();
  let mirrors = file.mirrors;
  for (let round = 0; round < ROUNDS && mirrors.length > 0; round++) {
    const useful: string[] = [];
    for (const url of mirrors) {
      const before = await fs.stat(partPath).then((st) => st.size, () => 0);
      try {
        if ((await downloadFrom(url, partPath, options)) === file.sha256) return await fs.rename(partPath, destPath);
        await fs.rm(partPath, { force: true });
        throw new Error('SHA-256 校验不匹配');
      } catch (err) {
        if (options.signal?.aborted) throw err;
        failures.set(url, err instanceof Error ? err.message : String(err));
        const after = await fs.stat(partPath).then((st) => st.size, () => 0);
        // It got further, or what was there before has turned out to be damaged
        if (after > before || (before > 0 && after === 0)) useful.push(url);
      }
    }
    mirrors = useful;
  }
  throw new Error(`无法下载 ${file.fileName}（${[...failures].map(([url, reason]) => `${new URL(url).hostname}: ${reason}`).join('；')}）`);
}
