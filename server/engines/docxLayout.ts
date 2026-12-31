import { XMLParser, XMLValidator } from 'fast-xml-parser';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { nanoid } from 'nanoid';
import type { ConversionOptions } from '../../shared/types.js';
import { wordPictureSizes } from './documentPictures.js';
import { renderOoxmlChartToSvg } from './ooxmlCharts.js';
import { DAMAGED_FILE } from './plainFailure.js';
import { fitTablesOf, PAPER, printLook } from './printLayout.js';
import { htmlOpening } from './textLanguage.js';
import { assertSoundZip } from './zipCheck.js';

interface OrderedNode {
  ':@'?: Record<string, string>;
  '#text'?: string | number;
  [tag: string]: unknown;
}

interface HeaderFooterSlots {
  left: HeaderFooterToken[];
  center: HeaderFooterToken[];
  right: HeaderFooterToken[];
  hasUnsupportedVisuals: boolean;
}

type HeaderFooterToken = { kind: 'text'; value: string } | { kind: 'page' } | { kind: 'pages' };

interface DocxSectionMeta {
  widthMm: number;
  heightMm: number;
  landscape: boolean;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  columns: number;
  titlePage: boolean;
  sectionType: 'nextPage' | 'continuous' | 'evenPage' | 'oddPage';
  hasEvenHeaderFooter: boolean;
  headerDefault?: HeaderFooterSlots;
  footerDefault?: HeaderFooterSlots;
  headerFirst?: HeaderFooterSlots;
  footerFirst?: HeaderFooterSlots;
}

interface SentinelValue {
  html: string;
  text: string;
  block: boolean;
}

export interface PreparedDocx {
  /** Clean HTML fragment (body content with MathML, charts, textboxes, and section wrappers) for HTML/MD/TXT/JSON. */
  bodyHtml: string;
  /** Plain-text-friendly HTML where math uses readable text instead of MathML (ideal for MD/TXT/JSON extraction). */
  textFriendlyHtml: string;
  /** Full print-ready HTML document with @page sizes, margins, headers/footers, landscape sections, and MathML. */
  buildPdfHtml: (title: string, theme?: ConversionOptions['pdfTheme'], pageSize?: ConversionOptions['pageSize']) => string;
  /** Accurate warnings for features that cannot be fully represented without LibreOffice. */
  warnings: string[];
}

const orderedParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: false,
  parseTagValue: false,
  processEntities: false,
});

const plainParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
});

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function localName(tag: string): string {
  const colon = tag.indexOf(':');
  return colon >= 0 ? tag.slice(colon + 1) : tag;
}

function tagOf(node: OrderedNode): string | undefined {
  return Object.keys(node).find((k) => k !== ':@' && k !== '#text');
}

function childrenOf(node: OrderedNode, key: string): OrderedNode[] {
  const val = node[key];
  return Array.isArray(val) ? (val as OrderedNode[]) : [];
}

function decodeBasicXmlEntities(s: string): string {
  return s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|quot|apos|amp));/g, (all, hex?: string, dec?: string, named?: string) => {
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
    }
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
    }
    switch (named) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'amp': return '&';
      default: return all;
    }
  });
}

function findBalancedElements(
  xml: string,
  tagName: string,
  includeSelfClosing = false
): Array<{ start: number; end: number; text: string }> {
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRegex = new RegExp(`<(\\/?)${escapedTag}(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>`, 'g');
  const spans: Array<{ start: number; end: number; text: string }> = [];
  let depth = 0;
  let openStart = -1;
  for (const m of xml.matchAll(tagRegex)) {
    const token = m[0];
    const isClose = m[1] === '/';
    const isSelfClosing = !isClose && token.endsWith('/>');
    if (isSelfClosing) {
      if (includeSelfClosing && depth === 0) {
        const start = m.index!;
        const end = start + token.length;
        spans.push({ start, end, text: token });
      }
      continue;
    }
    if (!isClose) {
      if (depth === 0) openStart = m.index!;
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0 && openStart >= 0) {
        const end = m.index! + token.length;
        spans.push({ start: openStart, end, text: xml.slice(openStart, end) });
        openStart = -1;
      }
    }
  }
  return spans;
}

function attrOf(node: OrderedNode, name: string): string | undefined {
  const attrs = node[':@'];
  if (!attrs) return undefined;
  if (attrs[`@_${name}`] !== undefined) return decodeBasicXmlEntities(String(attrs[`@_${name}`]));
  for (const [k, v] of Object.entries(attrs)) {
    const clean = k.startsWith('@_') ? k.slice(2) : k;
    if (localName(clean) === name) return decodeBasicXmlEntities(String(v));
  }
  return undefined;
}

function findChild(nodes: OrderedNode[], name: string): { node: OrderedNode; key: string } | undefined {
  for (const node of nodes) {
    const key = tagOf(node);
    if (key && localName(key) === name) return { node, key };
  }
  return undefined;
}

function findChildren(nodes: OrderedNode[], name: string): Array<{ node: OrderedNode; key: string }> {
  const out: Array<{ node: OrderedNode; key: string }> = [];
  for (const node of nodes) {
    const key = tagOf(node);
    if (key && localName(key) === name) out.push({ node, key });
  }
  return out;
}

function collectOrderedText(nodes: OrderedNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node['#text'] !== undefined) {
      out += decodeBasicXmlEntities(String(node['#text']));
      continue;
    }
    const key = tagOf(node);
    if (!key) continue;
    const lname = localName(key);
    if (lname === 'tab') out += '\t';
    else if (lname === 'br') out += '\n';
    else out += collectOrderedText(childrenOf(node, key));
  }
  return out;
}

const MATH_OPERATORS = new Set([
  '+', '-', '−', '±', '∓', '×', '÷', '·', '∗', '*', '/', '=', '≠', '≈', '≡', '≤', '≥', '<', '>',
  '(', ')', '[', ']', '{', '}', '|', '‖', ',', ';', ':', '!', '′', '″', '∑', '∏', '∫', '∬', '∭',
  '∮', '⋃', '⋂', '∂', '∇', '∈', '∉', '⊂', '⊃', '⊆', '⊇', '∪', '∩', '→', '←', '↔', '⇒', '⇐', '⇔',
  '∀', '∃', '¬', '∧', '∨', '⊥', '∥', '∠', '∼', '≅', '∝', '°',
]);

function tokenizeMathRun(raw: string, normalText: boolean): string {
  if (!raw) return '';
  if (normalText || /[\u3000-\u9fff\uac00-\ud7a3]/.test(raw) || /\s{2,}/.test(raw)) {
    return `<mtext>${escapeHtml(raw)}</mtext>`;
  }
  const parts: string[] = [];
  const regex = /(\d+(?:\.\d+)?|[A-Za-z\u0370-\u03ff]+|\s+|.)/g;
  for (const [token] of raw.matchAll(regex)) {
    if (/^\s+$/.test(token)) continue;
    if (/^\d/.test(token)) {
      parts.push(`<mn>${escapeHtml(token)}</mn>`);
    } else if (/^[A-Za-z\u0370-\u03ff]+$/.test(token)) {
      if (token.length === 1) {
        parts.push(`<mi>${escapeHtml(token)}</mi>`);
      } else if (/^(?:sin|cos|tan|cot|sec|csc|log|ln|exp|lim|max|min|sup|inf|det|mod|gcd|lcm|arcsin|arccos|arctan|sinh|cosh|tanh)$/i.test(token)) {
        parts.push(`<mi mathvariant="normal">${escapeHtml(token)}</mi>`);
      } else {
        for (const ch of token) parts.push(`<mi>${escapeHtml(ch)}</mi>`);
      }
    } else if (MATH_OPERATORS.has(token)) {
      parts.push(`<mo>${escapeHtml(token)}</mo>`);
    } else {
      parts.push(`<mtext>${escapeHtml(token)}</mtext>`);
    }
  }
  return parts.join('');
}

