/** The language a text is written in, as far as its characters show it. */
export function textLanguage(text: string): 'zh' | 'ja' | 'ko' | null {
  const count = (characters: RegExp): number => text.match(characters)?.length ?? 0;
  const kana = count(/[\u3041-\u3096\u30a1-\u30fa]/g);
  const hangul = count(/[\uac00-\ud7a3]/g);
  const han = count(/[\u4e00-\u9fff]/g);
  if (hangul > han) return 'ko';
  if (kana > han * 0.1) return 'ja'; // a few turn up in Chinese by mistake
  return han > 0 ? 'zh' : null;
}

/** Opens a page. The language decides which form of a Chinese character the reader sees; unknown ones are left out. */
export function htmlOpening(text: string): string {
  const language = textLanguage(text.slice(0, 200_000));
  return language ? `<html lang="${language === 'zh' ? 'zh-CN' : language}">` : '<html>';
}
