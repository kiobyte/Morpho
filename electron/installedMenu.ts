import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const helper = path.join(__dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'), 'installed-menu.exe');
const NOT_FOR = ['exe', 'msi', 'dll', 'sys', 'bat', 'cmd', 'ps1', 'lnk', 'url'];

async function run(...args: string[]): Promise<boolean> {
  const { stdout } = await promisify(execFile)(helper, args, { windowsHide: true, timeout: 10_000 });
  const answer = stdout.trim();
  if (answer !== 'on' && answer !== 'off') throw new Error('Invalid menu status');
  return answer === 'on';
}

export const isInMenu = () => run('read');
export const removeFromMenu = async () => !(await run('off'));
export const addToMenu = (program: string, title: string) =>
  run('on', program, title, `NOT (${NOT_FOR.map((ending) => `System.FileExtension:=.${ending}`).join(' OR ')})`);