function ommlNodesToMath(nodes: OrderedNode[], display: boolean): { mathml: string; text: string } {
  const mlParts: string[] = [];
  const txtParts: string[] = [];

  for (const node of nodes) {
    const key = tagOf(node);
    if (!key) continue;
    const lname = localName(key);
    const kids = childrenOf(node, key);

    switch (lname) {
      case 'oMathPara':
      case 'oMath':
      case 'e':
      case 'num':
      case 'den':
      case 'sup':
      case 'sub':
      case 'deg':
      case 'lim':
      case 'fName':
      case 'box':
      case 'borderBox':
      case 'phant': {
        const inner = ommlNodesToMath(kids, display);
        mlParts.push(inner.mathml);
        txtParts.push(inner.text);
        break;
      }
      case 'r': {
        const rPr = findChild(kids, 'rPr');
        const prKids = rPr ? childrenOf(rPr.node, rPr.key) : [];
        const isNormal = Boolean(findChild(prKids, 'nor')) || attrOf(findChild(prKids, 'sty')?.node ?? {}, 'val') === 'p';
        const text = kids
          .filter((k) => {
            const tk = tagOf(k);
            return tk && localName(tk) === 't';
          })
          .map((k) => collectOrderedText(childrenOf(k, tagOf(k)!)))
          .join('');
        if (text) {
          mlParts.push(tokenizeMathRun(text, isNormal));
          txtParts.push(text);
        }
        break;
      }
      case 'f': {
        const fPr = findChild(kids, 'fPr');
        const typeVal = attrOf(findChild(fPr ? childrenOf(fPr.node, fPr.key) : [], 'type')?.node ?? {}, 'val');
        const numNode = findChild(kids, 'num');
        const denNode = findChild(kids, 'den');
        const num = numNode ? ommlNodesToMath(childrenOf(numNode.node, numNode.key), display) : { mathml: '', text: '' };
        const den = denNode ? ommlNodesToMath(childrenOf(denNode.node, denNode.key), display) : { mathml: '', text: '' };
        const thickness = typeVal === 'noBar' ? ' linethickness="0"' : '';
        mlParts.push(`<mfrac${thickness}><mrow>${num.mathml}</mrow><mrow>${den.mathml}</mrow></mfrac>`);
        const wrap = (s: string) => (/[+\-*/\s]/.test(s.trim()) ? `(${s.trim()})` : s.trim());
        txtParts.push(`${wrap(num.text)}/${wrap(den.text)}`);
        break;
      }
      case 'rad': {
        const radPr = findChild(kids, 'radPr');
        const degHideNode = findChild(radPr ? childrenOf(radPr.node, radPr.key) : [], 'degHide');
        const degHideVal = degHideNode ? (attrOf(degHideNode.node, 'val') ?? '1').toLowerCase() : '0';
        const degHidden = Boolean(degHideNode) && degHideVal !== '0' && degHideVal !== 'false';
        const degNode = findChild(kids, 'deg');
        const eNode = findChild(kids, 'e');
        const deg = degNode ? ommlNodesToMath(childrenOf(degNode.node, degNode.key), display) : { mathml: '', text: '' };
        const body = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        if (degHidden || !deg.text.trim()) {
          mlParts.push(`<msqrt><mrow>${body.mathml}</mrow></msqrt>`);
          txtParts.push(`√(${body.text.trim()})`);
        } else {
          mlParts.push(`<mroot><mrow>${body.mathml}</mrow><mrow>${deg.mathml}</mrow></mroot>`);
          txtParts.push(`${deg.text.trim()}√(${body.text.trim()})`);
        }
        break;
      }
      case 'sSup': {
        const eNode = findChild(kids, 'e');
        const supNode = findChild(kids, 'sup');
        const base = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        const sup = supNode ? ommlNodesToMath(childrenOf(supNode.node, supNode.key), display) : { mathml: '', text: '' };
        mlParts.push(`<msup><mrow>${base.mathml}</mrow><mrow>${sup.mathml}</mrow></msup>`);
        const s = sup.text.trim();
        txtParts.push(`${base.text}^${s.length > 1 ? `(${s})` : s}`);
        break;
      }
      case 'sSub': {
        const eNode = findChild(kids, 'e');
        const subNode = findChild(kids, 'sub');
        const base = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        const sub = subNode ? ommlNodesToMath(childrenOf(subNode.node, subNode.key), display) : { mathml: '', text: '' };
        mlParts.push(`<msub><mrow>${base.mathml}</mrow><mrow>${sub.mathml}</mrow></msub>`);
        const s = sub.text.trim();
        txtParts.push(`${base.text}_${s.length > 1 ? `(${s})` : s}`);
        break;
      }
      case 'sSubSup': {
        const eNode = findChild(kids, 'e');
        const subNode = findChild(kids, 'sub');
        const supNode = findChild(kids, 'sup');
        const base = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        const sub = subNode ? ommlNodesToMath(childrenOf(subNode.node, subNode.key), display) : { mathml: '', text: '' };
        const sup = supNode ? ommlNodesToMath(childrenOf(supNode.node, supNode.key), display) : { mathml: '', text: '' };
        mlParts.push(`<msubsup><mrow>${base.mathml}</mrow><mrow>${sub.mathml}</mrow><mrow>${sup.mathml}</mrow></msubsup>`);
        txtParts.push(`${base.text}_(${sub.text.trim()})^(${sup.text.trim()})`);
        break;
      }
      case 'sPre': {
        const subNode = findChild(kids, 'sub');
        const supNode = findChild(kids, 'sup');
        const eNode = findChild(kids, 'e');
        const sub = subNode ? ommlNodesToMath(childrenOf(subNode.node, subNode.key), display) : { mathml: '', text: '' };
        const sup = supNode ? ommlNodesToMath(childrenOf(supNode.node, supNode.key), display) : { mathml: '', text: '' };
        const base = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        mlParts.push(`<mmultiscripts><mrow>${base.mathml}</mrow><mprescripts/><mrow>${sub.mathml}</mrow><mrow>${sup.mathml}</mrow></mmultiscripts>`);
        txtParts.push(`_${sub.text.trim()}^${sup.text.trim()}${base.text}`);
        break;
      }
      case 'nary': {
        const pr = findChild(kids, 'naryPr');
        const prKids = pr ? childrenOf(pr.node, pr.key) : [];
        const chr = attrOf(findChild(prKids, 'chr')?.node ?? {}, 'val') ?? '∫';
        const limLoc = attrOf(findChild(prKids, 'limLoc')?.node ?? {}, 'val');
        const subNode = findChild(kids, 'sub');
        const supNode = findChild(kids, 'sup');
        const eNode = findChild(kids, 'e');
        const sub = subNode ? ommlNodesToMath(childrenOf(subNode.node, subNode.key), display) : { mathml: '', text: '' };
        const sup = supNode ? ommlNodesToMath(childrenOf(supNode.node, supNode.key), display) : { mathml: '', text: '' };
        const body = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        const op = `<mo largeop="true">${escapeHtml(chr)}</mo>`;
        const useUnderOver = limLoc === 'undOvr' || (display && limLoc !== 'subSup' && /[∑∏⋃⋂]/.test(chr));
        let head = op;
        if (sub.mathml && sup.mathml) {
          head = useUnderOver
            ? `<munderover>${op}<mrow>${sub.mathml}</mrow><mrow>${sup.mathml}</mrow></munderover>`
            : `<msubsup>${op}<mrow>${sub.mathml}</mrow><mrow>${sup.mathml}</mrow></msubsup>`;
        } else if (sub.mathml) {
          head = useUnderOver ? `<munder>${op}<mrow>${sub.mathml}</mrow></munder>` : `<msub>${op}<mrow>${sub.mathml}</mrow></msub>`;
        } else if (sup.mathml) {
          head = useUnderOver ? `<mover>${op}<mrow>${sup.mathml}</mrow></mover>` : `<msup>${op}<mrow>${sup.mathml}</mrow></msup>`;
        }
        mlParts.push(`<mrow>${head}<mrow>${body.mathml}</mrow></mrow>`);
        const subTxt = sub.text.trim() ? `_{${sub.text.trim()}}` : '';
        const supTxt = sup.text.trim() ? `^{${sup.text.trim()}}` : '';
        txtParts.push(`${chr}${subTxt}${supTxt} ${body.text.trim()}`);
        break;
      }
      case 'd': {
        const pr = findChild(kids, 'dPr');
        const prKids = pr ? childrenOf(pr.node, pr.key) : [];
        const beg = attrOf(findChild(prKids, 'begChr')?.node ?? {}, 'val') ?? '(';
        const end = attrOf(findChild(prKids, 'endChr')?.node ?? {}, 'val') ?? ')';
        const sep = attrOf(findChild(prKids, 'sepChr')?.node ?? {}, 'val') ?? '|';
        const elems = findChildren(kids, 'e').map(({ node: n, key: k }) => ommlNodesToMath(childrenOf(n, k), display));
        const innerMl =
          elems.length === 1
            ? elems[0].mathml
            : elems.map((el) => `<mrow>${el.mathml}</mrow>`).join(sep ? `<mo>${escapeHtml(sep)}</mo>` : '');
        mlParts.push(
          `<mrow>${beg ? `<mo stretchy="true">${escapeHtml(beg)}</mo>` : ''}${innerMl}${end ? `<mo stretchy="true">${escapeHtml(end)}</mo>` : ''}</mrow>`
        );
        txtParts.push(`${beg}${elems.map((el) => el.text).join(sep)}${end}`);
        break;
      }
      case 'm': {
        const rows = findChildren(kids, 'mr').map(({ node: rNode, key: rKey }) =>
          findChildren(childrenOf(rNode, rKey), 'e').map(({ node: cNode, key: cKey }) => ommlNodesToMath(childrenOf(cNode, cKey), display))
        );
        mlParts.push(`<mtable>${rows.map((r) => `<mtr>${r.map((c) => `<mtd>${c.mathml}</mtd>`).join('')}</mtr>`).join('')}</mtable>`);
        txtParts.push(`[${rows.map((r) => r.map((c) => c.text.trim()).join(', ')).join('; ')}]`);
        break;
      }
      case 'eqArr': {
        const lines = findChildren(kids, 'e').map(({ node: n, key: k }) => ommlNodesToMath(childrenOf(n, k), display));
        mlParts.push(`<mtable>${lines.map((l) => `<mtr><mtd>${l.mathml}</mtd></mtr>`).join('')}</mtable>`);
        txtParts.push(lines.map((l) => l.text.trim()).filter(Boolean).join('; '));
        break;
      }
      case 'acc': {
        const pr = findChild(kids, 'accPr');
        const chr = attrOf(findChild(pr ? childrenOf(pr.node, pr.key) : [], 'chr')?.node ?? {}, 'val') ?? '\u0302';
        const eNode = findChild(kids, 'e');
        const body = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        mlParts.push(`<mover accent="true"><mrow>${body.mathml}</mrow><mo>${escapeHtml(chr)}</mo></mover>`);
        txtParts.push(body.text);
        break;
      }
      case 'bar': {
        const pr = findChild(kids, 'barPr');
        const pos = attrOf(findChild(pr ? childrenOf(pr.node, pr.key) : [], 'pos')?.node ?? {}, 'val');
        const eNode = findChild(kids, 'e');
        const body = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        mlParts.push(pos === 'bot' ? `<munder><mrow>${body.mathml}</mrow><mo>_</mo></munder>` : `<mover><mrow>${body.mathml}</mrow><mo>&#x00AF;</mo></mover>`);
        txtParts.push(body.text);
        break;
      }
      case 'limLow':
      case 'limUpp': {
        const eNode = findChild(kids, 'e');
        const limNode = findChild(kids, 'lim');
        const base = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        const lim = limNode ? ommlNodesToMath(childrenOf(limNode.node, limNode.key), display) : { mathml: '', text: '' };
        const tag = lname === 'limLow' ? 'munder' : 'mover';
        mlParts.push(`<${tag}><mrow>${base.mathml}</mrow><mrow>${lim.mathml}</mrow></${tag}>`);
        txtParts.push(`${base.text}(${lim.text.trim()})`);
        break;
      }
      case 'func': {
        const fnNode = findChild(kids, 'fName');
        const eNode = findChild(kids, 'e');
        const fn = fnNode ? ommlNodesToMath(childrenOf(fnNode.node, fnNode.key), display) : { mathml: '', text: '' };
        const arg = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        mlParts.push(`<mrow>${fn.mathml}<mo>&#x2061;</mo><mrow>${arg.mathml}</mrow></mrow>`);
        txtParts.push(`${fn.text.trim()} ${arg.text.trim()}`);
        break;
      }
      case 'groupChr': {
        const pr = findChild(kids, 'groupChrPr');
        const prKids = pr ? childrenOf(pr.node, pr.key) : [];
        const chr = attrOf(findChild(prKids, 'chr')?.node ?? {}, 'val') ?? '⏟';
        const pos = attrOf(findChild(prKids, 'pos')?.node ?? {}, 'val');
        const eNode = findChild(kids, 'e');
        const body = eNode ? ommlNodesToMath(childrenOf(eNode.node, eNode.key), display) : { mathml: '', text: '' };
        const tag = pos === 'top' ? 'mover' : 'munder';
        mlParts.push(`<${tag}><mrow>${body.mathml}</mrow><mo stretchy="true">${escapeHtml(chr)}</mo></${tag}>`);
        txtParts.push(body.text);
        break;
      }
      default: {
        // Ignore property elements (*Pr) and traverse any other math wrapper
        if (lname.endsWith('Pr')) break;
        const inner = ommlNodesToMath(kids, display);
        mlParts.push(inner.mathml);
        txtParts.push(inner.text);
      }
    }
  }

  return { mathml: mlParts.join(''), text: txtParts.join('') };
}

