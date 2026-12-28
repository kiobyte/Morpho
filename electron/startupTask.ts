import { execFile } from 'node:child_process';

/**
 * Opening at login for the version from the Microsoft Store. Windows keeps what an app from the Store writes to the registry to
 * that app, so the usual entry would never be found. The package has a startup task for this instead.
 */
export interface StartupTaskState {
  on: boolean;
  /** Turned off in the settings of Windows or by an administrator: only there it can be turned on again. */
  locked: boolean;
}

/** Reads what startup-task.exe prints; null if that is no state of a startup task. */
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

export function startupTask(program: string, mode: 'read' | 'on' | 'off'): Promise<StartupTaskState> {
  return new Promise((resolve, reject) => {
    execFile(program, [mode], { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      if (err) return reject(err);
      const state = parseStartupState(stdout);
      if (!state) return reject(new Error('Windows returned an unknown startup task state'));
      if (mode !== 'read' && state.on !== (mode === 'on')) {
        return reject(new Error('Windows did not apply the startup setting'));
      }
      resolve(state);
    });
  });
}
