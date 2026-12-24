import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export interface ExplorerAnchorRect {
  left: number;
  top: number;
  width: number;
  height: number;
  source: 'uia';
}

export interface ExplorerInspectResult {
  ok: boolean;
  source: 'explorer' | 'desktop' | 'none';
  windowClass: string;
  folderPath: string;
  files: string[];
  totalSelected: number;
  hasFoldersOnly: boolean;
  anchor: ExplorerAnchorRect | null;
  cursor: { x: number; y: number };
  error?: string;
}

export interface KeysStateResult {
  ok: boolean;
  down: number[];
  anyDown: boolean;
  allDown: boolean;
}

const VK_MAP: Record<string, number> = {
  ALT: 0x12,
  OPTION: 0x12,
  CONTROL: 0x11,
  CTRL: 0x11,
  COMMANDORCONTROL: 0x11,
  CMDORCTRL: 0x11,
  SHIFT: 0x10,
  SUPER: 0x5b,
  META: 0x5b,
  SPACE: 0x20,
  TAB: 0x09,
  RETURN: 0x0d,
  ENTER: 0x0d,
  ESCAPE: 0x1b,
  ESC: 0x1b,
  BACKSPACE: 0x08,
  DELETE: 0x2e,
  INSERT: 0x2d,
  HOME: 0x24,
  END: 0x23,
  PAGEUP: 0x21,
  PAGEDOWN: 0x22,
  UP: 0x26,
  DOWN: 0x28,
  LEFT: 0x25,
  RIGHT: 0x27,
  '`': 0xc0,
  '-': 0xbd,
  '=': 0xbb,
  '[': 0xdb,
  ']': 0xdd,
  '\\': 0xdc,
  ';': 0xba,
  "'": 0xde,
  ',': 0xbc,
  '.': 0xbe,
  '/': 0xbf,
};

/**
 * Convert an Electron accelerator string (e.g. "Alt+Q", "Ctrl+Shift+M") into Win32 Virtual-Key codes.
 */
export function acceleratorToVKeys(accelerator: string): number[] {
  const parts = accelerator
    .split('+')
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);

  const vkeys: number[] = [];
  for (const part of parts) {
    if (VK_MAP[part] !== undefined) {
      vkeys.push(VK_MAP[part]);
      continue;
    }
    if (/^[A-Z0-9]$/.test(part)) {
      vkeys.push(part.charCodeAt(0));
      continue;
    }
    const fMatch = /^F(\d{1,2})$/.exec(part);
    if (fMatch) {
      const n = Number(fMatch[1]);
      if (n >= 1 && n <= 24) vkeys.push(0x6f + n);
    }
  }
  return Array.from(new Set(vkeys));
}

interface PendingReq {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: NodeJS.Timeout;
}

/**
 * Persistent resident STA Windows PowerShell/C# helper for sub-40ms
 * File Explorer & Desktop selection + UIA bounding rect + Win32 key-hold polling.
 */
export class WindowsExplorerBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private stdoutBuf = '';
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private disposed = false;

  private resolveHelperScript(): string {
    const unpackedDir = __dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    const candidates = [
      path.join(unpackedDir, 'explorer-helper.ps1'),
      path.join(__dirname, 'explorer-helper.ps1'),
      path.resolve(__dirname, '..', 'electron', 'explorer-helper.ps1'),
    ];
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
    return candidates[0];
  }

  public start(): Promise<void> {
    if (process.platform !== 'win32') return Promise.resolve();
    if (this.readyPromise && this.proc && !this.proc.killed) {
      return this.readyPromise;
    }

    this.disposed = false;
    const scriptPath = this.resolveHelperScript();
    if (!existsSync(scriptPath)) {
      return Promise.reject(new Error(`Explorer helper script missing: ${scriptPath}`));
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const bootTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Explorer helper startup timed out'));
        }
      }, 10000);

      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
        ],
        {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        }
      );

      this.proc = child;
      this.stdoutBuf = '';

      child.stdout.setEncoding('utf-8');
      child.stdout.on('data', (chunk: string) => {
        this.stdoutBuf += chunk;
        let idx = this.stdoutBuf.indexOf('\n');
        while (idx !== -1) {
          const line = this.stdoutBuf.slice(0, idx).trim();
          this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
          idx = this.stdoutBuf.indexOf('\n');
          if (!line) continue;

          try {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (msg.ready === true && !settled) {
              settled = true;
              clearTimeout(bootTimer);
              resolve();
              continue;
            }
            const id = typeof msg.id === 'number' ? msg.id : null;
            if (id !== null && this.pending.has(id)) {
              const req = this.pending.get(id)!;
              this.pending.delete(id);
              clearTimeout(req.timer);
              req.resolve(msg);
            }
          } catch {
            // Ignore non-JSON noise
          }
        }
      });

      child.stderr.on('data', (d) => {
        const text = d.toString().trim();
        if (text) console.warn('[Morpho ExplorerBridge stderr]', text);
      });

      child.on('exit', () => {
        clearTimeout(bootTimer);
        if (!settled) {
          settled = true;
          reject(new Error('Explorer helper exited during startup'));
        }
        for (const [, req] of this.pending) {
          clearTimeout(req.timer);
          req.reject(new Error('Explorer helper terminated'));
        }
        this.pending.clear();
        if (this.proc === child) {
          this.proc = null;
          this.readyPromise = null;
        }
      });
    });

    return this.readyPromise;
  }

  private async send<T>(payload: Record<string, unknown>, timeoutMs = 2500): Promise<T> {
    if (this.disposed) throw new Error('Explorer bridge disposed');
    await this.start();
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) {
      throw new Error('Explorer helper not running');
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Explorer helper timeout for cmd=${String(payload.cmd)}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });

      try {
        this.proc!.stdin.write(JSON.stringify({ ...payload, id }) + '\n', 'utf-8');
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  public async inspectSelection(): Promise<ExplorerInspectResult> {
    if (process.platform !== 'win32') {
      return {
        ok: false,
        source: 'none',
        windowClass: '',
        folderPath: '',
        files: [],
        totalSelected: 0,
        hasFoldersOnly: false,
        anchor: null,
        cursor: { x: 0, y: 0 },
        error: 'Explorer quick convert is currently supported on Windows.',
      };
    }

    try {
      return await this.send<ExplorerInspectResult>({ cmd: 'inspect' }, 2500);
    } catch (err) {
      return {
        ok: false,
        source: 'none',
        windowClass: '',
        folderPath: '',
        files: [],
        totalSelected: 0,
        hasFoldersOnly: false,
        anchor: null,
        cursor: { x: 0, y: 0 },
        error: err instanceof Error ? err.message : 'Inspect failed',
      };
    }
  }

  public async getKeysState(vkeys: number[]): Promise<KeysStateResult> {
    if (process.platform !== 'win32' || vkeys.length === 0) {
      return { ok: true, down: [], anyDown: false, allDown: false };
    }
    try {
      return await this.send<KeysStateResult>({ cmd: 'keys-state', vkeys }, 400);
    } catch {
      return { ok: false, down: [], anyDown: false, allDown: false };
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.write(JSON.stringify({ id: 0, cmd: 'exit' }) + '\n');
      } catch {}
      const p = this.proc;
      setTimeout(() => {
        if (!p.killed) {
          try {
            p.kill();
          } catch {}
        }
      }, 300);
    }
    this.proc = null;
    this.readyPromise = null;
  }
}