/** Converts an OOXML OMML `<m:oMath>` or `<m:oMathPara>` fragment into MathML Core and readable plain text. */
export function convertOmmlToMathMl(ommlXml: string, display: boolean): { mathml: string; text: string } {
  try {
    const parsed = orderedParser.parse(ommlXml) as OrderedNode[];
    const { mathml, text } = ommlNodesToMath(parsed, display);
    if (!mathml && !text.trim()) return { mathml: '', text: '' };
    const mode = display ? 'block' : 'inline';
    const fullMl = `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${mode}">${mathml}</math>`;
    return {
      mathml: display ? `<div class="docx-math-block">${fullMl}</div>` : fullMl,
      text: text.replace(/\s+/g, ' ').trim(),
    };
  } catch {
    // Fallback: extract literal <m:t> runs so text is never silently dropped
    const fallback = [...ommlXml.matchAll(/<m:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/m:t>/g)]
      .map((m) => decodeBasicXmlEntities(m[1]))
      .join('')
      .trim();
    return { mathml: fallback ? `<span class="docx-math-fallback">${escapeHtml(fallback)}</span>` : '', text: fallback };
  }
}

/** Validates DOCX integrity before handing off to LibreOffice or the built-in layout engine. */
export async function assertSoundDocx(bytes: Buffer): Promise<JSZip> {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(OLE2_MAGIC)) {
    if (
      bytes.includes(Buffer.from('EncryptedPackage', 'utf16le')) ||
      bytes.includes(Buffer.from('EncryptionInfo', 'utf16le'))
    ) {
      throw new Error('这个 Office 文件设置了打开密码，请先用 Office 或 WPS 去掉密码再转换');
    }
    throw new Error(DAMAGED_FILE);
  }
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(DAMAGED_FILE);
  }
  assertSoundZip(bytes);
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (cause) {
    throw new Error(DAMAGED_FILE, { cause });
  }
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error(DAMAGED_FILE);
  const docXml = await docFile.async('string');
  if (!docXml.trim() || XMLValidator.validate(docXml) !== true) {
    throw new Error(DAMAGED_FILE);
  }
  return zip;
}

function resolveZipPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = [...baseDir.split('/').filter(Boolean), ...target.split('/')];
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '.' || !part) continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

