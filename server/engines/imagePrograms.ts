/** The same lists decide how to convert a picture and whether cancellation must allow a child FFmpeg to exit. */
export const FFMPEG_IMAGES = ['bmp', 'ico', 'tga', 'ppm', 'heif', 'qoi', 'jp2'];
export const FFMPEG_OUTPUTS = ['bmp', 'tga', 'ppm', 'qoi', 'jp2'];
export const ANIMATION_OUTPUTS = ['mp4', 'webm', 'mov', 'mkv', 'apng'];

export const usesImageProgram = (source: string, target: string): boolean =>
  FFMPEG_IMAGES.includes(source) || FFMPEG_OUTPUTS.includes(target) || (source === 'gif' && ANIMATION_OUTPUTS.includes(target));
