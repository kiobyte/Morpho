/** What the tests of the finished program share: they start it with `--remote-debugging-port` and talk to its windows. */
import { execFileSync } from 'node:child_process';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(what, check, timeoutMs = 90_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(300)) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// Started from PowerShell 7, Windows PowerShell would look for its modules in the wrong place
const env = { ...process.env, PSModulePath: undefined };
export const powershell = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; ${script}`], { encoding: 'utf-8', env }).trim();

/**
 * Gives a function that runs a piece of script in a window. There `app` is what the page reaches the desktop through, and
 * `post` asks the engine for something.
 */
export async function reach(port, what, isIt) {
  const target = await until(what, async () => {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => []);
    return targets.find(({ type, url }) => type === 'page' && url.startsWith('http') && isIt(url));
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }));
  // Up to 2.2.0 the app had another name
  const app = 'window.mutaboDesktop ?? window.morphoDesktop';
  const post = `(url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then((r) => r.json())`;
  let last = 0;
  return (expression) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      socket.addEventListener('message', function answer({ data }) {
        const message = JSON.parse(data);
        if (message.id !== id) return;
        socket.removeEventListener('message', answer);
        const failure = message.error ?? message.result.exceptionDetails;
        if (failure) reject(new Error(`${expression}: ${JSON.stringify(failure)}`));
        else resolve(message.result.result.value);
      });
      const wrapped = `(async (app, post) => (${expression}))(${app}, ${post})`;
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: wrapped, awaitPromise: true, returnByValue: true } }));
    });
}

/** The same for the main window, once its page is there. */
export async function reachMain(port) {
  const run = await reach(port, 'the window', (url) => !url.includes('mode='));
  await until('the page', () => run(`Boolean(app && document.querySelector('nav'))`));
  return run;
}
