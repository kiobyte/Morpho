import type { FormatCategory } from '../../shared/types';

/**
 * The colours of a Morpho wing come from its structure, not from pigment: layers a few hundred nanometres apart reflect one
 * wavelength and swallow the others. Every family of formats gets a wavelength of its own.
 */
export const WAVELENGTH: Record<FormatCategory, number> = {
  code: 430,
  image: 468,
  data: 498,
  document: 536,
  archive: 580,
  video: 606,
  audio: 650,
};

/** What a layer made for this wavelength (nm) looks like; close to the spectrum, but within reach of a screen. */
export const SPECTRUM: Array<[number, string]> = [
  [395, '#5a18c9'],
  [430, '#7a45ff'],
  [468, '#1c4dff'],
  [498, '#00a6e8'],
  [536, '#0fbe7c'],
  [580, '#f7b500'],
  [606, '#ff7418'],
  [650, '#fb2d62'],
  [690, '#c4128a'],
];

/** Formats of one family differ by a few nanometres, so that turning a PNG into a WebP can be seen as well. */
export function wavelengthOf(format: string, category: FormatCategory): number {
  let sum = 0;
  for (const letter of format) sum = (sum * 31 + letter.charCodeAt(0)) % 997;
  return WAVELENGTH[category] + (sum % 5) * 7 - 14;
}
