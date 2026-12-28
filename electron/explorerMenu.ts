import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const FLAG = '--selection=';
const TOKEN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAX_BYTES = 16 * 1024 * 1024;
const LIFETIME = 5 * 60_000;

// explorer-menu.cpp creates an exclusive file here. The command line carries only its one-time ID.
function inbox(profile: string): string {
  const folder = path.join(profile, 'ExplorerInbox');
  if (!lstatSync(folder).isDirectory() || realpathSync(folder) !== path.join(realpathSync(profile), 'ExplorerInbox')) {
    throw new Error('Invalid Explorer inbox');
  }
  return folder;
}

function takeList(folder: string, id: string, expiredOnly = false): string[] {
  if (!TOKEN.test(id)) throw new Error('Invalid Explorer selection ID');
  const file = path.join(folder, id + '.lst');
  const meta = lstatSync(file);
  if (!meta.isFile() || meta.nlink !== 1 || meta.size > MAX_BYTES || meta.size % 2 !== 0) throw new Error('Invalid Explorer selection file');
  const expired = Date.now() - meta.mtimeMs > LIFETIME;
  if (expiredOnly && !expired) return [];
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const same = (st: typeof meta) => st.isFile() && st.nlink === 1 && st.ino === meta.ino && st.dev === meta.dev && st.size === meta.size;
  let paths: string[];
  try {
    if (!same(fstatSync(fd))) throw new Error('Explorer selection changed');
    const buffer = Buffer.alloc(meta.size);
    let pos = 0;
    while (pos < buffer.length) {
      const n = readSync(fd, buffer, pos, buffer.length - pos, pos);
      if (!n) throw new Error('Incomplete Explorer selection');
      pos += n;
    }
    const lines = buffer.toString('utf16le').split('\n');
    if (lines.shift() !== 'Mutabo/1 ' + id || lines.pop() !== '' || !lines.length ||
        lines.some((name) => !path.isAbsolute(name) || /[\0\r]/.test(name) || name.length > 32767)) {
      throw new Error('Invalid Explorer selection contents');
    }
    paths = lines;
  } finally {
    closeSync(fd);
  }
  if (!same(lstatSync(file))) throw new Error('Explorer selection changed');
  unlinkSync(file);
  if (expiredOnly) return [];
  if (expired) throw new Error('Expired Explorer selection');
  if (paths.some((name) => !statSync(name).isFile())) throw new Error('Invalid file in Explorer selection');
  return paths;
}

/** Only reap old, correctly framed lists from this application's private inbox. */
export function clearExpiredSelections(profile: string): void {
  if (!lstatSync(path.join(profile, 'ExplorerInbox'), { throwIfNoEntry: false })) return;
  const folder = inbox(profile);
  const failures: unknown[] = [];
  for (const name of readdirSync(folder)) {
    if (!name.endsWith('.lst') || !TOKEN.test(name.slice(0, -4))) continue;
    try {
      takeList(folder, name.slice(0, -4), true);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, `Could not check ${failures.length} Explorer selections`);
}

export function filesToOpen(args: string[], profile?: string): string[] {
  return args.flatMap((arg) => {
    if (profile && arg.startsWith(FLAG)) return takeList(inbox(profile), arg.slice(FLAG.length));
    return path.isAbsolute(arg) && statSync(arg, { throwIfNoEntry: false })?.isFile() ? [arg] : [];
  });
}
