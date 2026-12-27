import fs from 'node:fs/promises';
import type { ConversionOptions } from '../../shared/types.js';
import { convertData, type DataConvertResult } from './dataEngine.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { runInOwnProcess } from './ownProcess.js';

/** Smaller tables are done before a process has even started. Workbooks are packed and hold about eight times as much. */
const LONG_JOB_BYTES = 1024 * 1024;
const PACKED_LONG_JOB_BYTES = 128 * 1024;
/** From here on a table can take gigabytes of memory, so only one of them is converted at a time. */
const HUGE_JOB_BYTES = 24 * 1024 * 1024;

let hugeJobs: Promise<void> = Promise.resolve();

async function inTurn<Result>(signal: AbortSignal | undefined, run: () => Promise<Result>): Promise<Result> {
  const before = hugeJobs;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  hugeJobs = before.then(() => finished);
  try {
    await new Promise<void>((resolve, reject) => {
      void before.then(resolve);
      signal?.addEventListener('abort', () => reject(new ConversionCancelledError()), { once: true });
    });
    return await run();
  } finally {
    finish();
  }
}

/** Converts a table. Reading and writing one takes all of a process, so the large ones get one of their own. */
export async function runDataJob(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal,
  documentName?: string
): Promise<DataConvertResult> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const { size } = await fs.stat(inputPath);
  const isPacked = sourceFormat === 'xlsx';
  if (size > (isPacked ? PACKED_LONG_JOB_BYTES : LONG_JOB_BYTES)) {
    const run = () =>
      runInOwnProcess<DataConvertResult>(
        { engine: 'data', inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, documentName },
        () => '这份表格太大，内存不够，没有转换成。可以把它分成几份再转',
        onProgress,
        signal
      );
    const result = await (size * (isPacked ? LONG_JOB_BYTES / PACKED_LONG_JOB_BYTES : 1) > HUGE_JOB_BYTES ? inTurn(signal, run) : run());
    if (result) return result;
  }
  return convertData(inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, onProgress, signal, documentName);
}
