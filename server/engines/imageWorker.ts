import { configureFfmpegDirectories } from './ffmpegLocator.js';
import { convertImage } from './imageEngine.js';
import type { ImageJobMessage, ImageJobRequest } from './imageJob.js';

/** Runs one image conversion in a process of its own; see imageJob.ts. */
const send = (message: ImageJobMessage): Promise<void> =>
  new Promise((resolve) => process.send!(message, undefined, {}, () => resolve()));

// The app is gone and nobody waits for the result; a regular exit would first finish the encoding
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));

process.once('message', async (request: ImageJobRequest) => {
  configureFfmpegDirectories({ managedDir: request.managedBinDir });
  try {
    const { inputPath, sourceFormat, targetFormat, outputPath, options, tempDir } = request;
    const result = await convertImage(inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, (percent, message) => {
      void send({ type: 'progress', percent, message });
    });
    await send({ type: 'done', result });
  } catch (err) {
    await send({ type: 'failed', error: err instanceof Error ? err.message : String(err) });
  }
  process.exit(0);
});

void send({ type: 'ready' });