async function readWordRels(zip: JSZip, relsPath: string): Promise<Map<string, { type: string; target: string }>> {
  const map = new Map<string, { type: string; target: string }>();
  const file = zip.file(relsPath);
  if (!file) return map;
  try {
    const parsed = plainParser.parse(await file.async('string')) as {
      Relationships?: { Relationship?: Record<string, string> | Array<Record<string, string>> };
    };
    const list = parsed.Relationships?.Relationship;
    for (const rel of Array.isArray(list) ? list : list ? [list] : []) {
      if (rel['@_Id'] && rel['@_Target']) map.set(rel['@_Id'], { type: rel['@_Type'] ?? '', target: rel['@_Target'] });
    }
  } catch {
    // Ignore malformed rels
  }
  return map;
}

function pushToken(list: HeaderFooterToken[], token: HeaderFooterToken): void {
  if (token.kind === 'text') {
    if (!token.value) return;
    const prev = list.at(-1);
    if (prev?.kind === 'text') prev.value += token.value;
    else list.push({ kind: 'text', value: token.value });
  } else {
    list.push(token);
  }
}

function extractHeaderFooterParagraphTokens(pXml: string): { alignment: 'left' | 'center' | 'right'; tabGroups: HeaderFooterToken[][] } {
  const alignMatch = pXml.match(/<w:jc\b[^>]*\bw:val="([^"]+)"/i)?.[1]?.toLowerCase();
  const alignment: 'left' | 'center' | 'right' =
    alignMatch === 'center' ? 'center' : alignMatch === 'right' || alignMatch === 'end' ? 'right' : 'left';

  const groups: HeaderFooterToken[][] = [[]];
  let current = groups[0];
  let fieldState: 'none' | 'instr' | 'result' = 'none';
  let fieldInstr = '';
  let fieldEmitted = false;

  const emitFieldKind = (instr: string): boolean => {
    const upper = instr.trim().toUpperCase();
    if (/^(?:PAGE)\b/.test(upper)) {
      pushToken(current, { kind: 'page' });
      return true;
    }
    if (/^(?:NUMPAGES|SECTIONPAGES)\b/.test(upper)) {
      pushToken(current, { kind: 'pages' });
      return true;
    }
    return false;
  };

  // Replace inline OMML math in header/footer with readable text before tokenizing
  const normalized = pXml.replace(/<m:oMath\b[\s\S]*?<\/m:oMath>/g, (match) => {
    const { text } = convertOmmlToMathMl(match, false);
    return text ? `<w:t>${escapeHtml(text)}</w:t>` : '';
  });

  const tokenRegex =
    /<w:fldSimple\b[^>]*\bw:instr="([^"]*)"[^>]*\/>|<w:fldSimple\b[^>]*\bw:instr="([^"]*)"(?:[^/>]|\/(?!>))*>[\s\S]*?<\/w:fldSimple>|<w:fldChar\b[^>]*\bw:fldCharType="([^"]+)"[^>]*\/?>|<w:instrText(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:instrText>|<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>|<w:br\b[^>]*\/?>|<w:tab\b[^>]*\/?>/g;
  for (const m of normalized.matchAll(tokenRegex)) {
    const [full, selfSimpleInstr, pairedSimpleInstr, fldType, instrText, runText] = m;
    const simpleInstr = selfSimpleInstr ?? pairedSimpleInstr;
    if (simpleInstr !== undefined) {
      if (!emitFieldKind(decodeBasicXmlEntities(simpleInstr))) {
        const inner = [...full.matchAll(/<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>/g)]
          .map((t) => decodeBasicXmlEntities(t[1]))
          .join('');
        pushToken(current, { kind: 'text', value: inner });
      }
    } else if (fldType !== undefined) {
      if (fldType === 'begin') {
        fieldState = 'instr';
        fieldInstr = '';
        fieldEmitted = false;
      } else if (fldType === 'separate') {
        fieldEmitted = emitFieldKind(fieldInstr);
        fieldState = 'result';
      } else if (fldType === 'end') {
        if (fieldState === 'instr' && !fieldEmitted) emitFieldKind(fieldInstr);
        fieldState = 'none';
        fieldInstr = '';
        fieldEmitted = false;
      }
    } else if (instrText !== undefined) {
      if (fieldState === 'instr') fieldInstr += decodeBasicXmlEntities(instrText);
    } else if (runText !== undefined) {
      if (fieldState === 'result' && fieldEmitted) continue;
      pushToken(current, { kind: 'text', value: decodeBasicXmlEntities(runText) });
    } else if (full.startsWith('<w:br')) {
      pushToken(current, { kind: 'text', value: '\n' });
    } else {
      // <w:tab/>
      current = [];
      groups.push(current);
    }
  }

  return { alignment, tabGroups: groups };
}

function tokensHaveContent(tokens: HeaderFooterToken[]): boolean {
  return tokens.some((t) => t.kind !== 'text' || t.value.trim().length > 0);
}

function trimTokens(tokens: HeaderFooterToken[]): HeaderFooterToken[] {
  const copy = tokens.map((t) => ({ ...t }));
  while (copy.length > 0 && copy[0].kind === 'text' && !copy[0].value.trim()) copy.shift();
  while (copy.length > 0) {
    const tail = copy[copy.length - 1];
    if (tail.kind === 'text' && !tail.value.trim()) copy.pop();
    else break;
  }
  if (copy[0]?.kind === 'text') copy[0].value = copy[0].value.replace(/^\s+/, '');
  const last = copy.at(-1);
  if (last?.kind === 'text') last.value = last.value.replace(/\s+$/, '');
  return copy;
}

function parseHeaderFooterXml(xml: string): HeaderFooterSlots {
  const hasUnsupportedVisuals = /<w:drawing\b|<w:pict\b|<w:tbl\b/.test(xml);
  const slots: HeaderFooterSlots = { left: [], center: [], right: [], hasUnsupportedVisuals };
  const paragraphs = findBalancedElements(xml, 'w:p').map((s) => s.text);

  const appendToSlot = (target: HeaderFooterToken[], tokens: HeaderFooterToken[]) => {
    const clean = trimTokens(tokens);
    if (!tokensHaveContent(clean)) return;
    if (target.length > 0) pushToken(target, { kind: 'text', value: '\n' });
    for (const token of clean) pushToken(target, token);
  };

  for (const pXml of paragraphs) {
    const { alignment, tabGroups } = extractHeaderFooterParagraphTokens(pXml);
    const nonEmptyCount = tabGroups.filter(tokensHaveContent).length;
    if (nonEmptyCount === 0) continue;
    if (tabGroups.length >= 3) {
      appendToSlot(slots.left, tabGroups[0]);
      appendToSlot(slots.center, tabGroups[1]);
      appendToSlot(slots.right, tabGroups.slice(2).flat());
    } else if (tabGroups.length === 2) {
      if (tokensHaveContent(tabGroups[0]) && tokensHaveContent(tabGroups[1])) {
        appendToSlot(slots.left, tabGroups[0]);
        appendToSlot(slots.right, tabGroups[1]);
      } else if (tokensHaveContent(tabGroups[1])) {
        appendToSlot(alignment === 'right' ? slots.right : slots.center, tabGroups[1]);
      } else {
        appendToSlot(slots[alignment], tabGroups[0]);
      }
    } else {
      appendToSlot(slots[alignment], tabGroups[0]);
    }
  }
  return slots;
}

function hasAnyHeaderFooter(slots?: HeaderFooterSlots): boolean {
  if (!slots) return false;
  return tokensHaveContent(slots.left) || tokensHaveContent(slots.center) || tokensHaveContent(slots.right);
}

function tokensToCssContent(tokens: HeaderFooterToken[]): string {
  const clean = trimTokens(tokens);
  if (!tokensHaveContent(clean)) return 'none';
  return clean
    .map((t) => {
      if (t.kind === 'page') return 'counter(page)';
      if (t.kind === 'pages') return 'counter(pages)';
      // Escape backslashes, quotes, angle brackets, CR/LF/FF, and every ASCII control character so CSS strings can never break out
      const escaped = Array.from(t.value.replace(/\r\n/g, '\n'), (ch) => {
        if (ch === '\\') return '\\\\';
        if (ch === '"') return '\\"';
        if (ch === '<') return '\\3c ';
        if (ch === '>') return '\\3e ';
        if (ch === '\n' || ch === '\r') return '\\A ';
        if (ch === '\f') return '\\C ';
        const cp = ch.charCodeAt(0);
        return cp < 0x20 || cp === 0x7f ? `\\${cp.toString(16)} ` : ch;
      }).join('');
      return `"${escaped}"`;
    })
    .join(' ');
}

