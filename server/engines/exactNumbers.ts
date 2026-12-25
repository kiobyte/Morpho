import yaml from 'js-yaml';

/**
 * JavaScript numbers hold about 16 digits, so an ID such as 1234567890123456789 would come out as ...6800. Integers beyond
 * that are read as bigint here, and every writer has to pass them on digit by digit.
 */

const NEEDS_CARE = /\d{16}|[eE]\+?\d{3}/;

type SourceReviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
const rawJson = (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON;

/** `onRounded` is called for every number that cannot be kept exactly. */
export function parseJson(text: string, onRounded?: () => void): unknown {
  if (!NEEDS_CARE.test(text)) return JSON.parse(text);
  const revive: SourceReviver = (_key, value, context) => {
    if (typeof value !== 'number' || !context?.source) return value;
    if (/^-?\d+$/.test(context.source)) return Number.isSafeInteger(value) ? value : BigInt(context.source);
    const digits = context.source.replace(/[eE].*$/, '').replace(/\D/g, '').replace(/^0+|0+$/g, '');
    if (digits.length > 17 || !Number.isFinite(value)) onRounded?.();
    return value;
  };
  return JSON.parse(text, revive as (key: string, value: unknown) => unknown);
}

export function toJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? rawJson(String(v)) : v), indent);
}

const plainInt = (yaml as unknown as { types: { int: yaml.Type } }).types.int;

function parseYamlInt(text: string): number | bigint {
  const value = plainInt.construct(text) as number;
  if (Number.isSafeInteger(value)) return value;
  const digits = text.replace(/_/g, '').replace(/^\+/, '');
  return digits.startsWith('-') ? -BigInt(digits.slice(1)) : BigInt(digits);
}

/** The usual YAML types, with integers of any length. */
export const EXACT_YAML = yaml.DEFAULT_SCHEMA.extend({
  implicit: [
    new yaml.Type('tag:yaml.org,2002:int', {
      kind: 'scalar',
      resolve: plainInt.resolve,
      construct: parseYamlInt,
      predicate: (value) => typeof value === 'bigint' || Boolean((plainInt.predicate as (v: unknown) => boolean)(value)),
      represent: (value) => String(value),
    }),
  ],
});
