import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBin = require('electron');

const DEV_URL = 'http://127.0.0.1:5173';

function waitForVite(timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(DEV_URL, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error('Timed out waiting for Vite dev server'));
        } else {
          setTimeout(check, 250);
        }
      });
    };
    check();
  });
}

await waitForVite();
const proc = spawn(electronBin, ['.'], {
  cwd: path.resolve('.'),
  stdio: 'inherit',
  env: {
    ...process.env,
    MORPHO_DEV_URL: DEV_URL,
  },
});

proc.on('exit', (code) => process.exit(code ?? 0));