function tokensToHtmlPreview(tokens: HeaderFooterToken[]): string {
  return trimTokens(tokens)
    .map((t) => (t.kind === 'page' ? '1' : t.kind === 'pages' ? '1' : escapeHtml(t.value).replace(/\r\n|\r|\n/g, '<br/>')))
    .join('');
}

const twipsToMm = (twips: number | undefined, fallbackMm: number): number => {
  if (twips === undefined || !Number.isFinite(twips) || twips <= 0) return fallbackMm;
  return Math.round(((twips / 1440) * 25.4) * 10) / 10;
};

function stripElementBlocks(xml: string, tagName: string): string {
  const spans = findBalancedElements(xml, tagName, true);
  if (spans.length === 0) return xml;
  let out = '';
  let last = 0;
  for (const span of spans) {
    out += xml.slice(last, span.start);
    last = span.end;
  }
  return out + xml.slice(last);
}

async function parseSectionPr(
  rawSectPrXml: string,
  zip: JSZip,
  rels: Map<string, { type: string; target: string }>,
  previous?: DocxSectionMeta
): Promise<{ meta: DocxSectionMeta; hfVisuals: number }> {
  // Ignore historical properties stored inside tracked-changes <w:sectPrChange>
  const sectPrXml = stripElementBlocks(rawSectPrXml, 'w:sectPrChange');
  const pgSzMatch = sectPrXml.match(/<w:pgSz\b([^>]*)\/?>/);
  const pgSzAttrs = pgSzMatch?.[1] ?? '';
  const rawW = Number(pgSzAttrs.match(/\bw:w="(\d+)"/)?.[1] ?? 0) || undefined;
  const rawH = Number(pgSzAttrs.match(/\bw:h="(\d+)"/)?.[1] ?? 0) || undefined;
  const orient = pgSzAttrs.match(/\bw:orient="([^"]+)"/)?.[1]?.toLowerCase();

  let widthMm = twipsToMm(rawW, 210);
  let heightMm = twipsToMm(rawH, 297);
  const landscape = orient === 'landscape' || widthMm > heightMm;
  if (landscape && widthMm < heightMm) [widthMm, heightMm] = [heightMm, widthMm];

  const pgMarMatch = sectPrXml.match(/<w:pgMar\b([^>]*)\/?>/);
  const pgMarAttrs = pgMarMatch?.[1] ?? '';
  const clampMargin = (mm: number) => Math.max(10, Math.min(50, mm));
  let marginTopMm = clampMargin(twipsToMm(Number(pgMarAttrs.match(/\bw:top="(\d+)"/)?.[1] ?? 0) || undefined, 20));
  const marginRightMm = clampMargin(twipsToMm(Number(pgMarAttrs.match(/\bw:right="(\d+)"/)?.[1] ?? 0) || undefined, 18));
  let marginBottomMm = clampMargin(twipsToMm(Number(pgMarAttrs.match(/\bw:bottom="(\d+)"/)?.[1] ?? 0) || undefined, 20));
  const marginLeftMm = clampMargin(twipsToMm(Number(pgMarAttrs.match(/\bw:left="(\d+)"/)?.[1] ?? 0) || undefined, 18));

  const colsNum = Number(sectPrXml.match(/<w:cols\b[^>]*\bw:num="(\d+)"/)?.[1] ?? 1);
  const titlePage = /<w:titlePg\b(?![^>]*w:val="(?:0|false)")/.test(sectPrXml);
  const rawType = sectPrXml.match(/<w:type\b[^>]*\bw:val="([^"]+)"/)?.[1]?.toLowerCase();
  const sectionType: DocxSectionMeta['sectionType'] =
    rawType === 'continuous'
      ? 'continuous'
      : rawType === 'evenpage'
        ? 'evenPage'
        : rawType === 'oddpage'
          ? 'oddPage'
          : 'nextPage';
  const hasEvenHeaderFooter = /<w:(?:header|footer)Reference\b[^>]*\bw:type="even"/i.test(sectPrXml);

  let hfVisuals = 0;
  const loadRef = async (tag: 'headerReference' | 'footerReference', type: 'default' | 'first'): Promise<HeaderFooterSlots | undefined> => {
    const regex = new RegExp(`<w:${tag}\\b([^>]*)/?>`, 'g');
    for (const m of sectPrXml.matchAll(regex)) {
      const attrs = m[1];
      const refType = attrs.match(/\bw:type="([^"]+)"/)?.[1]?.toLowerCase() ?? 'default';
      if (refType !== type) continue;
      const rId = attrs.match(/\br:id="([^"]+)"/)?.[1];
      if (!rId) continue;
      const target = rels.get(rId)?.target;
      if (!target) continue;
      const xml = await zip.file(resolveZipPath('word', target))?.async('string');
      if (!xml) continue;
      const parsed = parseHeaderFooterXml(xml);
      if (parsed.hasUnsupportedVisuals) hfVisuals++;
      return parsed;
    }
    return undefined;
  };

  // Word sections inherit headers/footers from the previous section when no reference of that kind is specified
  const headerDefault = (await loadRef('headerReference', 'default')) ?? previous?.headerDefault;
  const footerDefault = (await loadRef('footerReference', 'default')) ?? previous?.footerDefault;
  const headerFirst = titlePage ? (await loadRef('headerReference', 'first')) : undefined;
  const footerFirst = titlePage ? (await loadRef('footerReference', 'first')) : undefined;

  if (hasAnyHeaderFooter(headerDefault) || hasAnyHeaderFooter(headerFirst)) marginTopMm = Math.max(marginTopMm, 22);
  if (hasAnyHeaderFooter(footerDefault) || hasAnyHeaderFooter(footerFirst)) marginBottomMm = Math.max(marginBottomMm, 22);

  return {
    meta: {
      widthMm,
      heightMm,
      landscape,
      marginTopMm,
      marginRightMm,
      marginBottomMm,
      marginLeftMm,
      columns: Number.isFinite(colsNum) && colsNum > 1 ? colsNum : 1,
      titlePage,
      sectionType,
      hasEvenHeaderFooter,
      headerDefault,
      footerDefault,
      headerFirst,
      footerFirst,
    },
    hfVisuals,
  };
}

function extractTextBoxContent(txbxXml: string): { html: string; text: string } {
  const htmlParas: string[] = [];
  const textParas: string[] = [];
  for (const { text: pXml } of findBalancedElements(txbxXml, 'w:p')) {
    const htmlParts: string[] = [];
    const textParts: string[] = [];
    const withMath = pXml.replace(/<m:oMath\b[\s\S]*?<\/m:oMath>/g, (m) => {
      const converted = convertOmmlToMathMl(m, false);
      if (converted.mathml) htmlParts.push(converted.mathml);
      if (converted.text) textParts.push(converted.text);
      return '';
    });
    for (const m of withMath.matchAll(/<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>/g)) {
      const value = decodeBasicXmlEntities(m[1]);
      htmlParts.push(escapeHtml(value));
      textParts.push(value);
    }
    const plain = textParts.join('').trim();
    if (plain || htmlParts.length > 0) {
      htmlParas.push(`<p>${htmlParts.join('')}</p>`);
      textParas.push(plain);
    }
  }
  if (htmlParas.length === 0) return { html: '', text: '' };
  return {
    html: `<aside class="docx-textbox">${htmlParas.join('')}</aside>`,
    text: textParas.join('\n'),
  };
}

