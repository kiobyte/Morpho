import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A download whose exact content is known in advance, so it does not matter which mirror answers. */
export interface PinnedDownload {
  fileName: string;
  sha256: string;
  mirrors: string[];
}

/** Large files may take minutes on a slow line, so only silence counts as a failure. */
const STALL_TIMEOUT_MS = 45_000;

/** Saves the file only if its SHA-256 matches; every mirror is tried before giving up. */
export async function downloadPinned(
  file: PinnedDownload,
  destPath: string,
  onChunk?: (downloaded: number, total?: number) => void
): Promise<void> {
  const failures: string[] = [];
  for (const url of file.mirrors) {
    const stalled = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const restartTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(new Error('下载长时间没有响应')), STALL_TIMEOUT_MS);
    };
    restartTimer();
    try {
      const resp = await fetch(url, { redirect: 'follow', signal: stalled.signal });
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
      const total = Number(resp.headers.get('content-length') || 0) || undefined;
      const hash = createHash('sha256');
      let downloaded = 0;
      const body = Readable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream);
      body.on('data', (chunk: Buffer) => {
        restartTimer();
        hash.update(chunk);
        downloaded += chunk.length;
        onChunk?.(downloaded, total);
      });
      await pipeline(body, createWriteStream(destPath));
      if (hash.digest('hex') !== file.sha256) throw new Error('SHA-256 校验不匹配');
      return;
    } catch (err) {
      failures.push(`${new URL(url).hostname}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`无法下载 ${file.fileName}（${failures.join('；')}）`);
}
