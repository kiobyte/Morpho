import fs from 'node:fs/promises';
import path from 'node:path';
import type { SkippedFile } from '../../shared/skippedFiles.js';

const MAX_FILES = 5000;
const MAX_DEPTH = 12;
const CLUTTER = /^(thumbs\.db|desktop\.ini|\.ds_store|ehthumbs\.db|~\$.*)$/i;
const byName = new Intl.Collator('zh', { numeric: true }).compare;

/** Puts the files of a folder, and of the folders in it, in its place. Links and hidden files are left alone. */
export async function openFolders(given: string[]): Promise<{ paths: string[]; skipped: SkippedFile[] }> {
  const paths: string[] = [];
  const skipped: SkippedFile[] = [];
  /** Tells whether all of it was read. */
  const walk = async (dir: string, depth: number): Promise<boolean> => {
    const entries = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => !e.name.startsWith('.') && !CLUTTER.test(e.name));
    entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || byName(a.name, b.name));
    for (const entry of entries) {
      const at = path.join(dir, entry.name);
      if (entry.isFile()) {
        if (paths.length >= MAX_FILES) return false;
        paths.push(at);
      } else if (entry.isDirectory() && depth < MAX_DEPTH && !(await walk(at, depth + 1).catch(() => true))) return false;
    }
    return true;
  };
  for (const one of given) {
    const isFolder = await fs.stat(one).then((st) => st.isDirectory(), () => false);
    if (!isFolder) {
      paths.push(one);
      continue;
    }
    const name = path.basename(one);
    try {
      if (!(await walk(one, 0))) skipped.push({ name, reason: `文件太多，只加了前 ${MAX_FILES} 个` });
    } catch {
      skipped.push({ name, reason: '文件夹打不开' });
    }
  }
  return { paths, skipped };
}
