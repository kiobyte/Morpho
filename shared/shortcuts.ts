/**
 * A shortcut of Mutabo works everywhere in Windows, and takes the keys away from all other programs. These are the ones that
 * people would miss at once: Ctrl with a letter (copy, save, undo), Alt+F4, and what switches between ways of typing.
 */
export function isTakenByOthers(shortcut: string): boolean {
  const keys = shortcut.split('+');
  const key = keys.pop()!;
  const [ctrl, alt, shift] = ['Ctrl', 'Alt', 'Shift'].map((name) => keys.includes(name));
  if (!ctrl && !alt) return true; // Shift+A is how a capital letter is typed
  if (key === 'F4' || key === 'Space') return !(ctrl && shift);
  return ctrl && !alt && !shift;
}
