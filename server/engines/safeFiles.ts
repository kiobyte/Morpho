import fs from 'node:fs/promises';
import { constants as fsConstants, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { nanoid } from 'nanoid';

const inTheWay = (err: unknown) => ['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '');

/** fs.rm ignores maxRetries for individual files. Give a scanner time to release the file. */
export async function removeFileWhenFree(file: string): Promise<void> {
  for (let wait = 20; ; wait *= 2) {
    try {
      await fs.rm(file, { force: true });
      return;
    } catch (err) {
      if (!inTheWay(err) || wait > 80) throw err;
    }
    await sleep(wait);
  }
}

/** Windows lets nobody replace or move a file while a virus scanner, a backup or a search index has it open, which is soon over. */
export async function renameWhenFree(from: string, to: string, wanted?: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let wait = 20; ; wait *= 2) {
    // A different file may have taken either name while we were waiting. Only the caller knows what may be removed.
    if (wanted && !(await wanted())) return false;
    try {
      await fs.rename(from, to);
      return true;
    } catch (err) {
      if (!inTheWay(err) || wait > 640) throw err;
    }
    await sleep(wait);
  }
}

/** Reads a file that others may have open at the moment, as after a start of Windows, when everything is being scanned. */
async function readWhenFree(filePath: string): Promise<string> {
  for (let wait = 20; ; wait *= 2) {
    try {
      return await fs.readFile(filePath, 'utf-8');
    } catch (err) {
      if (!inTheWay(err) || wait > 1280) throw err;
    }
    await sleep(wait);
  }
}

/** Creates a file in `destDir`, which is made if needed. Never replaces one: a taken name becomes "name (1).ext". */
async function createWithoutOverwrite(destDir: string, fileName: string, create: (candidate: string) => Promise<void>): Promise<string> {
  const root = path.resolve(destDir);
  await fs.mkdir(root, { recursive: true });
  const safeName = path.basename(fileName.replace(/\0/g, '').trim()) || 'mutabo-output';
  const ext = safeName.toLowerCase().endsWith('.tar.gz') ? '.tar.gz' : path.extname(safeName);
  const stem = safeName.slice(0, safeName.length - ext.length) || 'mutabo-output';

  for (let counter = 0; ; counter++) {
    const candidate = path.resolve(root, counter === 0 ? safeName : `${stem} (${counter})${ext}`);
    if (path.dirname(candidate) !== root) throw new Error('非法的目标写入路径');
    try {
      // Exclusive creation: two conversions finishing together must not pick the same free name
      await create(candidate);
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/** Copying more than this takes long enough to be interrupted. */
const LARGE_FILE = 4 * 1024 * 1024;

/** Copies a result into `destDir`. It gets its name once it is complete, so that a sudden end leaves no half file that looks like a result. */
export async function copyWithoutOverwrite(srcPath: string, destDir: string, fileName: string): Promise<string> {
  if ((await fs.stat(srcPath)).size > LARGE_FILE) {
    await fs.mkdir(destDir, { recursive: true });
    const copy = path.join(destDir, `.${nanoid(10)}.part`);
    try {
      await fs.copyFile(srcPath, copy, fsConstants.COPYFILE_EXCL);
      return await moveWithoutOverwrite(copy, destDir, fileName);
    } catch (err) {
      await fs.unlink(copy).catch(() => {});
      if (!inTheWay(err)) throw err;
    }
  }
  return createWithoutOverwrite(destDir, fileName, (candidate) => fs.copyFile(srcPath, candidate, fsConstants.COPYFILE_EXCL));
}

/** Puts a copy of `srcPath` in the place of `destPath`, which stays as it is until the copy is complete. */
export async function replaceWithCopy(srcPath: string, destPath: string, stillOurs?: () => Promise<boolean>): Promise<boolean> {
  const copy = path.join(path.dirname(destPath), `.${nanoid(10)}.part`);
  try {
    await fs.copyFile(srcPath, copy, fsConstants.COPYFILE_EXCL);
    if (await renameWhenFree(copy, destPath, stillOurs)) return true;
    await fs.unlink(copy);
    return false;
  } catch (err) {
    await fs.unlink(copy).catch(() => {});
    throw err;
  }
}

/** Moves a file within its disk. It stays where it is when that fails. */
export async function moveWithoutOverwrite(srcPath: string, destDir: string, fileName: string, stillOurs?: () => Promise<boolean>): Promise<string> {
  // Renaming replaces whatever has the name, so an empty file takes the free name first
  return createWithoutOverwrite(destDir, fileName, async (dest) => {
    const handle = await fs.open(dest, 'wx');
    const held = await handle.stat().finally(() => handle.close());
    const stillReserved = async () => {
      const now = await fs.lstat(dest).catch(() => null);
      return !!now?.isFile() && now.size === 0 && now.dev === held.dev && now.ino === held.ino && now.birthtimeMs === held.birthtimeMs;
    };
    try {
      const moved = await renameWhenFree(srcPath, dest, async () => (!stillOurs || await stillOurs()) && await stillReserved());
      if (!moved) throw Object.assign(new Error('文件在移动时发生了变化'), { code: 'EBUSY' });
    } catch (err) {
      if (await stillReserved()) await fs.unlink(dest).catch(() => {});
      throw err;
    }
  });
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
      const parsed: unknown = JSON.parse((await readWhenFree(this.filePath)).replace(/^\uFEFF/, ''));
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
        if (!(await renameWhenFree(tmp, this.filePath, () => !this.closed))) throw new Error('程序正在关闭，更改未保存');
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
      writeFileSync(tmp, JSON.stringify(list, null, this.label ? 2 : undefined), 'utf-8');
      for (let tries = 1; ; tries++) {
        try {
          return renameSync(tmp, this.filePath);
        } catch (err) {
          if (!inTheWay(err) || tries === 10) throw err;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
        }
      }
    } catch {}
  }
}

/** What was added to a list since it was last saved as a whole, a line for each. It is there even if Mutabo is ended a moment later. */
export class LineFile {
  private lines: string[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async load(): Promise<unknown[]> {
    const text = await readWhenFree(this.filePath).catch(() => '');
    return text.split('\n').flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // empty, or cut short by the end
      }
    });
  }

  add(entry: unknown): void {
    const line = `${JSON.stringify(entry)}\n`;
    this.lines.push(line);
    this.queue = this.queue.then(() => fs.appendFile(this.filePath, line)).catch(() => {});
  }

  /** Call the result once a list with everything up to now has been saved. */
  mark(): () => void {
    const covered = this.lines.length;
    return () => {
      this.lines.splice(0, covered);
      this.queue = this.queue.then(() => fs.writeFile(this.filePath, this.lines.join(''))).catch(() => {});
    };
  }
}
