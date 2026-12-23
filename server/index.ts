import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMorphoServer } from './createApp.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = existsSync(path.resolve(__dirname, '..', 'package.json'))
  ? path.resolve(__dirname, '..')
  : path.resolve(__dirname, '..', '..');

const PORT = Number(process.env.PORT || 3847);

const handle = await startMorphoServer({
  projectRoot,
  port: PORT,
  serveDist: true,
});

console.log(`[MORPHO ENGINE] Listening on ${handle.url}`);
