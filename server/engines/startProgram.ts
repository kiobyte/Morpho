import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

/** Like `spawn`, but every failure to start arrives as an "error" event. Windows calls a damaged program unknown, and `spawn` throws that. */
export function startProgram(command: string, args: string[], options: SpawnOptionsWithoutStdio = {}): ChildProcessWithoutNullStreams {
  try {
    return spawn(command, args, { windowsHide: true, ...options, shell: false });
  } catch (err) {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => false });
    process.nextTick(() => proc.emit('error', err));
    return proc as unknown as ChildProcessWithoutNullStreams;
  }
}

/** The first line FFmpeg or FFprobe says about itself; undefined when it does not work. */
export function versionOf(command: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    // Generous: right after signing in, a slow disk needs its time for a program of this size
    const proc = startProgram(command, ['-version'], { timeout: 30_000 });
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => resolve(undefined));
    proc.on('close', (code) => resolve(code === 0 ? /^ff(mpeg|probe) version.*$/m.exec(out)?.[0].trim() : undefined));
  });
}
