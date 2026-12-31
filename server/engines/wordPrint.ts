import JSZip from 'jszip';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

/** A deliberately small print vocabulary. Unsupported structures go to the existing semantic reader with a warning. */
interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: Element[];
  text: string;
}

function readXml(xml: string): Element {
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('Word 文档的 XML 不完整或不受支持');
  const parser = new XMLParser({
    preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', ignoreDeclaration: true,
    ignorePiTags: true, trimValues: false, parseTagValue: false, htmlEntities: true,
  });
  type Raw = Record<string, unknown>;
  function element(raw: Raw, depth: number): Element {
    if (depth > 100) throw new Error('Word 文档结构嵌套过深');
    const tag = Object.keys(raw).find((key) => key !== ':@')!;
    const value = raw[tag];
    return {
      tag, attrs: (raw[':@'] ?? {}) as Record<string, string>,
      children: Array.isArray(value) ? value.map((c) => element(c, depth + 1)) : [],
      text: tag === '#text' ? String(value) : '',
    };
  }
  const root = (parser.parse(xml) as Raw[]).find((n) => !('#text' in n));
  if (!root) throw new Error('Word 文档内容为空');
  return element(root, 0);
}

type Part = Element | undefined;
const all = (node: Part, tag: string) => node?.children.filter((child) => child.tag === tag) ?? [];
const one = (node: Part, tag: string) => node?.children.find((child) => child.tag === tag);
const attr = (node: Part, key: string) => node?.attrs[key] ?? '';
const val = (node: Part, tag: string) => attr(one(node, tag), 'w:val');
const on = (node: Part, tag: string) => one(node, tag) && !/^(0|false|off|none)$/.test(val(node, tag));
const text = (node: Element): string => node.text + node.children.map(text).join('');
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const twips = (value: string, fallback = 0) => Math.max(-1440, Math.min(31680, /^-?\d+$/.test(value) ? Number(value) : fallback)) / 20;
const hex = (color: string) => /^[a-f0-9]{6}$/i.test(color) ? '#' + color : '';
const font = (value: string) => /^[\p{L}\d _.-]{1,80}$/u.test(value) ? `'${value}'` : '';
const cssString = (value: string) => JSON.stringify(value.replace(/\s+/g, ' ')).replaceAll('<', '\\3c ');

function runStyle(props: Part): string {
  const fonts = one(props, 'w:rFonts');
  const names = ['w:ascii', 'w:eastAsia'].map((k) => font(attr(fonts, k))).filter(Boolean);
  const emphasis = [on(props, 'w:u') && 'underline', on(props, 'w:strike') && 'line-through'].filter(Boolean).join(' ');
  const highlight = val(props, 'w:highlight');
  const bg = /^(yellow|cyan|magenta|green|blue|red|black|white|darkBlue|darkGreen|darkRed|lightGray)$/.test(highlight)
    ? highlight : hex(attr(one(props, 'w:shd'), 'w:fill'));
  const color = hex(val(props, 'w:color'));
  const size = Number(val(props, 'w:sz')) / 2;
  const align = val(props, 'w:vertAlign');
  return [
    names.length && `font-family:${names.join(',')},sans-serif`,
    size > 0 && size <= 400 && `font-size:${size}pt`,
    color && `color:${color}`, bg && `background:${bg}`,
    one(props, 'w:b') && (on(props, 'w:b') ? 'font-weight:bold' : 'font-weight:normal'),
    one(props, 'w:i') && (on(props, 'w:i') ? 'font-style:italic' : 'font-style:normal'),
    emphasis && `text-decoration:${emphasis}`,
    align === 'subscript' && 'vertical-align:sub;font-size:70%',
    align === 'superscript' && 'vertical-align:super;font-size:70%',
  ].filter(Boolean).join(';');
}

