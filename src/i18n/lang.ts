import { toEnglish } from '../../shared/messages';
import type { FormatCategory } from '../../shared/types';

export type Lang = 'zh' | 'en';

const STORAGE_KEY = 'mutabo-lang';

export function readLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {
    // Storage is blocked: follow the system
  }
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

let current: Lang = readLang();

export const getLang = (): Lang => current;

let told: Lang | undefined;

/** The language of everything drawn from now on; the caller redraws. */
export function applyLang(lang: Lang): void {
  current = lang;
  if (told === lang) return; // setting it again would make the browser style the whole page anew
  told = lang;
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  window.mutaboDesktop?.setLanguage?.(lang);
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // Not remembered, but still used
  }
}

/** Picks the wording for the current language. */
export const tr = (zh: string, en: string): string => (current === 'zh' ? zh : en);

/** A message of the engine, which writes in Chinese. */
export const said = (message: string): string => (current === 'zh' ? message : toEnglish(message));

/** "1 file", "3 files" */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const CATEGORY: Record<FormatCategory, [string, string]> = {
  image: ['图片', 'Images'],
  video: ['视频', 'Video'],
  audio: ['音频', 'Audio'],
  document: ['文档和字幕', 'Documents'],
  data: ['数据和表格', 'Data'],
  archive: ['压缩包', 'Archives'],
  code: ['代码和编码', 'Code'],
};

export const CATEGORIES = Object.keys(CATEGORY) as FormatCategory[];

export const categoryName = (category: FormatCategory): string => tr(...CATEGORY[category]);
