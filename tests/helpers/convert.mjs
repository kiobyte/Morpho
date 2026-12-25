import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConversionManager } from '../../dist-server/server/engines/router.js';
import { sniffFileFormat } from '../../dist-server/server/registry/fileSniffer.js';

/** Runs files through the same steps as the app: recognize the format, register, convert. */
export async function createConverter(label) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), `morpho-${label}-`));
  const manager = new ConversionManager(path.join(work, 'temp'));
  await manager.init();
  let counter = 0;

  return {
    work,
    manager,
    /** `content` is the file's text or bytes, or the path of an existing file. */
    async convert(name, content, target, options = {}) {
      let file = content;
      if (Buffer.isBuffer(content) || !path.isAbsolute(content)) {
        const dir = path.join(work, `in-${++counter}`);
        await fs.mkdir(dir);
        file = path.join(dir, name);
        await fs.writeFile(file, content);
      }
      const detected = await sniffFileFormat(file, name);
      const upload = await manager.registerUpload(file, name, detected.formatId, '', detected.detection);
      const result = await manager.runConversion(upload.id, target, options);
      const outputPath = manager.outputs.get(result.jobId).outputPath;
      const bytes = await fs.readFile(outputPath);
      return { result, warnings: result.warnings ?? [], outputPath, bytes, text: bytes.toString('utf-8').replace(/^\uFEFF/, '') };
    },
    dispose: () => fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  };
}
