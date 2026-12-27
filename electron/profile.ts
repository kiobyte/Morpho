import { lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** A second instance must never truncate or remove a pre-existing entry in the profile. */
export function probeProfile(folder: string): void {
  const file = path.join(folder, `${process.pid}.tmp`);
  try {
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    // Exclusive creation reports EEXIST even for directories. Include the actual obstruction in the diagnostic.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`EISDIR: the profile write path is a directory (${(error as Error).message})`, { cause: error });
    }
    throw error;
  }
  unlinkSync(file);
}
