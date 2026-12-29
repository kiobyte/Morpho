import yaml from 'js-yaml';
import { syntaxFailure } from './plainFailure.js';

/**
 * JavaScript numbers hold about 16 digits, so an ID such as 1234567890123456789 would come out as ...6800. Integers beyond
 * that are read as bigint here, and every writer has to pass them on digit by digit.
 */

const NEEDS_CARE = /\d{16}|\d\.\d|[eE][+-]?\d|-0\b/;

type SourceReviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
const { rawJSON, isRawJSON } = JSON as unknown as {
  rawJSON(text: string): unknown;
  isRawJSON(value: unknown): boolean;
};
export { isRawJSON };

/** The parser either gives the position, or only what stands around it. */
function mistakeAt(message: string, text: string): number | 'end' | undefined {
  if (/end of JSON input|Unterminated string/.test(message)) return 'end';
  const position = message.match(/position (\d+)/)?.[1];
  if (position !== undefined) return Number(position);
  const around = message.match(/(\.\.\.)?"([\s\S]*)"(\.\.\.)? is not valid JSON$/);
  if (!around || !(around[1] || around[3])) return undefined;
  const found = text.indexOf(around[2]);
  if (found < 0 || text.indexOf(around[2], found + 1) >= 0) return undefined;
  return around[1] ? found + 10 : around[2].length - 10;
}

/**
 * JSON writers can emit the original numeric token. Other writers pass onRounded
 * to request native numbers and be told when their printed value would change.
 */
export function parseJson(text: string, onRounded?: () => void, line = 1): unknown {
  try {
    return parseExactly(text, onRounded);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    const at = mistakeAt(err.message, text);
    const isCut = at === 'end' || (at !== undefined && at >= text.trimEnd().length);
    if (isCut) throw syntaxFailure('JSON', text, 'cut');
    const isOneLine = !text.trim().includes('\n');
    if (at === undefined && !isOneLine) throw syntaxFailure('JSON', text);
    throw syntaxFailure('JSON', text, line + (at === undefined ? 0 : text.slice(0, at).split('\n').length - 1));
  }
}

// Compare decimal values without converting the significand to a Number.
// For example, 1.20e-2 and 0.012 have the same digits and decimal point.
function decimalKey(text: string): string {
  const [mantissa, exponent] = text.split(/[eE]/);
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = (whole + fraction).replace(/^-?0*/, '');
  if (!digits) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  return digits.slice(0, end) + 'e' + (digits.length - fraction.length + Number(exponent ?? 0));
}

function parseExactly(text: string, onRounded?: () => void): unknown {
  if (!NEEDS_CARE.test(text)) return JSON.parse(text);
  const revive: SourceReviver = (_key, value, context) => {
    if (typeof value !== 'number' || !context?.source) return value;
    const token = context.source;
    if (/^-?\d+$/.test(token) && !Number.isSafeInteger(value)) return BigInt(token);
    if (token === String(value)) return value;
    if (!onRounded) return rawJSON(token);
    if (!Number.isFinite(value) || decimalKey(token) !== decimalKey(String(value))) onRounded();
    return value;
  };
  return JSON.parse(text, revive as (key: string, value: unknown) => unknown);
}

export function toJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? rawJSON(String(v)) : v), indent);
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
