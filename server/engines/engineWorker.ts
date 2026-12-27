import { Worker } from 'node:worker_threads';
import { configureDocumentPrinter } from './docEngine.js';
import { configureFfmpegDirectories } from './ffmpegLocator.js';
import { fromPlainError, toPlainError, type EngineJob, type PlainError, type WorkerMessage, type WorkerRequest } from './ownProcess.js';

/** Runs one conversion in a process of its own; see ownProcess.ts. */
const send = (message: WorkerMessage): Promise<void> =>
  new Promise((resolve) => process.send!(message, undefined, {}, () => resolve()));

// The app is gone and nobody waits for the result; a regular exit would first finish the encoding
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
// In the middle of a long calculation that message is not read. Another thread notices all the same
new Worker(
  `setInterval(() => {
    try {
      process.kill(${Number(process.argv[2])}, 0);
    } catch (err) {
      if (err.code === 'ESRCH') process.kill(process.pid, 'SIGKILL');
    }
  }, 2000);`,
  { eval: true }
).unref();

const cancelled = new AbortController();
const prints = new Map<number, (error?: PlainError) => void>();

/** The app prints with a window of its own, which only its main process has. */
function printInApp(pageUrl: string, outputPath: string, _signal?: AbortSignal, tagged?: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const id = prints.size;
    prints.set(id, (error) => (error ? reject(fromPlainError(error)) : resolve()));
    void send({ type: 'print', id, pageUrl, outputPath, tagged });
  });
}

async function run({ engine, inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, documentName }: EngineJob): Promise<unknown> {
  const onProgress = (percent: number, message: string) => void send({ type: 'progress', percent, message });
  if (engine === 'image') {
    const { convertImage } = await import('./imageEngine.js');
    return convertImage(inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, onProgress, cancelled.signal);
  }
  const { convertData } = await import('./dataEngine.js');
  return convertData(inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, onProgress, cancelled.signal, documentName);
}

process.on('message', async (request: WorkerRequest) => {
  if (request.type === 'cancel') return cancelled.abort();
  if (request.type === 'printed') return prints.get(request.id)?.(request.error);
  configureFfmpegDirectories({ managedDir: request.managedBinDir });
  if (request.canPrint) configureDocumentPrinter(printInApp);
  try {
    await send({ type: 'done', result: await run(request.job) });
  } catch (err) {
    await send({ type: 'failed', error: toPlainError(err) });
  }
  process.exit(0);
});

void send({ type: 'ready' });
