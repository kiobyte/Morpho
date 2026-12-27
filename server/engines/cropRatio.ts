import type { CropAspectPreset, CropGravity } from '../../shared/types.js';

const ASPECT_RATIO_PRESETS: Record<Exclude<CropAspectPreset, 'none' | 'custom'>, number> = {
  '1:1': 1,
  '4:3': 4 / 3,
  '3:2': 3 / 2,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '3:4': 3 / 4,
  '4:5': 4 / 5,
};

/** Width divided by height; null when nothing is to be cropped, or what was typed is no ratio. */
export function parseCropAspectRatio(
  aspect?: CropAspectPreset,
  customRatio?: string
): number | null {
  if (!aspect || aspect === 'none') return null;
  if (aspect !== 'custom') {
    return ASPECT_RATIO_PRESETS[aspect] ?? null;
  }
  const raw = (customRatio ?? '').trim();
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*[:/xX×]\s*(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const w = Number.parseFloat(match[1]);
  const h = Number.parseFloat(match[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const ratio = w / h;
  if (ratio < 0.1 || ratio > 10) return null;
  return ratio;
}

/** The largest part of a picture that has this ratio. */
export function computeCropRect(
  width: number,
  height: number,
  targetRatio: number,
  gravity: CropGravity = 'center'
): { left: number; top: number; width: number; height: number } {
  const currentRatio = width / height;
  let cropW = width;
  let cropH = height;

  if (currentRatio > targetRatio) {
    cropH = height;
    cropW = Math.max(1, Math.min(width, Math.round(height * targetRatio)));
  } else {
    cropW = width;
    cropH = Math.max(1, Math.min(height, Math.round(width / targetRatio)));
  }

  let left = Math.floor((width - cropW) / 2);
  let top = Math.floor((height - cropH) / 2);

  if (gravity === 'top') top = 0;
  else if (gravity === 'bottom') top = Math.max(0, height - cropH);
  else if (gravity === 'left') left = 0;
  else if (gravity === 'right') left = Math.max(0, width - cropW);

  return { left, top, width: cropW, height: cropH };
}
