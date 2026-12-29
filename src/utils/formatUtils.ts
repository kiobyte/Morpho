import type { FileMetadata } from '../../shared/types';
import { getLang, plural, tr } from '../i18n/lang';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[u]}`;
}

export function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const dec = Math.round((seconds % 1) * 10);
  if (mins > 0) return `${mins}:${String(secs).padStart(2, '0')}`;
  return `${secs}.${dec}s`;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const tenth = Math.floor((seconds % 1) * 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenth}`;
}

export function formatRelativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return tr('刚刚', 'just now');
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return tr(`${minutes} 分钟前`, `${minutes} min ago`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr(`${hours} 小时前`, `${hours} h ago`);
  return new Date(timestamp).toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { month: 'short', day: 'numeric' });
}

/** The facts that tell this file from others, such as "1920×1080" or "3 pages". */
export function describeFile(meta?: FileMetadata): string[] {
  if (!meta) return [];
  const facts: string[] = [];
  if (meta.width && meta.height) facts.push(`${meta.width}×${meta.height}`);
  if (meta.duration) facts.push(formatDuration(meta.duration));
  if (meta.fps) facts.push(`${meta.fps} fps`);
  if (meta.sampleRate) facts.push(`${Math.round(meta.sampleRate / 100) / 10} kHz`);
  if (meta.pages) facts.push(tr(`${meta.pages} 页`, plural(meta.pages, 'page')));
  if (meta.records) facts.push(tr(`${meta.records} 行`, plural(meta.records, 'row')));
  else if (meta.lines) facts.push(tr(`${meta.lines} 行`, plural(meta.lines, 'line')));
  if (meta.entries) facts.push(tr(`${meta.entries} 项`, plural(meta.entries, 'entry', 'entries')));
  return facts.slice(0, 2);
}

/** How the size changed, in words. */
export function describeChange(before: number, after: number): { text: string; smaller: boolean } {
  if (before <= 0 || after <= 0) return { text: '', smaller: false };
  const share = Math.round((1 - after / before) * 100);
  if (share >= 1) return { text: tr(`小了 ${Math.min(99, share)}%`, `${Math.min(99, share)}% smaller`), smaller: true };
  if (after / before >= 2) {
    const times = after / before;
    const n = times >= 10 ? Math.round(times) : Math.round(times * 10) / 10;
    return { text: tr(`是原来的 ${n} 倍`, `${n}× the size`), smaller: false };
  }
  if (share <= -1) return { text: tr(`大了 ${-share}%`, `${-share}% larger`), smaller: false };
  return { text: tr('大小不变', 'same size'), smaller: false };
}

export const seconds = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);

