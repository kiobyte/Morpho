import type { FormatCategory, FormatDefinition } from '../../shared/types';
import { tr } from '../i18n/lang';
import { formatOf } from './formats';

export interface TargetGroup {
  title: string;
  formats: FormatDefinition[];
}

type Rule = [title: string, belongs: (f: FormatDefinition) => boolean];

const oneOf = (...ids: string[]) => (f: FormatDefinition) => ids.includes(f.id);
const animated = oneOf('gif', 'webp', 'apng');
const subtitles = oneOf('srt', 'vtt', 'ass');

function rulesFor(source: string, category: FormatCategory): Rule[] {
  if (category === 'image') {
    return [
      [tr('常用图片', 'Everyday pictures'), oneOf('webp', 'png', 'jpg', 'avif', 'gif', 'ico')],
      [tr('印刷和专业', 'Print and professional'), oneOf('tiff', 'bmp', 'tga', 'ppm', 'qoi', 'jp2')],
      [tr('文档和矢量', 'Document and vector'), oneOf('pdf', 'svg')],
      [tr('认出图里的文字', 'Read the text in it'), oneOf('txt', 'md', 'docx')],
      [tr('视频和动图', 'Video and animation'), oneOf('mp4', 'webm', 'mov', 'mkv', 'apng')],
    ];
  }
  if (category === 'video') {
    return [
      [tr('视频', 'Video'), (f) => f.category === 'video' && !animated(f)],
      [tr('动图', 'Animation'), animated],
      [tr('只要声音', 'Sound only'), (f) => f.category === 'audio'],
      [tr('截一张画面', 'A single frame'), (f) => f.category === 'image'],
    ];
  }
  if (category === 'audio') {
    return [
      [tr('体积小', 'Compact'), (f) => !oneOf('wav', 'flac', 'aiff')(f) && f.category === 'audio'],
      [tr('无损', 'Lossless'), oneOf('wav', 'flac', 'aiff')],
    ];
  }
  if (source === 'pdf' || source === 'html') {
    return [
      [tr('文档和文字', 'Documents and text'), (f) => f.category === 'document' || f.category === 'data'],
      [tr('每页变成图片', 'Pages as pictures'), (f) => f.category === 'image'],
    ];
  }
  if (category === 'data') {
    return [
      [tr('数据和配置', 'Data and settings'), oneOf('json', 'yaml', 'toml', 'xml', 'ndjson', 'ini', 'env')],
      [tr('表格和文档', 'Tables and documents'), oneOf('xlsx', 'csv', 'tsv', 'html', 'md', 'pdf', 'txt')],
      [tr('生成代码', 'Generated code'), oneOf('sql', 'ts')],
    ];
  }
  if (['srt', 'vtt', 'ass'].includes(source)) {
    return [[tr('字幕', 'Subtitles'), subtitles]];
  }
  return [];
}

/** What a file can become, most useful first. */
export function groupTargets(source: string, category: FormatCategory, targets: string[]): TargetGroup[] {
  const rest = targets.map(formatOf).filter((f): f is FormatDefinition => Boolean(f));
  const groups: TargetGroup[] = [];
  for (const [title, belongs] of rulesFor(source, category)) {
    const formats = rest.filter(belongs);
    if (formats.length === 0) continue;
    groups.push({ title, formats });
    for (const f of formats) rest.splice(rest.indexOf(f), 1);
  }
  if (rest.length > 0) groups.push({ title: groups.length > 0 ? tr('其他', 'Other') : tr('可以变成', 'Can become'), formats: rest });
  return groups;
}