function paragraphStyle(props: Part, cjk: boolean, inTable = false): string {
  const ind = one(props, 'w:ind');
  const gap = one(props, 'w:spacing');
  const align = val(props, 'w:jc');
  const line = attr(gap, 'w:line');
  const natural = cjk ? (inTable ? 1.45 : 1.65) : 1.15;
  const auto = !attr(gap, 'w:lineRule') || attr(gap, 'w:lineRule') === 'auto';
  return [
    /^(left|center|right|both)$/.test(align) && `text-align:${align === 'both' ? 'justify' : align}`,
    ind && `padding-left:${twips(attr(ind, 'w:left'))}pt;text-indent:${twips(attr(ind, 'w:firstLine')) - twips(attr(ind, 'w:hanging'))}pt`,
    gap && `margin:${twips(attr(gap, 'w:before'))}pt 0 ${twips(attr(gap, 'w:after'))}pt`,
    line && `line-height:${auto ? twips(line, 240) / 12 * natural : twips(line) + 'pt'}`,
    on(props, 'w:pageBreakBefore') && 'break-before:page',
    on(props, 'w:keepNext') && 'break-after:avoid',
    on(props, 'w:keepLines') && 'break-inside:avoid',
  ].filter(Boolean).join(';');
}

class Unsupported extends Error {}

function math(node: Element): string {
  const items = () => node.children.map(math).join('');
  switch (node.tag) {
    case 'm:oMath': return `<math><mrow>${items()}</mrow></math>`;
    case 'm:f':
      if (!one(node, 'm:num') || !one(node, 'm:den')) throw new Unsupported();
      return `<mfrac>${items()}</mfrac>`;
    case 'm:num': case 'm:den': return `<mrow>${items()}</mrow>`;
    case 'm:r': return items();
    case 'm:t': return `<mtext>${escape(text(node))}</mtext>`;
    case '#text': case 'w:rPr': case 'm:rPr': case 'm:fPr': return '';
    default: throw new Unsupported();
  }
}

function table(node: Element, render: (item: Element) => string): string {
  const rows = all(node, 'w:tr');
  if (!rows.length || node.children.some((c) => !['w:tblPr', 'w:tblGrid', 'w:tr', '#text'].includes(c.tag))) throw new Unsupported();
  const widths = all(one(node, 'w:tblGrid'), 'w:gridCol').map((col) => twips(attr(col, 'w:w')));
  const total = widths.reduce((a, b) => a + b, 0);
  const cols = total ? `<colgroup>${widths.map((w) => `<col style="width:${w / total * 100}%">`).join('')}</colgroup>` : '';
  let head = '', body = '';
  for (const row of rows) {
    if (row.children.some((c) => !['w:trPr', 'w:tc', '#text'].includes(c.tag))) throw new Unsupported();
    const cells = all(row, 'w:tc').map((cell) => {
      const props = one(cell, 'w:tcPr');
      const span = Math.max(1, Math.min(1000, Number(val(props, 'w:gridSpan')) || 1));
      const fill = hex(attr(one(props, 'w:shd'), 'w:fill'));
      return `<td colspan="${span}" style="background:${fill || 'transparent'}">${cell.children.map(render).join('')}</td>`;
    });
    const tr = `<tr>${cells.join('')}</tr>`;
    if (!body && on(one(row, 'w:trPr'), 'w:tblHeader')) head += tr;
    else body += tr;
  }
  return `<table>${cols}${head ? '<thead>' + head + '</thead>' : ''}<tbody>${body}</tbody></table>`;
}

