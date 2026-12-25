import fs from 'node:fs/promises';
import { constants as fsConstants, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';

/** Copies a result into `destDir`, creating it if needed. Never replaces a file: a taken name becomes "name (1).ext". */
export async function copyWithoutOverwrite(srcPath: string, destDir: string, fileName: string): Promise<string> {
  const root = path.resolve(destDir);
  await fs.mkdir(root, { recursive: true });
  const safeName = path.basename(fileName.replace(/\0/g, '').trim()) || 'morpho-output';
  const ext = safeName.toLowerCase().endsWith('.tar.gz') ? '.tar.gz' : path.extname(safeName);
  const stem = safeName.slice(0, safeName.length - ext.length) || 'morpho-output';

  for (let counter = 0; ; counter++) {
    const candidate = path.resolve(root, counter === 0 ? safeName : `${stem} (${counter})${ext}`);
    if (path.dirname(candidate) !== root) throw new Error('非法的目标写入路径');
    try {
      // Exclusive creation: two conversions finishing together must not pick the same free name
      await fs.copyFile(srcPath, candidate, fsConstants.COPYFILE_EXCL);
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/**
 * A list kept as a JSON file. With a `label` the content belongs to the user: whatever cannot be understood is backed up
 * before anything is written over it. Without one the file is only a cache and simply starts afresh.
 */
export class JsonListFile {
  /** Tells the user what happened to a damaged file; undefined when all is well. */
  notice?: string;
  private unsavedProblem?: string;
  private closed = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    readonly filePath: string,
    private readonly label?: string
  ) {}

  async load(): Promise<unknown[]> {
    try {
      const parsed: unknown = JSON.parse((await fs.readFile(this.filePath, 'utf-8')).replace(/^\uFEFF/, ''));
      if (Array.isArray(parsed)) return parsed;
      await this.setAside('内容损坏');
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== 'ENOENT') await this.setAside(err instanceof SyntaxError ? '内容损坏' : '无法读取');
    }
    return [];
  }

  /** Backs up the current file because (part of) its content will be missing from the next save. */
  async setAside(problem: string): Promise<void> {
    if (!this.label) return;
    // One backup per damaged version, however often the app is started
    const stamp = await fs.stat(this.filePath).then((st) => Math.floor(st.mtimeMs), () => Date.now());
    const backup = `${this.filePath}.broken-${stamp}`;
    try {
      await fs.copyFile(this.filePath, backup, fsConstants.COPYFILE_EXCL).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
      });
      this.unsavedProblem = undefined;
      this.notice = `${this.label}${problem}，原文件已备份为 ${backup}`;
    } catch {
      this.unsavedProblem = problem;
      this.notice = `${this.label}${problem}，而且无法备份；为避免丢失原有内容，暂时不能保存新的更改（${this.filePath}）`;
    }
  }

  async save(list: unknown[]): Promise<void> {
    const snapshot = JSON.stringify(list, null, this.label ? 2 : undefined);
    const write = this.queue.then(async () => {
      if (this.unsavedProblem) {
        await this.setAside(this.unsavedProblem);
        if (this.unsavedProblem) throw new Error(this.notice);
      }
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${nanoid(6)}.tmp`;
      try {
        await fs.writeFile(tmp, snapshot, 'utf-8');
        if (this.closed) await fs.rm(tmp, { force: true });
        else await fs.rename(tmp, this.filePath);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    });
    this.queue = write.catch(() => {}); // one failed save must not block all later ones
    await write;
  }

  /** Final save during shutdown, when there is no time left to wait; saves still under way are dropped. */
  saveSync(list: unknown[]): void {
    this.closed = true;
    if (this.unsavedProblem) return;
    try {
      const tmp = `${this.filePath}.${nanoid(6)}.tmp`;
      writeFileSync(tmp, JSON.stringify(list), 'utf-8');
      renameSync(tmp, this.filePath);
    } catch {}
  }
}