function formatMarginBoxes(header?: HeaderFooterSlots, footer?: HeaderFooterSlots): string {
  const rules: string[] = [];
  const boxStyle = 'font-size: 9pt; color: #526071; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "DejaVu Sans", sans-serif; white-space: pre-line; vertical-align: middle;';
  const add = (area: string, tokens: HeaderFooterToken[] | undefined) => {
    if (!tokens || !tokensHaveContent(tokens)) {
      rules.push(`@${area} { content: none; }`);
    } else {
      rules.push(`@${area} { content: ${tokensToCssContent(tokens)}; ${boxStyle} }`);
    }
  };
  add('top-left', header?.left);
  add('top-center', header?.center);
  add('top-right', header?.right);
  add('bottom-left', footer?.left);
  add('bottom-center', footer?.center);
  add('bottom-right', footer?.right);
  return rules.join(' ');
}

function replaceSentinel(html: string, sentinel: string, replacement: string, block: boolean): string {
  if (block) {
    // Unwrap <p>SENTINEL</p> cleanly so block elements (div/aside/figure) are not nested inside <p>
    const wrapped = new RegExp(`<p>\\s*${sentinel}\\s*</p>`, 'g');
    if (wrapped.test(html)) return html.replace(wrapped, () => replacement);
  }
  return html.replaceAll(sentinel, () => replacement);
}

/**
 * Prepares a DOCX file for high-fidelity conversion without LibreOffice:
 * preserves headers/footers, section page sizes & landscape orientation, OMML formulas (as MathML + text),
 * embedded charts (as SVG), text boxes, page breaks, and reports any remaining unsupported elements honestly.
 */
