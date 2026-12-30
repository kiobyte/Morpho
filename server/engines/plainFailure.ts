import { FORMAT_BY_ID } from '../registry/formats.js';
import { ConversionCancelledError } from './cancellation.js';

const DISK_FULL = '磁盘空间不足';
const TOO_FEW_BITS = /bitrate too low for this video/i;
export const isTooFewBits = (err: unknown): boolean => err instanceof Error && TOO_FEW_BITS.test(err.message);
const DAMAGED_ARCHIVE = '压缩包已损坏或不完整，无法完整解压';
export const DAMAGED_FILE = '文件已损坏或不完整，读不出内容。可能是没有下载完';

/** What the libraries say when a file cannot be read, and what that means to somebody who is no programmer. */
const MEANINGS: Array<[RegExp, string]> = [
  [/no space left on device|ENOSPC/i, DISK_FULL],
  [
    /Invalid string length|string longer than|Array buffer allocation failed|Too many properties|maximum size exceeded|Invalid (typed )?array length|allocation failed/i,
    '文件太大，内存不够，没法一次转换。可以把它分成几份再转',
  ],
  [/encrypted zip/i, '这个文件设了密码，打不开'],
  [/ZIP 目录缺失|corrupted zip|end of central directory|unexpected end of (file|data)|incorrect (header|data) check|invalid (block|stored|distance|code|bit)|TAR_BAD_ARCHIVE|data corruption detected|unknown frame descriptor/i, DAMAGED_ARCHIVE],
  [/\[xmldom error\]|element parse error|unclosed xml|Unknown Namespace|moov atom not found|Invalid data found when processing input|EBML header parsing failed|End of file$/i, DAMAGED_FILE],
  [/Unknown encoder|Encoder not found/i, '这台电脑上的 FFmpeg 做不出这种格式。到“设置”里的“转换用的组件”重新装一次就能用'],
  [TOO_FEW_BITS, '这段视频的画面变化太多，用这种旧格式压不到这么小。请放宽目标大小，或者改选 MP4'],
  [/^FFmpeg 退出码/, '这个文件转换不了：它的内容不符合这种格式，或者用了少见的编码'],
  [/premature end|libpng|VipsJpeg|vipspng|webp2vips|vips2|heif: |pngload|jpegload|webpload|gifload|tiffload|TIFFRead|Input (buffer|file) (contains|has|is missing)/i, '图片已损坏或不完整，打不开'],
];

/**
 * The same failure in words that help. What the library said is kept as the cause. Failures that speak for themselves, and
 * those of the system (a code such as EACCES), stay as they are.
 */
export function plainFailure(err: unknown, sourceFormat?: string): unknown {
  if (!(err instanceof Error) || err instanceof ConversionCancelledError || (err.constructor !== Error && !(err instanceof RangeError))) return err;
  const code = (err as NodeJS.ErrnoException).code;
  if (code && /^E[A-Z]+$/.test(code)) return err;
  const found = MEANINGS.find(([sign]) => sign.test(err.message.trim()))?.[1] ?? err.message;
  // Word and Excel files are ZIP archives inside, which only their makers know
  const isDocument = sourceFormat !== undefined && FORMAT_BY_ID[sourceFormat]?.category !== 'archive';
  const meaning = found === DAMAGED_ARCHIVE && isDocument ? DAMAGED_FILE : found;
  if (meaning === err.message) return err;
  const plain = new Error(meaning, { cause: err });
  return meaning === DISK_FULL ? Object.assign(plain, { code: 'ENOSPC' }) : plain;
}

/** A mistake in a text file: the line it is in where that is known, or that the rest is missing. */
export function syntaxFailure(format: string, text: string, where?: number | 'cut'): Error {
  if (!text.trim()) return new Error('文件是空的');
  if (where === 'cut') return new Error(`${format} 内容不完整，可能是没有下载完`);
  return new Error(where ? `${format} 写法有误，请看第 ${where} 行` : `${format} 写法有误`);
}

const UNREACHABLE = '没有权限读写，或者文件正被别的程序打开';
const GONE = '文件或文件夹不在了，可能被移走、改名或删除了';
const SYSTEM: Partial<Record<string, string>> = {
  ENOSPC: DISK_FULL,
  EDQUOT: DISK_FULL,
  EACCES: UNREACHABLE,
  EPERM: UNREACHABLE,
  EROFS: UNREACHABLE,
  EBUSY: UNREACHABLE,
  ENOENT: GONE,
  ENOTDIR: GONE,
  EIO: '读写出错，存放文件的磁盘可能断开了',
};

/** What a failure of the system ("ENOSPC: no space left on device, write") means; undefined for every other one. */
export function systemReason(err: unknown): string | undefined {
  if (!(err instanceof Error)) return undefined;
  const { code } = err as NodeJS.ErrnoException;
  return code && err.message.startsWith(`${code}: `) ? SYSTEM[code] : undefined;
}

/** What went wrong, in the words that the user gets to read. */
export const reasonOf = (err: unknown, otherwise: string): string => systemReason(err) ?? (err instanceof Error ? err.message : otherwise);
