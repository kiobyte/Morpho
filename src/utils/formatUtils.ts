import type { FileMetadata } from '../../shared/types';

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

export function formatRelativeTime(timestamp: number, lang: 'zh' | 'en'): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 15) return lang === 'zh' ? '刚刚' : 'Just now';
  if (diffSec < 60) return lang === 'zh' ? `${diffSec} 秒前` : `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return lang === 'zh' ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return lang === 'zh' ? `${hrs} 小时前` : `${hrs}h ago`;
}

export function formatMetaLine(meta?: FileMetadata): string {
  if (!meta) return '';
  const parts: string[] = [];
  if (meta.width && meta.height) parts.push(`${meta.width}×${meta.height}`);
  if (meta.duration) parts.push(formatDuration(meta.duration));
  if (meta.fps) parts.push(`${meta.fps} fps`);
  if (meta.sampleRate) parts.push(`${Math.round(meta.sampleRate / 100) / 10} kHz`);
  if (meta.channels && !meta.duration) parts.push(meta.channels === 1 ? 'Mono' : 'Stereo');
  if (meta.pages) parts.push(`${meta.pages}p`);
  if (meta.records !== undefined && meta.records > 0) parts.push(`${meta.records} rows`);
  else if (meta.lines) parts.push(`${meta.lines} lines`);
  if (meta.entries) parts.push(`${meta.entries} entries`);
  return parts.slice(0, 2).join(' · ');
}

export function formatDelta(
  deltaPercent: number,
  sourceFormat?: string,
  targetFormat?: string
): { text: string; tone: 'good' | 'neutral' | 'grow' } {
  if (deltaPercent <= -1) {
    return { text: `${deltaPercent.toFixed(1)}%`, tone: 'good' };
  }
  if (deltaPercent > 250 && sourceFormat && targetFormat && sourceFormat !== targetFormat) {
    return { text: `${targetFormat.toUpperCase()} 封装`, tone: 'neutral' };
  }
  if (deltaPercent >= 1) {
    return { text: `+${deltaPercent.toFixed(1)}%`, tone: 'grow' };
  }
  return { text: '0%', tone: 'neutral' };
}

/** Concise meaningful hardware keycap subtags (never repeat format name!) */
export const FORMAT_SHORT_TAG: Record<string, { zh: string; en: string }> = {
  webp: { zh: '透明高压缩', en: 'Alpha + Slim' },
  avif: { zh: 'AV1 极限', en: 'AV1 Ultra' },
  png: { zh: '无损透明', en: 'Lossless' },
  jpg: { zh: '通用照片', en: 'Photo Std' },
  gif: { zh: '调色动图', en: 'Animated' },
  ico: { zh: '多尺寸图标', en: 'Favicon' },
  tiff: { zh: '印刷归档', en: 'Archival' },
  bmp: { zh: '原始位图', en: 'Raw BMP' },
  svg: { zh: '矢量图形', en: 'Vector' },
  tga: { zh: '贴图位图', en: 'Texture' },
  ppm: { zh: '纯像素图', en: 'Netpbm' },
  qoi: { zh: '极速无损', en: 'Fast Lossless' },
  jp2: { zh: '小波图像', en: 'JPEG 2000' },
  ascii: { zh: '字符艺术', en: 'ASCII Art' },
  mp4: { zh: 'H.264 通用', en: 'Universal' },
  webm: { zh: 'VP9 网页', en: 'Web VP9' },
  mkv: { zh: '多轨容器', en: 'Matroska' },
  mov: { zh: '剪辑封装', en: 'QuickTime' },
  avi: { zh: '经典封装', en: 'Classic' },
  flv: { zh: '流式视频', en: 'Stream' },
  wmv: { zh: 'Windows 视频', en: 'Win Media' },
  ogv: { zh: '开源视频', en: 'Theora' },
  m4v: { zh: '苹果视频', en: 'Apple M4V' },
  mpegts: { zh: '传输流切片', en: 'MPEG-TS' },
  '3gp': { zh: '移动轻量', en: '3GPP' },
  apng: { zh: '全彩动图', en: '24b Anim' },
  mp3: { zh: 'LAME 通用', en: 'Universal' },
  wav: { zh: '无损母带', en: 'Raw PCM' },
  flac: { zh: '无损压缩', en: 'Lossless' },
  opus: { zh: '超清低码', en: 'Hi-Eff' },
  ogg: { zh: '开源音频', en: 'Vorbis' },
  aac: { zh: '高效编码', en: 'AAC Stream' },
  m4a: { zh: '苹果音频', en: 'MPEG-4' },
  aiff: { zh: '苹果无损', en: 'Studio' },
  ac3: { zh: '杜比声道', en: 'Surround' },
  wma: { zh: 'Windows 音频', en: 'Win Audio' },
  mp2: { zh: '广电音频', en: 'Layer II' },
  amr: { zh: '轻量语音', en: 'Voice AMR' },
  json: { zh: '结构数据', en: 'Structured' },
  yaml: { zh: '清晰配置', en: 'Config' },
  toml: { zh: '规范配置', en: 'Manifest' },
  xml: { zh: '标签树', en: 'Markup' },
  csv: { zh: '逗号表格', en: 'Tabular' },
  tsv: { zh: '制表表格', en: 'Tab Table' },
  xlsx: { zh: 'Excel 簿', en: 'Workbook' },
  ndjson: { zh: '按行流式', en: 'JSON Lines' },
  ini: { zh: '分组键值', en: 'Key-Value' },
  env: { zh: '环境变量', en: 'Dotenv' },
  sql: { zh: '建表插入', en: 'SQL Seed' },
  ts: { zh: '类型推导', en: 'Interfaces' },
  md: { zh: '结构文档', en: 'Markdown' },
  html: { zh: '独立网页', en: 'Web Page' },
  pdf: { zh: '固定版面', en: 'Print PDF' },
  docx: { zh: 'Word 文档', en: 'Word Doc' },
  pptx: { zh: '演示文稿', en: 'PowerPoint' },
  doc: { zh: '传统 Word', en: 'Word 97-03' },
  odt: { zh: '开放文档', en: 'OpenDoc' },
  rtf: { zh: '富文本', en: 'Rich Text' },
  txt: { zh: '纯净文本', en: 'Plain Text' },
  srt: { zh: '时间轴字幕', en: 'SubRip' },
  vtt: { zh: '网页字幕', en: 'WebVTT' },
  ass: { zh: '特效字幕', en: 'SubStation' },
  zip: { zh: '通用压缩', en: 'DEFLATE' },
  tar: { zh: 'POSIX 包', en: 'Tape Pack' },
  targz: { zh: '高压缩包', en: 'Gzip Tar' },
  gz: { zh: '单文件压缩', en: 'Gzip Flow' },
  '7z': { zh: '超高压缩', en: 'LZMA2 7z' },
  rar: { zh: 'RAR 解包', en: 'WinRAR' },
  base64: { zh: '文本编码', en: 'RFC 4648' },
  datauri: { zh: '内联代码', en: 'Inline URI' },
  hex: { zh: '十六进制', en: 'Byte Hex' },
  hash: { zh: '多算法校验', en: 'SHA/MD5' },
  css: { zh: '样式优化', en: 'Stylesheet' },
};