export async function prepareDocxWithoutLibreOffice(inputPath: string, bytes: Buffer): Promise<PreparedDocx> {
  const zip = await assertSoundDocx(bytes);
  const rels = await readWordRels(zip, 'word/_rels/document.xml.rels');
  let docXml = await zip.file('word/document.xml')!.async('string');

  const nonce = nanoid(8).replace(/[^a-zA-Z0-9]/g, 'X');
  let tokenId = 0;
  const sentinels = new Map<string, SentinelValue>();
  const makeSentinel = (value: SentinelValue): string => {
    const key = `MTBX${nonce}T${tokenId++}Z`;
    sentinels.set(key, value);
    return key;
  };

  const warnings: string[] = [];
  let unsupportedCharts = 0;
  let unsupportedOle = 0;
  let headerFooterVisuals = 0;

  // 1. Resolve <mc:AlternateContent> iteratively using balanced tags so nested AlternateContent inside textboxes never breaks XML or duplicates Choice+Fallback
  for (let pass = 0; pass < 8; pass++) {
    const spans = findBalancedElements(docXml, 'mc:AlternateContent');
    if (spans.length === 0) break;
    let changed = false;
    let rewritten = '';
    let last = 0;
    for (const span of spans) {
      rewritten += docXml.slice(last, span.start);
      last = span.end;
      const choiceSpans = findBalancedElements(span.text, 'mc:Choice');
      const choiceInners = choiceSpans.map((c) =>
        c.text.replace(/^<mc:Choice\b(?:"[^"]*"|'[^']*'|[^'">])*>/, '').replace(/<\/mc:Choice>$/, '')
      );
      const afterChoices = choiceSpans.length > 0 ? span.text.slice(choiceSpans[choiceSpans.length - 1].end) : span.text;
      const fallbackSpan = findBalancedElements(afterChoices, 'mc:Fallback')[0];
      const fallbackInner = fallbackSpan
        ? fallbackSpan.text.replace(/^<mc:Fallback\b(?:"[^"]*"|'[^']*'|[^'">])*>/, '').replace(/<\/mc:Fallback>$/, '')
        : undefined;
      const hasRenderableFallback = Boolean(
        fallbackInner && /<a:blip\b|<v:imagedata\b|<c:chart\b|<w:txbxContent\b|<m:oMath/.test(fallbackInner)
      );
      const isSupportedChoice = (inner: string): boolean => {
        if (!/<w:drawing\b|<c:chart\b|<w:txbxContent\b|<m:oMath/.test(inner)) return false;
        // If Choice only holds an unrenderable cx:chart or SmartArt diagram while Fallback provides a bitmap/renderable preview, prefer Fallback
        const unrenderableOnly =
          /<cx:chart\b|<dgm:relIds\b/.test(inner) && !/<c:chart\b|<w:txbxContent\b|<m:oMath/.test(inner);
        return !(unrenderableOnly && hasRenderableFallback);
      };
      const supportedChoice = choiceInners.find(isSupportedChoice);
      if (supportedChoice !== undefined) {
        rewritten += supportedChoice;
        changed = true;
        continue;
      }
      if (fallbackInner !== undefined) {
        rewritten += fallbackInner;
        changed = true;
      } else if (choiceInners.length > 0) {
        rewritten += choiceInners[0];
        changed = true;
      } else {
        rewritten += span.text;
      }
    }
    docXml = rewritten + docXml.slice(last);
    if (!changed) break;
  }

  // 2. Replace display equations <m:oMathPara>...</m:oMathPara>
  docXml = docXml.replace(/<m:oMathPara\b[\s\S]*?<\/m:oMathPara>/g, (match) => {
    const { mathml, text } = convertOmmlToMathMl(match, true);
    if (!mathml && !text) return '';
    const key = makeSentinel({ html: mathml, text, block: true });
    return `<w:r><w:t>${key}</w:t></w:r>`;
  });

  // 3. Replace inline equations <m:oMath>...</m:oMath>
  docXml = docXml.replace(/<m:oMath\b[\s\S]*?<\/m:oMath>/g, (match) => {
    const { mathml, text } = convertOmmlToMathMl(match, false);
    if (!mathml && !text) return '';
    const key = makeSentinel({ html: mathml, text, block: false });
    return `<w:r><w:t>${key}</w:t></w:r>`;
  });

  // 4. Extract embedded Word charts (<c:chart>) and text boxes (<w:txbxContent>) inside top-level balanced drawings
  const drawingSpans = findBalancedElements(docXml, 'w:drawing');
  if (drawingSpans.length > 0) {
    let rewritten = '';
    let last = 0;
    for (const span of drawingSpans) {
      const drawing = span.text;
      rewritten += docXml.slice(last, span.start);
      last = span.end;

      const chartId = drawing.match(/<c:chart\b[^>]*\br:id="([^"]+)"/)?.[1];
      if (chartId) {
        const target = rels.get(chartId)?.target;
        const chartXml = target ? await zip.file(resolveZipPath('word', target))?.async('string') : undefined;
        const rendered = chartXml ? renderOoxmlChartToSvg(chartXml) : null;
        if (rendered) {
          const key = makeSentinel({
            html: `<figure class="docx-chart">${rendered.svg}</figure>`,
            text: rendered.title ? `[图表: ${rendered.title}]` : '[图表]',
            block: true,
          });
          rewritten += `<w:t>${key}</w:t>`;
        } else {
          unsupportedCharts++;
          rewritten += drawing;
        }
        continue;
      }

      if (/<cx:chart\b/.test(drawing)) {
        unsupportedCharts++;
        rewritten += drawing;
        continue;
      }

      // Extract ALL text boxes in a drawing (including grouped shapes <wpg:wgp> with multiple <w:txbxContent>)
      const extractedBoxes = findBalancedElements(drawing, 'w:txbxContent')
        .map((b) => extractTextBoxContent(b.text))
        .filter((e) => e.html);
      if (extractedBoxes.length > 0) {
        const key = makeSentinel({
          html: extractedBoxes.map((b) => b.html).join('\n'),
          text: extractedBoxes.map((b) => b.text).join('\n\n'),
          block: true,
        });
        // Keep any embedded image in the drawing alongside the extracted text box(es)
        rewritten += /<a:blip\b/.test(drawing) ? `${drawing}<w:t>${key}</w:t>` : `<w:t>${key}</w:t>`;
        continue;
      }

      rewritten += drawing;
    }
    docXml = rewritten + docXml.slice(last);
  }

  // Also check VML text boxes (<w:pict>...<v:textbox><w:txbxContent>)
  const pictSpans = findBalancedElements(docXml, 'w:pict');
  if (pictSpans.length > 0) {
    let rewritten = '';
    let last = 0;
    for (const span of pictSpans) {
      rewritten += docXml.slice(last, span.start);
      last = span.end;
      const extractedBoxes = findBalancedElements(span.text, 'w:txbxContent')
        .map((b) => extractTextBoxContent(b.text))
        .filter((e) => e.html);
      if (extractedBoxes.length > 0) {
        const key = makeSentinel({
          html: extractedBoxes.map((b) => b.html).join('\n'),
          text: extractedBoxes.map((b) => b.text).join('\n\n'),
          block: true,
        });
        rewritten += /<v:imagedata\b/.test(span.text) ? `${span.text}<w:t>${key}</w:t>` : `<w:t>${key}</w:t>`;
      } else {
        rewritten += span.text;
      }
    }
    docXml = rewritten + docXml.slice(last);
  }

  // 5. Mark explicit page breaks (both self-closing <w:br w:type="page"/> and paired <w:br w:type="page"></w:br>)
  docXml = docXml.replace(
    /<w:br\b[^>]*\bw:type=["']page["'][^>]*\/>|<w:br\b[^>]*\bw:type=["']page["'][^>]*>\s*<\/w:br>/g,
    () => {
      const key = makeSentinel({ html: '<div class="docx-page-break"></div>', text: '', block: true });
      return `<w:t>${key}</w:t>`;
    }
  );

  // 6. Parse section properties (<w:sectPr>, self-closing <w:sectPr/>, and tracked-changes <w:sectPrChange>) using balanced scanning
  const sectionMarkers: string[] = [];
  const rawSectPrs: string[] = [];
  const paraSpans = findBalancedElements(docXml, 'w:p');
  if (paraSpans.length > 0) {
    let rewritten = '';
    let last = 0;
    for (const span of paraSpans) {
      rewritten += docXml.slice(last, span.start);
      last = span.end;
      let result = span.text;
      if (/<w:pageBreakBefore\b(?![^>]*w:val="(?:0|false)")/.test(span.text)) {
        const key = makeSentinel({ html: '<div class="docx-page-break"></div>', text: '', block: true });
        result = `<w:p><w:r><w:t>${key}</w:t></w:r></w:p>${result}`;
      }
      const sectSpan = findBalancedElements(span.text, 'w:sectPr', true)[0];
      if (sectSpan) {
        rawSectPrs.push(sectSpan.text);
        const marker = `MTBX${nonce}SECT${sectionMarkers.length}Z`;
        sectionMarkers.push(marker);
        result = `${result}<w:p><w:r><w:t>${marker}</w:t></w:r></w:p>`;
      }
      rewritten += result;
    }
    docXml = rewritten + docXml.slice(last);
  }
  // Extract the final body-level <w:sectPr> via balanced scanning so nested <w:sectPrChange><w:sectPr> never truncates
  const allSectPrs = findBalancedElements(docXml, 'w:sectPr', true);
  const lastSect = allSectPrs.at(-1);
  const bodyEndSect =
    lastSect !== undefined && /^\s*<\/w:body>/.test(docXml.slice(lastSect.end))
      ? lastSect.text
      : undefined;
  rawSectPrs.push(bodyEndSect ?? '<w:sectPr/>');

  const sectionsMeta: DocxSectionMeta[] = [];
  let prevMeta: DocxSectionMeta | undefined;
  for (const raw of rawSectPrs) {
    const { meta, hfVisuals } = await parseSectionPr(raw, zip, rels, prevMeta);
    sectionsMeta.push(meta);
    headerFooterVisuals += hfVisuals;
    prevMeta = meta;
  }

  // 7. Detect remaining unsupported features for honest warnings
  const hasSmartArt = zip.file(/^word\/diagrams\//).length > 0 || /<dgm:relIds\b/.test(docXml);
  for (const objMatch of docXml.matchAll(/<w:object\b[\s\S]*?<\/w:object>/g)) {
    if (!/<v:imagedata\b/.test(objMatch[0])) unsupportedOle++;
  }
  const hasMultiColumn = sectionsMeta.some((s) => s.columns > 1);
  const hasUnsupportedHeaderVariants = sectionsMeta.some(
    (s, idx) =>
      s.hasEvenHeaderFooter ||
      (idx > 0 && s.titlePage && (hasAnyHeaderFooter(s.headerFirst) || hasAnyHeaderFooter(s.footerFirst)))
  );

  // 8. Run mammoth on the in-memory augmented DOCX package (fall back to original bytes if XML ever fails validation)
  const validAugmented = XMLValidator.validate(docXml) === true;
  if (validAugmented) {
    zip.file('word/document.xml', docXml);
  } else {
    // Never keep mismatched section markers or sentinels when falling back to unaugmented XML
    sectionMarkers.length = 0;
    sentinels.clear();
    if (sectionsMeta.length > 1) sectionsMeta.splice(1);
  }
  const augmentedBuffer = validAugmented ? await zip.generateAsync({ type: 'nodebuffer' }) : bytes;
  const mammothRes = await mammoth.convertToHtml({ buffer: augmentedBuffer });
  const rawHtml = await wordPictureSizes(mammothRes.value, inputPath);

  let unsupportedImages = 0;
  for (const msg of mammothRes.messages) {
    if (/image\/x-(?:wmf|emf)|wmf|emf/i.test(msg.message)) unsupportedImages++;
  }

  // 9. Split into sections for PDF layout and substitute sentinels
  const splitByMarkers = (html: string): string[] => {
    let remaining = html;
    const chunks: string[] = [];
    for (const marker of sectionMarkers) {
      const wrapped = new RegExp(`<p>\\s*${marker}\\s*</p>`);
      const match = wrapped.exec(remaining);
      if (match) {
        chunks.push(remaining.slice(0, match.index));
        remaining = remaining.slice(match.index + match[0].length);
      } else {
        const idx = remaining.indexOf(marker);
        if (idx >= 0) {
          chunks.push(remaining.slice(0, idx));
          remaining = remaining.slice(idx + marker.length);
        } else {
          chunks.push('');
        }
      }
    }
    chunks.push(remaining);
    return chunks;
  };

  const orderedSentinels = [...sentinels.entries()].reverse();
  const applySentinels = (html: string, mode: 'html' | 'text'): string => {
    let out = html;
    for (const [key, val] of orderedSentinels) {
      const replacement = mode === 'html' ? val.html : escapeHtml(val.text);
      out = replaceSentinel(out, key, replacement, mode === 'html' && val.block);
    }
    return out;
  };

  const sectionHtmlChunks = splitByMarkers(rawHtml).map((chunk) => applySentinels(chunk, 'html'));
  const cleanJoinedHtml = sectionHtmlChunks.join('\n');
  const textFriendlyHtml = applySentinels(
    sectionMarkers.reduce((acc, m) => acc.replace(new RegExp(`<p>\\s*${m}\\s*</p>`, 'g'), '').replaceAll(m, ''), rawHtml),
    'text'
  );

  // For HTML export, show first section's header/footer visibly as subtle chrome if present
  const firstSec = sectionsMeta[0];
  const previewHeader = hasAnyHeaderFooter(firstSec?.headerDefault) ? firstSec?.headerDefault : firstSec?.headerFirst;
  const previewFooter = hasAnyHeaderFooter(firstSec?.footerDefault) ? firstSec?.footerDefault : firstSec?.footerFirst;
  const htmlHeader = hasAnyHeaderFooter(previewHeader)
    ? `<header class="docx-doc-header" style="display:flex;justify-content:space-between;font-size:12px;color:#526071;border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:18px"><span>${tokensToHtmlPreview(previewHeader!.left)}</span><span>${tokensToHtmlPreview(previewHeader!.center)}</span><span>${tokensToHtmlPreview(previewHeader!.right)}</span></header>\n`
    : '';
  const htmlFooter = hasAnyHeaderFooter(previewFooter)
    ? `\n<footer class="docx-doc-footer" style="display:flex;justify-content:space-between;font-size:12px;color:#526071;border-top:1px solid #e2e8f0;padding-top:6px;margin-top:24px"><span>${tokensToHtmlPreview(previewFooter!.left)}</span><span>${tokensToHtmlPreview(previewFooter!.center)}</span><span>${tokensToHtmlPreview(previewFooter!.right)}</span></footer>`
    : '';
  const bodyHtml = `${htmlHeader}${cleanJoinedHtml}${htmlFooter}`;

  // Collect honest warnings for features still outside non-LibreOffice rendering
  if (hasSmartArt) warnings.push('文档包含 SmartArt 图形，内置排版无法还原该图形');
  if (unsupportedCharts > 0) warnings.push(`文档包含 ${unsupportedCharts} 个扩展或无法解析的图表，未放入结果`);
  if (unsupportedOle > 0) warnings.push(`文档包含 ${unsupportedOle} 个旧版 OLE 对象或公式，内置排版无法还原`);
  if (unsupportedImages > 0) warnings.push(`文档包含 ${unsupportedImages} 张 WMF/EMF 矢量图，内置排版无法直接显示`);
  if (headerFooterVisuals > 0) warnings.push('页眉或页脚中包含图片或表格，内置排版仅保留其中的文字和页码');
  if (hasUnsupportedHeaderVariants) warnings.push('文档包含奇偶页不同或后续分节首页不同的页眉页脚，内置排版仅按默认页眉页脚输出');
  if (hasMultiColumn) warnings.push('文档包含多栏版式，已按 CSS 分栏近似排版，分栏位置可能与 Word 略有差异');

  const buildPdfHtml = (
    title: string,
    theme: ConversionOptions['pdfTheme'] = 'swiss',
    pageSize: ConversionOptions['pageSize'] = 'A4'
  ): string => {
    const palette = { bg: '#ffffff', ...printLook(theme) };
    const defaultPaper = pageSize === 'Letter' ? PAPER.Letter : PAPER.A4;
    const defaultWidthMm = pageSize === 'Letter' ? 215.9 : 210;
    const defaultHeightMm = pageSize === 'Letter' ? 279.4 : 297;

    const pageRules: string[] = [];
    const renderedSections: string[] = [];
    let prevPageName = '';
    let prevPageSig = '';

    sectionsMeta.forEach((sec, idx) => {
      const widthMm = sec.widthMm || defaultWidthMm;
      const heightMm = sec.heightMm || defaultHeightMm;
      const marginCss = `${sec.marginTopMm}mm ${sec.marginRightMm}mm ${sec.marginBottomMm}mm ${sec.marginLeftMm}mm`;
      const marginBoxes = formatMarginBoxes(sec.headerDefault, sec.footerDefault);
      const pageSig = `${widthMm}x${heightMm}|${marginCss}|${marginBoxes}`;

      // Continuous section breaks with identical page geometry & headers stay on the same page without forcing a blank break
      const keepContinuous = idx > 0 && sec.sectionType === 'continuous' && pageSig === prevPageSig && Boolean(prevPageName);
      const pageName = keepContinuous ? prevPageName : `docx-sec-${idx}`;
      const wideName = `${pageName}-wide`;

      if (!keepContinuous) {
        pageRules.push(`@page ${pageName} { size: ${widthMm}mm ${heightMm}mm; margin: ${marginCss}; ${marginBoxes} }`);
        if (idx === 0 && sec.titlePage) {
          const firstBoxes = formatMarginBoxes(sec.headerFirst, sec.footerFirst);
          pageRules.push(`@page ${pageName}:first { ${firstBoxes} }`);
        }
        if (!sec.landscape) {
          const landscapeW = Math.max(widthMm, heightMm);
          const landscapeH = Math.min(widthMm, heightMm);
          pageRules.push(`@page ${wideName} { size: ${landscapeW}mm ${landscapeH}mm; margin: ${marginCss}; ${marginBoxes} }`);
        }
        prevPageName = pageName;
        prevPageSig = pageSig;
      }

      const portraitRoomPx = Math.max(240, Math.round(((widthMm - sec.marginLeftMm - sec.marginRightMm) / 25.4) * 96));
      const landscapeW = Math.max(widthMm, heightMm);
      const landscapeRoomPx = Math.max(320, Math.round(((landscapeW - sec.marginLeftMm - sec.marginRightMm) / 25.4) * 96));

      const rawSectionHtml = sectionHtmlChunks[idx] ?? '';
      const fitted = sec.landscape
        ? fitTablesOf(rawSectionHtml, { portrait: landscapeRoomPx, landscape: landscapeRoomPx }, 13, 24, theme === 'mono', false)
        : fitTablesOf(rawSectionHtml, { portrait: portraitRoomPx, landscape: landscapeRoomPx }, 13, 24, theme === 'mono', wideName);

      const colStyle = sec.columns > 1 ? ` column-count: ${sec.columns}; column-gap: 8mm;` : '';
      const pageBreak = idx > 0 && !keepContinuous ? ' break-before: page; page-break-before: always;' : '';
      renderedSections.push(`<section class="docx-section ${pageName}" style="page: ${pageName};${pageBreak}${colStyle}">${fitted}</section>`);
    });

    const bodyContent = renderedSections.join('\n');
    const first = sectionsMeta[0];
    const fallbackSize = first
      ? `${first.widthMm}mm ${first.heightMm}mm`
      : `${Math.round((defaultPaper.width / 96) * 25.4)}mm ${Math.round((defaultPaper.height / 96) * 25.4)}mm`;

    return `<!doctype html>
${htmlOpening(bodyContent)}
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none'" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: ${fallbackSize}; margin: 20mm 18mm; }
  ${pageRules.join('\n  ')}
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    background: ${palette.bg};
    color: ${palette.fg};
    font-family: ${palette.font};
    font-size: 14px;
    line-height: 1.65;
    overflow-wrap: break-word;
  }
  .docx-section { width: 100%; }
  img, svg, video { max-width: 100%; height: auto; }
  h1, h2, h3, h4, h5, h6 {
    color: ${palette.fg};
    line-height: 1.25;
    margin-top: 1.4em;
    margin-bottom: 0.55em;
    break-after: avoid;
  }
  h1 {
    font-size: 24px;
    margin-top: 0;
    padding-bottom: 8px;
    border-bottom: 2px solid ${palette.accent};
  }
  h2 { font-size: 19px; }
  h3 { font-size: 16px; }
  p { margin: 0 0 10px; }
  code {
    background: ${palette.codeBg};
    padding: 2px 6px;
    border-radius: 4px;
    font-family: "JetBrains Mono", "Consolas", monospace;
    font-size: 0.9em;
  }
  pre {
    background: #14171c;
    color: #f1f3f6;
    padding: 12px 14px;
    border-radius: 6px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: "JetBrains Mono", "Consolas", monospace;
    font-size: 12px;
    line-height: 1.5;
  }
  blockquote {
    margin: 14px 0;
    padding: 8px 14px;
    border-left: 3px solid ${palette.accent};
    background: ${palette.codeBg};
    color: #424a56;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    margin: 14px 0;
    font-size: calc(13px * var(--fit, 1));
  }
  th {
    text-align: left;
    background: #f0f2f5;
    border: 1px solid #cbd5e1;
    border-bottom: 2px solid #334155;
    padding: calc(8px * var(--fit, 1)) calc(10px * var(--fit, 1));
    font-weight: 600;
  }
  td {
    border: 1px solid #dfe3ea;
    padding: calc(7px * var(--fit, 1)) calc(10px * var(--fit, 1));
    vertical-align: top;
  }
  tr, img, svg { break-inside: avoid; }
  ul, ol { padding-left: 22px; margin: 0 0 10px; }
  li { margin-bottom: 4px; }
  math {
    font-family: "Cambria Math", "STIX Two Math", "Latin Modern Math", "DejaVu Math TeX Gyre", "Noto Sans Math", serif;
    font-size: 1.05em;
  }
  .docx-math-block { display: block; text-align: center; margin: 12px 0; }
  .docx-textbox { border: 1px solid #cbd5e1; background: #f8fafc; border-radius: 6px; padding: 10px 14px; margin: 12px 0; break-inside: avoid; }
  .docx-page-break { break-before: page; page-break-before: always; height: 0; }
  .docx-chart { margin: 16px 0; text-align: center; break-inside: avoid; }
</style>
</head>
<body>
${bodyContent}
</body>
</html>`;
  };

  return { bodyHtml, textFriendlyHtml, buildPdfHtml, warnings };
}
