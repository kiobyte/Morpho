import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export interface ExplorerInspectResult {
  ok: boolean;
  source: 'explorer' | 'desktop' | 'none';
  windowClass: string;
  /** Name of the program in front, such as WINWORD. */
  program?: string;
  folderPath: string;
  files: string[];
  totalSelected: number;
  hasFoldersOnly: boolean;
  /** Where the selected files are on the screen: left, top, width, height of one after the other, in pixels. */
  rects: number[];
  cursor: { x: number; y: number };
  error?: string;
  trouble?: HelperTrouble;
}

export interface KeysStateResult {
  ok: boolean;
  error?: string;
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

/** Programs with shortcuts of their own on the usual keys, Alt+Q above all: it opens the search in every one of them. */
const OFFICE = new Set(['winword', 'excel', 'powerpnt', 'outlook', 'olk', 'onenote', 'onenoteim', 'msaccess', 'mspub', 'visio', 'winproj']);

export function isOfficeProgram(name: string | undefined): boolean {
  return OFFICE.has((name ?? '').toLowerCase().replace(/\.exe$/, ''));
}

/** Why the helper has no answer: it is still getting ready, or this computer does not let it run. */
export type HelperTrouble = 'starting' | 'blocked';

class HelperError extends Error {
  constructor(message: string, readonly trouble: HelperTrouble) {
    super(message);
  }
}

/** Windows reports some refusals (group policy, S mode) by throwing here, and others with an "error" event. */
function startHelper(program: string, args: string[]): ChildProcessWithoutNullStreams {
  try {
    return spawn(program, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    throw new HelperError(`Explorer helper cannot run: ${err instanceof Error ? err.message : String(err)}`, 'blocked');
  }
}

/** Starting takes a second or two, and much longer on a computer that has just been switched on. After this it hangs. */
const START_LIMIT_MS = 90_000;

interface PendingReq {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: NodeJS.Timeout;
}

/**
 * Persistent resident STA Windows C# helper for sub-40ms
 * File Explorer & Desktop selection + UIA bounding rect + Win32 key-hold polling.
 */
export class WindowsExplorerBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private stdoutBuf = '';
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private disposed = false;

  /** `command` takes the place of the Windows helper in tests. */
  constructor(private readonly command?: { program: string; args: string[] }) {}

  private get usable(): boolean {
    return process.platform === 'win32' || this.command !== undefined;
  }

  private commandToRun(): { program: string; args: string[] } {
    if (this.command) return this.command;
    const unpackedDir = __dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    const program = path.join(unpackedDir, 'explorer-helper.exe');
    if (!existsSync(program)) throw new HelperError(`Explorer helper missing: ${program}`, 'blocked');
    return { program, args: [] };
  }

  /** Resolves once the helper answers. It may take a while, so callers that cannot wait have to set a limit of their own. */
  public start(): Promise<void> {
    if (!this.usable) return Promise.resolve();
    if (this.readyPromise && this.proc && !this.proc.killed) {
      return this.readyPromise;
    }

    this.disposed = false;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      const { program, args } = this.commandToRun();
      const child = startHelper(program, args);
      const startLimit = setTimeout(() => child.kill(), START_LIMIT_MS);
      startLimit.unref();

      this.proc = child;
      this.stdoutBuf = '';

      child.stdout.setEncoding('utf-8');
      child.stdout.on('data', (chunk: string) => {
        if (this.proc !== child) return;
        this.stdoutBuf += chunk;
        let idx = this.stdoutBuf.indexOf('\n');
        while (idx !== -1) {
          const line = this.stdoutBuf.slice(0, idx).trim();
          this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
          idx = this.stdoutBuf.indexOf('\n');
          if (!line) continue;

          try {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (msg.ready === true) {
              clearTimeout(startLimit);
              resolve();
              continue;
            }
            const id = typeof msg.id === 'number' ? msg.id : null;
            if (id !== null && this.pending.has(id)) {
              const req = this.pending.get(id)!;
              this.pending.delete(id);
              clearTimeout(req.timer);
              if (msg.ok !== true) req.reject(new Error(`Explorer helper: ${String(msg.error ?? 'invalid response')}`));
              else req.resolve(msg);
            }
          } catch {
            // The helper emits only JSON. A bad reply cannot safely be paired with a request.
            ended('Explorer helper returned malformed JSON');
            child.kill();
            return;
          }
        }
      });

      child.stderr.on('data', (d) => {
        const text = d.toString().trim();
        if (text) console.warn('[Mutabo ExplorerBridge stderr]', text);
      });

      const ended = (reason: string) => {
        clearTimeout(startLimit);
        reject(new HelperError(reason, 'blocked')); // no effect once it was ready
        if (this.proc !== child) return;
        this.giveUpPending();
        this.proc = null;
        this.readyPromise = null;
      };
      child.on('error', (err) => ended(`Explorer helper cannot run: ${err.message}`));
      child.on('exit', () => ended('Explorer helper exited during startup'));
      // It has ended before it read what it was sent; "exit" says so too
      child.stdin.on('error', () => {});
    });

