import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { ConversionCancelledError } from './cancellation.js';
import { withPdfDocument } from './pdfiumEngine.js';

export class DocumentTimeout extends Error {}
export class InvalidDocumentOutput extends Error {}

/** One deadline across retries. The Electron printer closes its view on abort. */
export async function withPrintDeadline<T>(
  print: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
  timeoutMs = 120_000
): Promise<T> {
  if (parent?.aborted) throw new ConversionCancelledError();
  const controller = new AbortController();
  const cancel = () => controller.abort(new ConversionCancelledError());
  parent?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new DocumentTimeout('打印 PDF 超时，请分段转换或检查浏览器')), timeoutMs);
  try {
    const stopped = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    const result = await Promise.race([print(controller.signal), stopped]);
    controller.signal.throwIfAborted();
    return result;
  } catch (err) {
    controller.signal.throwIfAborted();
    throw err;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', cancel);
  }
}

// Only for workers started in their own process group.
export function stopDocumentProcess(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    killer.once('error', () => child.kill());
    killer.once('close', (code) => { if (code !== 0) child.kill(); });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

/** Launch a separate process group. Do not leave a browser or soffice worker holding the job directory. */
export function runDocumentProcess(command: string, args: string[], label: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ConversionCancelledError());
    const windows = process.platform === 'win32';
    const child = spawn(command, args, { windowsHide: true, detached: !windows, stdio: 'ignore' });
    const finish = (error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve();
    };
    const stop = (error: Error) => {
      stopDocumentProcess(child);
      finish(error);
    };
    const cancel = () => stop(new ConversionCancelledError());
    const timer = setTimeout(() => stop(new DocumentTimeout(`${label} 转换超时，请分段转换或检查组件`)), timeoutMs);
    signal?.addEventListener('abort', cancel, { once: true });
    child.once('error', finish);
    child.once('close', (code) => finish(code === 0 ? undefined : new Error(`${label} 转换失败 (exit ${code})`)));
  });
}

/** A successful exit is not proof that anything was printed. Reopen before publishing. */
export async function checkPrintedPdf(file: string): Promise<number> {
  const bytes = await fs.readFile(file);
  if (bytes.subarray(0, 5).toString() === '%PDF-' && bytes.subarray(-1024).includes('%%EOF')) {
    try {
      return await withPdfDocument(bytes, (doc) => {
        if (!doc.pageCount) throw new Error('empty');
        for (let i = 0; i < doc.pageCount; i++) {
          const size = doc.getPageSize(i);
          if (!(size.width > 0 && size.height > 0)) throw new Error('invalid page');
        }
        return doc.pageCount;
      });
    } catch (cause) {
      throw new InvalidDocumentOutput('生成的 PDF 无法读取，请检查源文件或更换转换方式', { cause });
    }
  }
  throw new InvalidDocumentOutput('生成的 PDF 为空或不完整，请检查源文件或更换转换方式');
}
