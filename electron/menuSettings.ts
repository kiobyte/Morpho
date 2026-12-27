import fs from 'node:fs/promises';

export interface Menu {
  read(): Promise<boolean>;
  write(enabled: boolean): Promise<boolean>;
}

export function storeMenu(sign: string): Menu {
  return {
    async read() {
      try {
        await fs.stat(sign);
        return false;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw err;
      }
    },
    async write(enabled) {
      if (enabled) await fs.rm(sign, { force: true });
      else await fs.writeFile(sign, '');
      return true;
    },
  };
}

/** Only commit a preference after the OS confirms it. A failed write must never stop subsequent retries. */
export async function setMenu(menu: Menu, enabled: boolean): Promise<void> {
  if (!(await menu.write(enabled)) || (await menu.read()) !== enabled) throw new Error('File Explorer did not apply the menu setting');
}
