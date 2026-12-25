import type { FormatCategory, FormatDefinition } from '../../shared/types';

/** The formats the server knows, once it has answered. */
const known = new Map<string, FormatDefinition>();

export function rememberFormats(formats: FormatDefinition[]): void {
  for (const format of formats) known.set(format.id, format);
}

export const formatOf = (id: string): FormatDefinition | undefined => known.get(id);
export const labelOf = (id: string): string => known.get(id)?.label ?? id.toUpperCase();
export const categoryOf = (id: string): FormatCategory => known.get(id)?.category ?? 'data';
