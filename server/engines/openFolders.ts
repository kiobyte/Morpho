import fs from 'node:fs/promises';
import path from 'node:path';
import type { SkippedFile } from '../../shared/skippedFiles.js';

const MAX_FILES = 5000;
const CLUTTER = /^(thumbs\.db|desktop\.ini|\.ds_store|ehthumbs\.db|~\$.*)$/i;
const byName = new Intl.Collator('zh', { numeric: true }).compare;

/** Puts the files of a folder, and of the folders in it, in its place. Links and hidden files are left alone. */
export async function openFolders(given: string[]): Promise<{ paths: string[]; skipped: SkippedFile[] }> {
  const paths: string[] = [];
  const skipped: SkippedFile[] = [];
  /** Tells whether all of it was read. */
  const walk = async (root: string): Promise<boolean> => {
    const pending = [root];
    while (pending.length) {
      const dir = pending.pop()!;
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
      if (!entries) {
        skipped.push({ name: path.relative(root, dir) || path.basename(root), reason: '文件夹打不开' });
        continue;
      }
      const folders: string[] = [];
      for (const entry of entries.sort((a, b) => byName(a.name, b.name))) {
        if (entry.name.startsWith('.') || CLUTTER.test(entry.name)) continue;
        const at = path.join(dir, entry.name);
        if (entry.isFile()) {
          if (paths.length >= MAX_FILES) return false;
          paths.push(at);
        } else if (entry.isDirectory()) folders.push(at);
      }
      // Visit files first, then descend in natural order without a nesting limit.
      for (let i = folders.length - 1; i >= 0; i--) pending.push(folders[i]);
    }
    return true;
  };
  for (const one of given) {
    const isFolder = await fs.stat(one).then((st) => st.isDirectory(), () => false);
    if (!isFolder) {
      paths.push(one);
      continue;
    }
    if (!(await walk(one))) skipped.push({ name: path.basename(one), reason: `文件太多，只加了前 ${MAX_FILES} 个` });
  }
  return { paths, skipped };
}
