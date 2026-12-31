import fs from 'node:fs/promises';
import { Document, Packer, Paragraph, Tab, Table, TextRun } from 'docx';
import { htmlToContent } from 'docx/html';
import { loadPictures } from './documentPictures.js';

const BODY_FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: 'Microsoft YaHei', cs: 'Calibri' };

const STYLESHEET = `
  h1, h2 { margin-top: 18pt; margin-bottom: 6pt; }
  h3, h4, h5, h6 { margin-top: 12pt; margin-bottom: 5pt; }
  p { margin-bottom: 8pt; }
  li { margin-bottom: 3pt; }
  code { font-family: Consolas; background-color: #f1f3f6; }
  pre { font-family: Consolas; font-size: 9.5pt; background-color: #f3f5f8; border-left: 1.5pt solid #64748b; padding-left: 8pt; margin-bottom: 8pt; }
  blockquote { color: #475569; border-left: 2.25pt solid #94a3b8; padding-left: 10pt; }
  table { border-collapse: collapse; margin-bottom: 8pt; }
  th, td { border: 0.5pt solid #d0d7de; padding: 4pt 7pt; }
  th { background-color: #f0f2f5; font-weight: bold; }
`;

async function writeDocx(children: Array<Paragraph | Table>, outputPath: string): Promise<void> {
  const doc = new Document({
    styles: { default: { document: { run: { font: BODY_FONT, size: 22 } } } },
    sections: [{ children: children.length > 0 ? children : [new Paragraph('')] }],
  });
  await fs.writeFile(outputPath, await Packer.toBuffer(doc));
}

export async function buildDocxFromHtml(
  html: string,
  outputPath: string,
  baseDir: string,
  useDefaultLook = true
): Promise<string[]> {
  const warnings: string[] = [];
  if (/<script[\s/>]/i.test(html)) warnings.push('网页脚本已停用，动态生成的内容可能缺失');
  // Word cannot paint a CSS gradient. Preserve its first solid stop as paragraph shading.
  const flatten = (css: string) => css.replace(/\bbackground(?:-image)?\s*:\s*(?:linear|radial)-gradient\(([^(){};]*)\)/gi, (all, stops: string) => {
    const colors = stops.match(/#(?:[\da-f]{6}|[\da-f]{3})\b/gi);
    if (!colors) return all;
    return `background-color:${colors[0]}`;
  });
  if (/(?:linear|radial)-gradient\s*\(|display\s*:\s*(?:grid|flex)\b/i.test(html)) {
    warnings.push('Word 对渐变背景和网格布局支持有限，部分背景可能改为纯色，请核对文字对比度和排列');
    html = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>|<[^>]+>/gi, (tag) =>
      /^<style\b/i.test(tag) ? flatten(tag) : tag.replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi, flatten));
  }
  const images = await loadPictures(html, baseDir);
  let missingImages = 0;
  let leftOut = 0;
  const content = htmlToContent(html, {
    stylesheet: useDefaultLook ? STYLESHEET : undefined,
    images: (source) => images[source],
    onWarning: ({ code }) => {
      if (code === 'missing-image' || code === 'unsupported-image') missingImages++;
      else if (code === 'unsupported-element') leftOut++;
    },
  });
  await writeDocx([...content], outputPath);
  if (missingImages > 0) warnings.push(`有 ${missingImages} 张图片未放入 Word：网络图片不会自动下载，本地图片需与文档保持原来的相对位置`);
  if (leftOut > 0) warnings.push(`有 ${leftOut} 处内容（如视频、内嵌网页）Word 无法显示，已略去`);
  return warnings;
}

/** Plain text stays plain: one paragraph per line, with its indentation, tabs and symbols. */
export async function buildDocxFromText(text: string, outputPath: string): Promise<void> {
  const paragraphs = text.split(/\r\n|\r|\n/).map((line) => {
    // Control characters are not allowed in XML and would make Word reject the file
    const parts = line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').split('\t');
    const children = parts.flatMap((part, i) => (i === 0 ? [part] : [new Tab(), part])).filter((part) => part !== '');
    return new Paragraph({ children: children.length > 0 ? [new TextRun({ children })] : [], spacing: { after: 0 } });
  });
  await writeDocx(paragraphs, outputPath);
}