    return this.readyPromise;
  }

  private giveUpPending(): void {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(new Error('Explorer helper terminated'));
    }
    this.pending.clear();
  }

  private async send<T>(payload: Record<string, unknown>, timeoutMs = 2500): Promise<T> {
    if (this.disposed) throw new Error('Explorer bridge disposed');
    let limit: NodeJS.Timeout | undefined;
    const tooLong = new Promise<never>((_resolve, reject) => {
      limit = setTimeout(() => reject(new HelperError('Explorer helper is still starting', 'starting')), timeoutMs);
    });
    await Promise.race([this.start(), tooLong]).finally(() => clearTimeout(limit));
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
    if (!this.usable) {
      return {
        ok: false,
        source: 'none',
        windowClass: '',
        folderPath: '',
        files: [],
        totalSelected: 0,
        hasFoldersOnly: false,
        rects: [],
        cursor: { x: 0, y: 0 },
        error: 'Explorer quick convert is currently supported on Windows.',
      };
    }

    try {
      const result = await this.send<ExplorerInspectResult>({ cmd: 'inspect' }, 2500);
      if (!['explorer', 'desktop', 'none'].includes(result.source) || !Array.isArray(result.files) ||
          result.files.some(file => typeof file !== 'string' || !file) || !Array.isArray(result.rects) ||
          result.rects.length % 4 || result.rects.some(n => !Number.isFinite(n))) {
        throw new Error('Invalid Explorer selection');
      }
      return result;
    } catch (err) {
      return {
        ok: false,
        source: 'none',
        windowClass: '',
        folderPath: '',
        files: [],
        totalSelected: 0,
        hasFoldersOnly: false,
        rects: [],
        cursor: { x: 0, y: 0 },
        error: err instanceof Error ? err.message : 'Inspect failed',
        trouble: err instanceof HelperError ? err.trouble : undefined,
      };
    }
  }

  public async getKeysState(vkeys: number[]): Promise<KeysStateResult> {
    if (!this.usable || vkeys.length === 0) {
      return { ok: true, down: [], anyDown: false, allDown: false };
    }
    try {
      const state = await this.send<KeysStateResult>({ cmd: 'keys-state', vkeys }, 400);
      if (!Array.isArray(state.down) || state.down.some(key => !vkeys.includes(key))) throw new Error('Invalid keyboard state');
      return state;
    } catch (err) {
      return { ok: false, down: [], anyDown: false, allDown: false, error: err instanceof Error ? err.message : 'Keyboard state unavailable' };
    }
  }

  /** Types a shortcut for the program in front. */
  public async typeKeys(vkeys: number[]): Promise<void> {
    if (this.usable && vkeys.length > 0) await this.send({ cmd: 'type', vkeys }, 1000);
  }

  public dispose(): void {
    this.disposed = true;
    this.giveUpPending();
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
