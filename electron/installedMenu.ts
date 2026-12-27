import { execFile } from 'node:child_process';

/**
 * "Convert with Mutabo" in the menu that File Explorer shows for files. The installed version writes a command to the registry,
 * which build/installer.nsh takes out again when it is uninstalled. The version from the Microsoft Store has explorer-menu.cpp
 * instead. Either way Mutabo is started with the files, and the one that is running already takes them over.
 */
const KEY = 'HKCU\\Software\\Classes\\*\\shell\\Mutabo';

/** What nobody would want to convert. */
const NOT_FOR = ['exe', 'msi', 'dll', 'sys', 'bat', 'cmd', 'ps1', 'lnk', 'url'];

/** Whether it went well. */
const reg = (...args: string[]): Promise<boolean> =>
  new Promise((resolve) => execFile('reg.exe', args, { windowsHide: true, timeout: 10_000 }, (err) => resolve(!err)));

export const isInMenu = (): Promise<boolean> => reg('query', `${KEY}\\command`);

/** False if Windows does not allow it. */
export async function addToMenu(program: string, title: string): Promise<boolean> {
  const values: Array<[key: string, name: string | null, value: string]> = [
    [KEY, 'MUIVerb', title],
    [KEY, 'Icon', `"${program}",0`],
    // Without it the entry is gone as soon as more than 15 files are selected
    [KEY, 'MultiSelectModel', 'Player'],
    [KEY, 'AppliesTo', `NOT (${NOT_FOR.map((ending) => `System.FileExtension:=.${ending}`).join(' OR ')})`],
    [`${KEY}\\command`, null, `"${program}" "%1"`],
  ];
  for (const [key, name, value] of values) {
    if (!(await reg('add', key, ...(name ? ['/v', name] : ['/ve']), '/d', value, '/f'))) return false;
  }
  return true;
}

export const removeFromMenu = (): Promise<boolean> => reg('delete', KEY, '/f');
