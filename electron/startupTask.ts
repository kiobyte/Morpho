import { execFile } from 'node:child_process';
import path from 'node:path';

/**
 * Opening at login for the version from the Microsoft Store. Windows keeps what an app from the Store writes to the registry to
 * that app, so the usual entry would never be found. The package has a startup task for this instead.
 */
export interface StartupTaskState {
  on: boolean;
  /** Turned off in the settings of Windows or by an administrator: only there it can be turned on again. */
  locked: boolean;
}

/** Reads what startup-task.ps1 prints; null if that is no state of a startup task. */
export function parseStartupState(output: string): StartupTaskState | null {
  switch (output.trim()) {
    case 'Enabled':
      return { on: true, locked: false };
    case 'EnabledByPolicy':
      return { on: true, locked: true };
    case 'Disabled':
      return { on: false, locked: false };
    case 'DisabledByUser':
    case 'DisabledByPolicy':
      return { on: false, locked: true };
    default:
      return null;
  }
}

export function startupTask(scriptPath: string, mode: 'read' | 'on' | 'off'): Promise<StartupTaskState | null> {
  // By its full path: a program of the same name elsewhere must not get to run
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Mode', mode];
  return new Promise((resolve) => {
    execFile(powershell, args, { windowsHide: true, timeout: 15_000 }, (err, stdout, stderr) => {
      if (err) console.warn('[Mutabo] The startup task could not be reached:', stderr || err.message);
      resolve(err ? null : parseStartupState(stdout));
    });
  });
}
