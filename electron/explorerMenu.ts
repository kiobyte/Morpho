import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const FILES_FLAG = '--files=';
const LIST_NAME = /^mutabo-files-[\d-]+\.txt$/;

/** The files Mutabo was started with: those named one by one, and those in the list that explorer-menu.cpp has written. */
export function filesToOpen(args: string[]): string[] {
  return args.flatMap((arg) => {
    if (!arg.startsWith(FILES_FLAG)) return !arg.startsWith('-') && path.isAbsolute(arg) && existsSync(arg) ? [arg] : [];
    const list = arg.slice(FILES_FLAG.length);
    if (!LIST_NAME.test(path.basename(list))) return []; // it is deleted
    try {
      const paths = readFileSync(list, 'utf16le').split('\n').filter(Boolean);
      rmSync(list, { force: true });
      return paths;
    } catch {
      return [];
    }
  });
}
