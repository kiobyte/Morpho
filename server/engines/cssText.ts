/** Formats and minifies CSS without a full grammar: only blocks, statements, strings, comments and url() matter. */

type Node =
  | { type: 'comment'; text: string }
  | { type: 'statement'; text: string }
  | { type: 'rule'; prelude: string; children: Node[] };

/** Strings, comments and unquoted url(), whose content is never touched. */
const OPAQUE = /"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\/\*[\s\S]*?(?:\*\/|$)|\burl\(\s*(?!["'\s])(?:[^)\\]|\\[\s\S])*\)|\\[\s\S]/giy;

function opaqueAt(css: string, index: number): string | null {
  // "url(" only counts as such at the start of a word
  if (/u/i.test(css[index]) && /[\w-]/.test(css[index - 1] ?? '')) return null;
  OPAQUE.lastIndex = index;
  return OPAQUE.exec(css)?.[0] ?? null;
}

function parse(css: string): { nodes: Node[]; balanced: boolean } {
  let pos = 0;
  let balanced = true;

  const readBlock = (depth: number): Node[] => {
    const nodes: Node[] = [];
    let text = '';
    let parens = 0;
    let valueBraces = 0; // --custom: { ... } holds braces that are no rule
    const flush = () => {
      if (text.trim()) nodes.push({ type: 'statement', text: text.trim() });
      text = '';
      parens = 0;
      valueBraces = 0;
    };
    while (pos < css.length) {
      const opaque = opaqueAt(css, pos);
      if (opaque) {
        pos += opaque.length;
        if (opaque.startsWith('/*') && !text.trim()) nodes.push({ type: 'comment', text: opaque });
        else text += opaque;
        continue;
      }
      const ch = css[pos++];
      const isCustomProperty = /^\s*--[\w-]+\s*:/.test(text);
      if (ch === '(' || ch === '[') parens++;
      else if (ch === ')' || ch === ']') parens = Math.max(0, parens - 1);
      if (ch === '{' && isCustomProperty) valueBraces++;
      else if (ch === '}' && valueBraces > 0) valueBraces--;
      else if (ch === '{' && parens === 0) {
        const prelude = text.trim();
        text = '';
        nodes.push({ type: 'rule', prelude, children: readBlock(depth + 1) });
        continue;
      } else if (ch === '}') {
        flush();
        if (depth > 0) return nodes;
        balanced = false; // one too many: go on after it
        continue;
      } else if (ch === ';' && parens === 0 && valueBraces === 0) {
        flush();
        continue;
      }
      text += ch;
    }
    flush();
    if (depth > 0) balanced = false;
    return nodes;
  };

  return { nodes: readBlock(0), balanced };
}

/** Applies `change` to everything between strings, comments and url(). */
function mapPlain(text: string, change: (plain: string) => string, comment: (text: string) => string): string {
  const kept: string[] = [];
  let plain = '';
  for (let i = 0; i < text.length; ) {
    const opaque = opaqueAt(text, i);
    if (opaque) {
      const value = opaque.startsWith('/*') ? comment(opaque) : opaque;
      if (value.trim()) {
        plain += '\u0000';
        kept.push(value);
      } else {
        plain += value;
      }
      i += opaque.length;
    } else {
      plain += text[i++];
    }
  }
  return change(plain).replace(/\u0000/g, () => kept.shift()!);
}

const tidySpaces = (text: string) => text.replace(/\s+/g, ' ').replace(/([([]) /g, '$1').replace(/ ([)\]])/g, '$1');

/** `:hover` and `:is(a, b)` keep their colon as it is; only combinators and commas are spaced. */
function formatPrelude(prelude: string, pretty: boolean): string {
  const isAtRule = prelude.startsWith('@');
  return mapPlain(
    prelude,
    (plain) => {
      let text = tidySpaces(plain).trim().replace(/ ?, ?/g, pretty ? ', ' : ',');
      if (isAtRule) return text.replace(/(\([\w-]+) ?: ?/g, pretty ? '$1: ' : '$1:');
      // Combinators stand outside of parentheses and brackets; inside there are formulas such as 2n + 1
      let depth = 0;
      text = text.replace(/[([]|[)\]]| ?[>+~] ?|, /g, (part) => {
        if (part === '(' || part === '[') depth++;
        else if (part === ')' || part === ']') depth--;
        else if (depth === 0) return part === ', ' ? ',\n' : pretty ? ` ${part.trim()} ` : part.trim();
        return part;
      });
      return text.trim();
    },
    (comment) => (pretty ? comment : '')
  );
}

function formatStatement(statement: string, pretty: boolean): string {
  if (statement.startsWith('@')) return formatPrelude(statement, pretty);
  const colon = statement.indexOf(':');
  if (colon < 0) return statement;
  const property = statement.slice(0, colon).trim();
  const raw = statement.slice(colon + 1).trim();
  // Scripts may read custom properties, so their value stays exactly as it is
  const value = property.startsWith('--')
    ? raw
    : mapPlain(
        raw,
        (plain) => {
          const text = tidySpaces(plain).trim().replace(/ ?, ?/g, pretty ? ', ' : ',');
          return pretty ? text.replace(/ ?! ?(?=[a-z]+$)/i, ' !') : text.replace(/ ?! ?(?=[a-z]+$)/i, '!');
        },
        (comment) => (pretty ? comment : ' ')
      );
  return pretty ? `${property}: ${value}` : `${property}:${value}`;
}

function print(nodes: Node[], unit: string, level: number): string {
  const indent = unit.repeat(level);
  let out = '';
  nodes.forEach((node, i) => {
    const previous = nodes[i - 1];
    if (previous && previous.type !== 'comment' && (node.type === 'rule' || previous.type === 'rule')) out += '\n';
    if (node.type === 'comment') out += `${indent}${node.text}\n`;
    else if (node.type === 'statement') out += `${indent}${formatStatement(node.text, true)};\n`;
    else {
      const prelude = formatPrelude(node.prelude, true).replace(/\n/g, `\n${indent}`);
      const body = print(node.children, unit, level + 1);
      out += body ? `${indent}${prelude} {\n${body}${indent}}\n` : `${indent}${prelude} {}\n`;
    }
  });
  return out;
}

function pack(nodes: Node[]): string {
  return nodes
    .map((node, i) => {
      if (node.type === 'comment') return node.text.startsWith('/*!') ? node.text : '';
      const isLast = !nodes.slice(i + 1).some((n) => n.type !== 'comment' || n.text.startsWith('/*!'));
      if (node.type === 'statement') return `${formatStatement(node.text, false)}${isLast ? '' : ';'}`;
      return `${formatPrelude(node.prelude, false)}{${pack(node.children)}}`;
    })
    .join('');
}

export function formatCss(css: string, indent: number | null): { text: string; balanced: boolean } {
  const { nodes, balanced } = parse(css);
  const lastIsStatement = nodes[nodes.length - 1]?.type === 'statement';
  const text = indent === null ? pack(nodes) + (lastIsStatement ? ';' : '') : print(nodes, ' '.repeat(indent), 0);
  return { text, balanced };
}
