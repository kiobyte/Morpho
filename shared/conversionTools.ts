import type { FormatDefinition, SoughtTool } from './types.js';

/** The same lists decide how to convert a picture and whether cancellation must allow a child FFmpeg to exit. */
export const FFMPEG_IMAGES = ['bmp', 'ico', 'tga', 'ppm', 'heif', 'qoi', 'jp2'];
export const FFMPEG_OUTPUTS = ['bmp', 'tga', 'ppm', 'qoi', 'jp2'];
export const ANIMATION_OUTPUTS = ['mp4', 'webm', 'mov', 'mkv', 'apng'];

export const usesImageProgram = (source: string, target: string): boolean =>
  FFMPEG_IMAGES.includes(source) || FFMPEG_OUTPUTS.includes(target) || (source === 'gif' && ANIMATION_OUTPUTS.includes(target));

/** Formats opened directly by 7-Zip, plus compressed single files that need it for extraction. */
export const LISTED_BY_SEVEN_ZIP = new Set(['7z', 'rar', 'iso', 'cab']);
export const usesSevenZip = (format: string): boolean => LISTED_BY_SEVEN_ZIP.has(format) || format === 'xz' || format === 'bz2';

export type ConversionTool = Exclude<SoughtTool, 'gpu'>;

/** Mandatory programs for the default route. Codecs, passwords and the pages of a PDF depend on the individual file. */
export function requiredTools(source: FormatDefinition, target: string): ConversionTool[] {
  if (['hash', 'base64', 'datauri', 'hex'].includes(target)) return [];
  if (target === '7z' || usesSevenZip(source.id)) return ['7zip'];
  if (source.category === 'video' || source.category === 'audio') return ['ffmpeg'];
  if (['pptx', 'doc', 'odt'].includes(source.id)) return ['libreoffice'];
  const tools: ConversionTool[] = [];
  // A PDF page and an ordinary image both pass through FFmpeg when encoded as BMP.
  if ((source.category === 'image' || source.id === 'pdf') && usesImageProgram(source.id, target)) tools.push('ffmpeg');
  if (source.category === 'image' && ['txt', 'md', 'docx'].includes(target)) tools.push('ocr');
  return tools;
}