async function layout(zip: JSZip, xml: string, warnings: string[]): Promise<string> {
  const body = one(readXml(xml), 'w:body');
  if (!body || /<w:(?:numPr|vMerge|sdt|pict|fldChar|ins|del|footnoteReference|endnoteReference|vanish)\b|<wp:anchor\b/.test(xml)) throw new Unsupported();
  const rels = await zip.file('word/_rels/document.xml.rels')?.async('string');
  const links = new Map<string, string>();
  const pictures = new Map<string, string>();
  const margins = new Map<string, string>();
  let imageBytes = 0;
  let inlineBytes = 0;
  const usedIds = new Set<string>();
  function collectIds(node: Element) {
    for (const key of ['r:id', 'r:embed']) if (node.attrs[key]) usedIds.add(node.attrs[key]);
    node.children.forEach(collectIds);
  }
  collectIds(body);
  for (const rel of all(rels ? readXml(rels) : undefined, 'Relationship')) {
    const { Id, Target, TargetMode } = rel.attrs;
    if (!usedIds.has(Id) || !Target) continue;
    if (TargetMode === 'External') {
      if (/^https?:\/\//i.test(Target)) links.set(Id, escape(Target));
      continue;
    }
    const part = Target.replace(/^\/word\//, '');
    if (!part || !/^(?:media\/[\w.-]+\.(?:png|jpe?g|gif)|(?:header|footer)\d+\.xml)$/i.test(part)) continue;
    const entry = zip.file('word/' + part);
    if (!entry) continue;
    if (part.startsWith('media/')) {
      const type = part.split('.').pop()!.toLowerCase().replace(/^jpg$/, 'jpeg');
      const data = await entry.async('nodebuffer');
      imageBytes += data.length;
      if (imageBytes > 64 * 1024 * 1024) throw new Error('Word 文档中的图片过大，请分段转换或使用 LibreOffice');
      pictures.set(Id, `data:image/${type};base64,${data.toString('base64')}`);
    } else {
      const raw = await entry.async('string');
      if (/<w:(?:drawing|fldChar|tbl|pict)\b/.test(raw)) warnings.push('复杂页眉页脚仅保留部分文字');
      const margin = readXml(raw);
      const firstRun = one(one(margin, 'w:p'), 'w:r');
      const style = runStyle(one(firstRun, 'w:rPr'));
      const content = all(margin, 'w:p').flatMap((p) => p.children.map((item) => {
        if (item.tag === 'w:fldSimple' && /^\s*PAGE\b/i.test(attr(item, 'w:instr'))) return 'counter(page)';
        return item.tag === 'w:r' ? cssString(all(item, 'w:t').map(text).join('')) : '';
      })).join(' ');
      margins.set(Id, `content:${content.trim() || 'none'};font-size:10pt;${style}`);
    }
  }

  const rawStyles = await zip.file('word/styles.xml')?.async('string');
  const styleRoot = rawStyles ? readXml(rawStyles) : undefined;
  const defaults = one(styleRoot, 'w:docDefaults');
  // Word applies automatic line spacing to a font's natural line box. CSS multiplies the em.
  // For East Asian runs approximate the taller CJK line box. Never scale fixed spacing.
  const cjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text(body));
  const baseParagraph = paragraphStyle(one(one(defaults, 'w:pPrDefault'), 'w:pPr'), cjk);
  const cellParagraph = paragraphStyle(one(one(defaults, 'w:pPrDefault'), 'w:pPr'), cjk, true);
  const baseRun = runStyle(one(one(defaults, 'w:rPrDefault'), 'w:rPr'));
  const styles = new Map(all(styleRoot, 'w:style').map((s) => [attr(s, 'w:styleId'), s]));
  function inherited(id: string): string {
    const seen = new Set<string>();
    const chain: string[] = [];
    while (id && styles.has(id) && !seen.has(id) && seen.size < 16) {
      seen.add(id);
      const style = styles.get(id);
      const props = one(style, 'w:pPr');
      if (one(props, 'w:numPr') && !/^List(Number|Bullet)$/.test(id)) throw new Unsupported();
      chain.unshift(paragraphStyle(props, cjk), runStyle(one(style, 'w:rPr')));
      id = val(style, 'w:basedOn');
    }
    return chain.filter(Boolean).join(';');
  }

  function render(node: Element): string {
    const children = () => node.children.map(render).join('');
    switch (node.tag) {
      case 'w:p': {
        const props = one(node, 'w:pPr');
        const id = val(props, 'w:pStyle') || 'Normal';
        const marker = id === 'ListNumber' ? 'number' : id === 'ListBullet' ? 'bullet' : '';
        if (/^List/.test(id) && !marker) throw new Unsupported();
        const content = children();
        if (!content && one(props, 'w:sectPr')) return '';
        return `<p class="${marker}" style="${inherited(id)};${paragraphStyle(props, cjk)}">${content || '<br>'}</p>`;
      }
      case 'w:r': {
        const props = one(node, 'w:rPr');
        return `<span style="${inherited(val(props, 'w:rStyle'))};${runStyle(props)}">${children()}</span>`;
      }
      case 'w:t': return escape(text(node));
      case 'w:br': return attr(node, 'w:type') === 'page' ? '<span style="display:block;break-after:page"></span>' : '<br>';
      case 'w:tab': return '&#9;';
      case 'w:hyperlink': {
        const href = links.get(attr(node, 'r:id'));
        return href ? `<a href="${href}">${children()}</a>` : children();
      }
      case 'w:tbl': return table(node, render);
      case 'm:oMath': return math(node);
      case 'm:oMathPara': return `<div>${children()}</div>`;
      case 'w:drawing': {
        const inline = one(node, 'wp:inline');
        const graphic = one(one(inline, 'a:graphic'), 'a:graphicData');
        const blip = one(one(one(graphic, 'pic:pic'), 'pic:blipFill'), 'a:blip');
        const src = pictures.get(attr(blip, 'r:embed'));
        if (!src) throw new Unsupported();
        // The same image can be referenced thousands of times. Bound the expanded HTML as well as the ZIP entries.
        inlineBytes += src.length;
        if (inlineBytes > 96 * 1024 * 1024) throw new Error('Word 文档中的图片过大，请分段转换或使用 LibreOffice');
        const width = Math.round(Number(attr(one(inline, 'wp:extent'), 'cx')) / 9525);
        return `<img width="${width || 320}" src="${src}">`;
      }
      case '#text': case 'w:pPr': case 'w:rPr': case 'w:tcPr': case 'w:sectPr':
      case 'w:commentRangeStart': case 'w:commentRangeEnd': case 'w:commentReference':
      case 'w:bookmarkStart': case 'w:bookmarkEnd': case 'w:proofErr': case 'w:lastRenderedPageBreak': return '';
      default: throw new Unsupported();
    }
  }

  const sections: string[] = [];
  let blocks = '', css = '', header = '', footer = '';
  for (const child of body.children) {
    blocks += render(child);
    const sect = child.tag === 'w:sectPr' ? child : one(one(child, 'w:pPr'), 'w:sectPr');
    if (!sect && child !== body.children.at(-1)) continue;
    const size = one(sect, 'w:pgSz');
    const margin = one(sect, 'w:pgMar');
    const ref = (kind: string, previous: string) => {
      const item = all(sect, kind).find((r) => attr(r, 'w:type') === 'default');
      if (!item) return previous;
      const rule = margins.get(attr(item, 'r:id'));
      if (!rule) warnings.push('部分页眉页脚无法读取');
      return rule ?? '';
    };
    header = ref('w:headerReference', header);
    footer = ref('w:footerReference', footer);
    const name = 'section' + sections.length;
    const space = ['top', 'right', 'bottom', 'left'].map((side) => twips(attr(margin, 'w:' + side), 1440) + 'pt').join(' ');
    css += `@page ${name} { size:${twips(attr(size, 'w:w'), 11906)}pt ${twips(attr(size, 'w:h'), 16838)}pt;margin:${space};
      @top-left {${header}} @bottom-right {${footer}} }`;
    sections.push(`<section style="page:${name}">${blocks}</section>`);
    blocks = '';
  }
  if (!sections.length) throw new Unsupported();
  return `<!doctype html><meta charset="UTF-8"><style>
    ${css}
    body{margin:0;font:11pt/1.2 sans-serif;print-color-adjust:exact;counter-reset:item;${baseRun}}
    .number,.bullet{padding-left:18pt}.number:before{counter-increment:item;content:counter(item) '. '}.bullet:before{content:'• '}
    p{margin:0 0 6pt;white-space:pre-wrap;overflow-wrap:anywhere;${baseParagraph}}
    table{border-collapse:collapse;table-layout:fixed;width:100%}
    tr{break-inside:avoid}td{border:.5pt solid #333;padding:0 5pt}td p{${cellParagraph};margin:0}
    img, svg, video { max-width: 100%;height:auto }
  </style>${sections.join('')}`;
}

export async function wordPrintHtml(data: Buffer, warnings: string[]): Promise<string | undefined> {
  const zip = await JSZip.loadAsync(data);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('缺少 Word 正文');
  if (/<(?:c:chart|w:object|w:altChunk)\b/.test(xml)) warnings.push('Word 中的图表或嵌入对象可能无法显示');
  if (/<w:(?:ins|del)\b/.test(xml)) warnings.push('文档含有修订，请核对导出的正文');
  if (/<w:(?:titlePg|pgNumType|cols[^>]*w:num=)|w:type=["'](?:even|first)["']/.test(xml)) {
    warnings.push('内置排版只使用默认页眉页脚、连续页码和单栏布局，请核对各节');
  }
  if (/<w:commentReference\b/.test(xml)) warnings.push('PDF 不包含审阅批注');
  try {
    return await layout(zip, xml, warnings);
  } catch (err) {
    if (!(err instanceof Unsupported)) throw err;
    if (/<m:oMath\b/.test(xml)) throw new Error('内置排版不能完整保留此文档中的公式，请使用 LibreOffice 转换');
    warnings.push('文档包含内置排版暂不支持的对象，已改用简化排版，页眉页脚、图表、样式和分页可能丢失');
    return undefined;
  }
}
