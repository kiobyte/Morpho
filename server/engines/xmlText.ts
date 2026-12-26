import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import { syntaxFailure } from './plainFailure.js';
import { uniqueName } from './spreadsheet.js';

const DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';

/** The parser itself reads half a file without a word. Smaller slips, such as a lone "&", do no harm. */
function assertComplete(raw: string): void {
  const result = XMLValidator.validate(raw, { allowBooleanAttributes: true });
  if (result === true) return;
  const { code, msg, line } = result.err;
  const isCut = /^(Unclosed tag|Invalid '\[)/.test(msg) || raw.lastIndexOf('<') > raw.lastIndexOf('>');
  if (isCut || code === 'InvalidTag' || /^Start tag/.test(msg)) throw syntaxFailure('XML', raw, isCut ? 'cut' : line);
}

export function parseXml(raw: string): unknown {
  assertComplete(raw);
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
    htmlEntities: true, // also what decodes &#20013;
  }).parse(raw);
}

type OrderedNode = Record<string, unknown> & { ':@'?: Record<string, string> };

/** Pretty-prints elements that only hold elements; anything with text in it is kept to the letter. */
function writeNodes(nodes: OrderedNode[], indent: string | null, depth: number): string {
  const line = (text: string) => (indent === null ? text : `${indent.repeat(depth)}${text}\n`);
  return nodes
    .map((node) => {
      const name = Object.keys(node).find((k) => k !== ':@')!;
      if (name === '#text') return indent === null ? String(node[name]) : '';
      const children = node[name] as OrderedNode[];
      if (name === '#comment') return line(`<!--${String(children[0]?.['#text'] ?? '')}-->`);
      if (name === '#cdata') return line(`<![CDATA[${String(children[0]?.['#text'] ?? '')}]]>`);
      const attributes = Object.entries(node[':@'] ?? {})
        .map(([k, v]) => ` ${k.slice(2)}="${String(v).replace(/"/g, '&quot;')}"`)
        .join('');
      if (name.startsWith('?')) return line(`<${name}${attributes}?>`);
      if (children.length === 0) return line(`<${name}${attributes}/>`);
      const hasText = children.some((c) => '#cdata' in c || ('#text' in c && String(c['#text']).trim() !== ''));
      const hasOnlySpace = children.every((c) => '#text' in c);
      const keepAsIs = hasText || hasOnlySpace || node[':@']?.['@_xml:space'] === 'preserve';
      if (indent === null || keepAsIs) return line(`<${name}${attributes}>${writeNodes(children, null, 0)}</${name}>`);
      return `${line(`<${name}${attributes}>`)}${writeNodes(children, indent, depth + 1)}${line(`</${name}>`)}`;
    })
    .join('');
}

/** XML to XML: same elements in the same order, with comments, CDATA, entities and DOCTYPE; only the layout changes. */
export function reformatXml(raw: string, indent: number | null): string {
  assertComplete(raw);
  const nodes = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    processEntities: false,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    commentPropName: '#comment',
    cdataPropName: '#cdata',
  }).parse(raw) as OrderedNode[];
  const doctype = raw.match(/<!DOCTYPE\s[^[>]*(?:\[[\s\S]*?\]\s*)?>/i)?.[0];
  const body = nodes.filter((n) => !('?xml' in n) && !('#text' in n));
  return `${DECLARATION}${doctype ? `${doctype}\n` : ''}${writeNodes(body, indent === null ? null : ' '.repeat(indent), 0)}`;
}

const NAME_START =
  'A-Z_a-z\\xC0-\\xD6\\xD8-\\xF6\\xF8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
const NOT_NAME_CHAR = new RegExp(`[^${NAME_START}\\-.0-9\\xB7\\u0300-\\u036F\\u203F\\u2040]`, 'gu');
const STARTS_NAME = new RegExp(`^[${NAME_START}]`, 'u');
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g; // not allowed in XML at all

export function buildXml(data: unknown, indent: number | null): { text: string; renamedKeys: string[] } {
  const renamed = new Set<string>();
  // A prefix is only valid where it has been declared, as in data that came from XML
  const keepsPrefixes = /"@_xmlns/.test(JSON.stringify(data) ?? '');

  const elementName = (key: string): string => {
    const clean = (part: string) => part.replace(NOT_NAME_CHAR, '_');
    const prefixed = keepsPrefixes ? key.match(/^([^:]+):([^:]+)$/) : null;
    const name = prefixed ? `${clean(prefixed[1])}:${clean(prefixed[2])}` : clean(key);
    return STARTS_NAME.test(name) ? name : `_${name}`;
  };

  const toTree = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((v) => (Array.isArray(v) ? { item: toTree(v) } : toTree(v)));
    if (value && typeof value === 'object') {
      const used = new Set(['__proto__']); // an object cannot hold that name like any other
      const tree: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) {
        if (key === '#text') {
          tree[key] = toTree(child);
          continue;
        }
        const isAttribute = key.startsWith('@_') && (child === null || typeof child !== 'object');
        const plainKey = isAttribute ? key.slice(2) : key;
        const wanted = elementName(plainKey);
        let name = isAttribute ? `@_${wanted}` : wanted;
        if (used.has(name)) name = uniqueName(name, new Set([...used].map((n) => n.toLowerCase())));
        used.add(name);
        if (name !== key) renamed.add(plainKey);
        tree[name] = Array.isArray(child) && child.length === 0 ? '' : toTree(child);
      }
      return tree;
    }
    if (value === null || value === undefined) return '';
    return typeof value === 'string' ? value.replace(CONTROL_CHARS, '') : value;
  };

  const tree = toTree(data);
  const keys = tree && typeof tree === 'object' && !Array.isArray(tree) ? Object.keys(tree) : [];
  // XML has exactly one root element
  const hasRoot = keys.length === 1 && !keys[0].startsWith('@_') && keys[0] !== '#text' && !Array.isArray((tree as TreeRoot)[keys[0]]);
  const root = hasRoot ? tree : { root: Array.isArray(tree) ? { item: tree } : tree };
  const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    suppressBooleanAttributes: false,
    format: indent !== null,
    indentBy: ' '.repeat(indent ?? 0),
  });
  return { text: `${DECLARATION}${builder.build(root)}`, renamedKeys: [...renamed] };
}

type TreeRoot = Record<string, unknown>;
