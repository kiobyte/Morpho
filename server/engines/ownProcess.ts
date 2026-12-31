import { withPrintDeadline } from './documentProcess.js';
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nanoid } from 'nanoid';
import type { ConversionOptions } from '../../shared/types.js';
import { usesImageProgram } from '../../shared/conversionTools.js';
import { documentPrinter } from './docEngine.js';
import { getManagedBinDir } from './ffmpegLocator.js';
import { ConversionCancelledError } from './mediaEngine.js';

/** What a conversion needs to know, whichever process it runs in. */
export interface EngineJob {
  engine: 'image' | 'data';
  inputPath: string;
  sourceFormat: string;
  targetFormat: string;
  outputPath: string;
  options: ConversionOptions;
  tempDir: string;
  /** The name the user knows the file by. */
  documentName?: string;
}

export type WorkerRequest =
  | { type: 'start'; job: EngineJob; managedBinDir: string; canPrint: boolean }
  | { type: 'printed'; id: number; error?: PlainError }
  | { type: 'cancel' };

export type WorkerMessage<Result = unknown> =
  | { type: 'ready' }
  | { type: 'progress'; percent: number; message: string }
  | { type: 'print'; id: number; pageUrl: string; outputPath: string; tagged?: boolean }
  | { type: 'done'; result: Result }
  | { type: 'failed'; error: PlainError };

/** An error loses its class and its code on the way between two processes. */
export interface PlainError {
  message: string;
  code?: string;
}

export const toPlainError = (err: unknown): PlainError =>
  err instanceof Error ? { message: err.message, code: (err as NodeJS.ErrnoException).code } : { message: String(err) };

export const fromPlainError = ({ message, code }: PlainError): Error => Object.assign(new Error(message), code ? { code } : {});

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'engineWorker.js');
/** Programs that the worker has started itself get this long to be ended. */
const CANCEL_GRACE_MS = 400;

/** A busy worker notices a little late that the app has ended. */
const workers = new Set<ChildProcess>();
process.once('exit', () => {
  for (const worker of workers) worker.kill('SIGKILL');
});

/** Node would stop at a quarter of the memory, although nothing else in this process needs any. */
const heapLimitMb = (): number => Math.max(2048, Math.min(8192, Math.round((os.totalmem() / 1024 / 1024) * 0.6)));

function start<Result>(
  job: EngineJob,
  crashed: (reason: string | number | null) => string,
  onProgress: ((percent: number, message: string) => void) | undefined,
  signal: AbortSignal | undefined
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const print = documentPrinter();
    const child = fork(WORKER_PATH, [String(process.pid)], {
      execArgv: [`--max-old-space-size=${heapLimitMb()}`],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, // inside the desktop app, process.execPath is Electron
    });
    workers.add(child);
    let started = false;
    let settled = false;
    let outcome: Extract<WorkerMessage<Result>, { type: 'done' | 'failed' }> | undefined;
    let failure: Error | undefined;
    let grace: NodeJS.Timeout | undefined;
    const send = (message: WorkerRequest): void => {
      if (child.connected) child.send(message, (error) => {
        if (error && !signal?.aborted && !outcome) {
          failure = error;
          child.kill('SIGKILL');
        }
      });
    };
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      finish();
    };
    const onAbort = (): void => {
      // A native encoder inside this process cannot read a cancellation message while it is busy.
      // Only jobs that could have launched another program need time to stop it first.
      if (!started || (job.engine === 'image' && !usesImageProgram(job.sourceFormat, job.targetFormat))) {
        child.kill('SIGKILL');
        return;
      }
      send({ type: 'cancel' });
      grace = setTimeout(() => child.kill('SIGKILL'), CANCEL_GRACE_MS);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();

    child.on('message', (message: WorkerMessage<Result>) => {
      switch (message.type) {
        case 'ready':
          if (signal?.aborted) break;
          started = true;
          send({ type: 'start', job, managedBinDir: getManagedBinDir(), canPrint: Boolean(print) });
          break;
        case 'progress':
          onProgress?.(message.percent, message.message);
          break;
        case 'print':
          // Only the process with the windows can print
          withPrintDeadline((stop) => print!(message.pageUrl, message.outputPath, stop, message.tagged), signal).then(
            () => send({ type: 'printed', id: message.id }),
            (err) => send({ type: 'printed', id: message.id, error: toPlainError(err) })
          );
          break;
        case 'done':
        case 'failed':
          outcome = message;
          break;
      }
    });
    child.on('error', (err) => {
      failure = err;
      if (child.pid === undefined) {
        workers.delete(child);
        settle(() => reject(signal?.aborted ? new ConversionCancelledError() : err));
      }
    });
    // IPC may deliver a result before the OS releases the files. Wait for both before removing the directory.
    child.on('close', (code, exitSignal) => {
      clearTimeout(grace);
      workers.delete(child);
      settle(() => {
        if (failure) reject(failure);
        else if (signal?.aborted) reject(new ConversionCancelledError());
        else if (outcome?.type === 'failed') reject(fromPlainError(outcome.error));
        else if (code === 0 && outcome?.type === 'done') resolve(outcome.result);
        else reject(new Error(crashed(exitSignal ?? code)));
      });
    });
  });
}

/**
 * Runs a conversion in a process of its own: the app stays usable meanwhile, cancelling ends the work at once, and when
 * the memory runs out, only this conversion is lost. A failed launch must never move heavy work back into the app.
 */
export async function runInOwnProcess<Result>(
  job: EngineJob,
  crashed: (reason: string | number | null) => string,
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal
): Promise<Result> {
  const tempDir = path.join(job.tempDir, `${job.engine}-${nanoid(8)}`);
  await fs.mkdir(tempDir, { recursive: true });
  try {
    // Cancellation during setup predates the abort listener in start(). Do not launch an orphan job.
    if (signal?.aborted) throw new ConversionCancelledError();
    return await start<Result>({ ...job, tempDir }, crashed, onProgress, signal);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
