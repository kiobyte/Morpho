import fs from 'node:fs/promises';
import path from 'node:path';
import { Document, Packer, Paragraph, Tab, Table, TextRun } from 'docx';
import { htmlToContent, type HtmlImage } from 'docx/html';
import sharp from 'sharp';

const BODY_FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: 'Microsoft YaHei', cs: 'Calibri' };
const MAX_LOCAL_IMAGE_BYTES = 50 * 1024 * 1024;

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

/** Word shows PNG, JPEG, GIF, BMP and TIFF; everything else has to become a PNG first. */
async function toWordImage(data: Buffer): Promise<HtmlImage | undefined> {
  try {
    const { format } = await sharp(data).metadata();
    if (format === 'png' || format === 'jpeg' || format === 'gif') return data;
    return await sharp(data).png().toBuffer();
  } catch {
    return data[0] === 0x42 && data[1] === 0x4d ? data : undefined; // BMP, which sharp cannot read
  }
}

/** Pictures inside the document (data URLs) and next to it (relative paths). Nothing is downloaded. */
async function loadImages(html: string, baseDir: string): Promise<Record<string, HtmlImage>> {
  const images: Record<string, HtmlImage> = {};
  const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  for (const match of html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const source = decode(match[1] ?? match[2] ?? '');
    if (!source || images[source]) continue;
    try {
      let data: Buffer | undefined;
      const inline = source.match(/^data:image\/[^;,]+((?:;[^;,]+)*),(.*)$/is);
      if (inline) {
        data = /;base64/i.test(inline[1]) ? Buffer.from(inline[2], 'base64') : Buffer.from(decodeURIComponent(inline[2]));
      } else {
        const relative = decodeURIComponent(source.split(/[?#]/)[0]);
        // Also refuses \\server\share, which Windows would contact over the network
        if (/^\s*([a-z][a-z\d+.-]*:|[\\/])/i.test(relative)) continue;
        const file = path.resolve(baseDir, relative);
        if ((await fs.stat(file)).size <= MAX_LOCAL_IMAGE_BYTES) data = await fs.readFile(file);
      }
      const image = data && (await toWordImage(data));
      if (image) images[source] = image;
    } catch {
      // Reported below as a missing picture
    }
  }
  return images;
}

export async function buildDocxFromHtml(
  html: string,
  outputPath: string,
  baseDir: string,
  useDefaultLook = true
): Promise<string[]> {
  const images = await loadImages(html, baseDir);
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
  const warnings: string[] = [];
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
