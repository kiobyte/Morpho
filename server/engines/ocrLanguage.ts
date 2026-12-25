import type { OcrLanguage } from '../../shared/types.js';
import type { OcrCapabilities } from './ocrEngine.js';

type Script = 'zh-Hans' | 'zh-Hant' | 'ja' | 'en';

const PACKS: Record<Script, { name: string; windows: RegExp; tesseract: string; capability: string; apt: string }> = {
  'zh-Hans': { name: '简体中文', windows: /^zh(-Hans\b|-CN\b|-SG\b|$)/i, tesseract: 'chi_sim', capability: 'zh-CN', apt: 'chi-sim' },
  'zh-Hant': { name: '繁体中文', windows: /^zh-(Hant|TW|HK|MO)\b/i, tesseract: 'chi_tra', capability: 'zh-TW', apt: 'chi-tra' },
  ja: { name: '日文', windows: /^ja\b/i, tesseract: 'jpn', capability: 'ja-JP', apt: 'jpn' },
  en: { name: '英文', windows: /^en\b/i, tesseract: 'eng', capability: 'en-US', apt: 'eng' },
};

/** Recognizers for these scripts read Latin letters as well; an English one reads nothing else. */
const EAST_ASIAN: Script[] = ['zh-Hans', 'zh-Hant', 'ja'];

export interface OcrLanguageChoice {
  /** What the engine calls the language. */
  code: string;
  warning?: string;
}

function installHint(script: Script, engine: OcrCapabilities['engine'], platform: NodeJS.Platform): string {
  const pack = PACKS[script];
  if (engine === 'windows-ocr') {
    return (
      `请打开 Windows 设置 → 时间和语言 → 语言和区域，添加${pack.name}，并在它的“语言选项”里下载“光学字符识别”；` +
      `或用管理员身份在 PowerShell 运行：Add-WindowsCapability -Online -Name "Language.OCR~~~${pack.capability}~0.0.1.0"`
    );
  }
  if (platform === 'darwin') return '请在终端运行：brew install tesseract-lang';
  if (platform === 'win32') return `请重新运行 Tesseract 安装程序，勾选${pack.name}语言数据（${pack.tesseract}）`;
  return `请安装语言包 tesseract-ocr-${pack.apt}（Ubuntu / Debian：sudo apt install tesseract-ocr-${pack.apt}）`;
}

/**
 * Picks the recognizer for a request. A language that was asked for but is not installed is an error: another
 * recognizer would return nothing or nonsense and look like a success.
 */
export function chooseOcrLanguage(
  requested: OcrLanguage | undefined,
  caps: Pick<OcrCapabilities, 'engine' | 'languages' | 'defaultLanguage'>,
  platform: NodeJS.Platform = process.platform
): OcrLanguageChoice {
  const find = (script: Script): string | undefined => {
    const { windows, tesseract } = PACKS[script];
    if (caps.engine === 'windows-ocr') return caps.languages.find((tag) => windows.test(tag));
    if (!caps.languages.includes(tesseract)) return undefined;
    return script !== 'en' && caps.languages.includes('eng') ? `${tesseract}+eng` : tesseract;
  };

  if (requested && requested !== 'auto') {
    const script: Script = requested === 'zh+en' ? 'zh-Hans' : requested;
    const code = find(script);
    if (code) return { code };
    const substitute = script === 'en' ? EAST_ASIAN.find(find) : undefined;
    if (substitute) {
      return { code: find(substitute)!, warning: `没有安装英文 OCR 识别包，已改用${PACKS[substitute].name}识别包（也能识别英文）` };
    }
    throw new Error(`没有安装${PACKS[script].name} OCR 识别包，无法识别。${installHint(script, caps.engine, platform)}`);
  }

  const eastAsian =
    EAST_ASIAN.find((script) => caps.defaultLanguage && PACKS[script].windows.test(caps.defaultLanguage) && find(script)) ??
    EAST_ASIAN.find(find);
  if (eastAsian) return { code: find(eastAsian)! };
  return {
    code: caps.defaultLanguage ?? find('en') ?? caps.languages[0],
    warning: `没有安装中文 OCR 识别包，图片里的中文不会被识别。${installHint('zh-Hans', caps.engine, platform)}`,
  };
}

/** Engines report every Chinese or Japanese character as a word of its own and put spaces in between. */
export function joinEastAsianText(text: string): string {
  const wide = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff00-\\uffef]';
  return text.replace(new RegExp(`(?<=${wide}) (?=${wide})`, 'gu'), '');
}