/** What a format is good for, in two or three words. */
const SHORT_TAG: Record<string, { zh: string; en: string }> = {
  webp: { zh: '透明高压缩', en: 'Small for web' },
  avif: { zh: 'AV1 高压缩', en: 'AV1 small' },
  png: { zh: '无损透明', en: 'Lossless' },
  jpg: { zh: '通用照片', en: 'Photos' },
  gif: { zh: '调色动图', en: 'Animated' },
  ico: { zh: '多尺寸图标', en: 'Icons' },
  tiff: { zh: '印刷归档', en: 'For print' },
  bmp: { zh: '原始位图', en: 'Raw bitmap' },
  svg: { zh: '可缩放图形', en: 'Scalable graphics' },
  tga: { zh: '贴图位图', en: 'Texture' },
  ppm: { zh: '纯像素图', en: 'Netpbm' },
  qoi: { zh: '极速无损', en: 'Fast Lossless' },
  jp2: { zh: '小波图像', en: 'JPEG 2000' },
  ascii: { zh: '字符艺术', en: 'Text art' },
  mp4: { zh: 'H.264 通用', en: 'Universal' },
  webm: { zh: 'VP9 网页', en: 'Web VP9' },
  mkv: { zh: '多轨容器', en: 'Matroska' },
  mov: { zh: '剪辑封装', en: 'QuickTime' },
  avi: { zh: '经典封装', en: 'Classic' },
  flv: { zh: '流式视频', en: 'Stream' },
  wmv: { zh: 'Windows 视频', en: 'Windows' },
  ogv: { zh: '开源视频', en: 'Theora' },
  m4v: { zh: '苹果视频', en: 'Apple' },
  mpegts: { zh: '传输流切片', en: 'MPEG-TS' },
  '3gp': { zh: '移动轻量', en: '3GPP' },
  apng: { zh: '全彩动图', en: 'Full colour anim' },
  mp3: { zh: 'LAME 通用', en: 'Universal' },
  wav: { zh: '未压缩', en: 'Uncompressed' },
  flac: { zh: '无损压缩', en: 'Lossless' },
  opus: { zh: '小而清晰', en: 'Small, clear' },
  ogg: { zh: '开源音频', en: 'Vorbis' },
  aac: { zh: '高效编码', en: 'Efficient' },
  m4a: { zh: '苹果音频', en: 'Apple' },
  aiff: { zh: '苹果无损', en: 'Uncompressed' },
  ac3: { zh: '杜比声道', en: 'Surround' },
  wma: { zh: 'Windows 音频', en: 'Windows' },
  mp2: { zh: '广电音频', en: 'Broadcast' },
  amr: { zh: '轻量语音', en: 'Voice' },
  json: { zh: '结构数据', en: 'Structured' },
  yaml: { zh: '清晰配置', en: 'Config' },
  toml: { zh: '规范配置', en: 'Manifest' },
  xml: { zh: '标签树', en: 'Markup' },
  csv: { zh: '逗号表格', en: 'Tabular' },
  tsv: { zh: '制表表格', en: 'Tab table' },
  xlsx: { zh: 'Excel 簿', en: 'Workbook' },
  ndjson: { zh: '按行流式', en: 'JSON Lines' },
  ini: { zh: '分组键值', en: 'Key-Value' },
  env: { zh: '环境变量', en: 'Dotenv' },
  sql: { zh: '建表插入', en: 'SQL inserts' },
  ts: { zh: '类型推导', en: 'Interfaces' },
  md: { zh: '结构文档', en: 'Markdown' },
  html: { zh: '独立网页', en: 'Web Page' },
  pdf: { zh: '固定版面', en: 'Fixed pages' },
  docx: { zh: 'Word 文档', en: 'Word Doc' },
  pptx: { zh: '演示文稿', en: 'PowerPoint' },
  doc: { zh: '传统 Word', en: 'Old Word' },
  odt: { zh: '开放文档', en: 'OpenDoc' },
  rtf: { zh: '富文本', en: 'Rich Text' },
  txt: { zh: '纯净文本', en: 'Plain Text' },
  srt: { zh: '时间轴字幕', en: 'SubRip' },
  vtt: { zh: '网页字幕', en: 'WebVTT' },
  ass: { zh: '特效字幕', en: 'SubStation' },
  zip: { zh: '通用压缩', en: 'Universal' },
  tar: { zh: 'POSIX 包', en: 'Uncompressed' },
  targz: { zh: '高压缩包', en: 'Tar, zipped' },
  gz: { zh: '单文件压缩', en: 'Single file' },
  '7z': { zh: '超高压缩', en: 'Smallest' },
  rar: { zh: 'RAR 解包', en: 'RAR' },
  base64: { zh: '文本编码', en: 'Text encoding' },
  datauri: { zh: '内联代码', en: 'Inline URI' },
  hex: { zh: '十六进制', en: 'Hexadecimal' },
  hash: { zh: '多算法校验', en: 'Checksums' },
  css: { zh: '样式优化', en: 'Stylesheet' },
};

export const shortTag = (format: string): string => SHORT_TAG[format]?.[getLang()] ?? '';
