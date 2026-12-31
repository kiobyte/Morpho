// Regression tests for format conversion quality: non-silent fallbacks, timeouts, integrity,
// non-LibreOffice DOCX layout (headers/footers, landscape tables, OMML formulas, charts, textboxes),
// HTML-to-Word heading contrast & styling, and Excel chart preservation/warnings.
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  Document,
  Footer,
  Header,
  HeadingLevel,
  Math as DocxMath,
  MathFraction,
  MathRadical,
  MathRun,
  MathSuperScript,
  Packer,
  PageNumber,
  PageOrientation,
  Paragraph,
  Tab,
  Table,
  TableCell,
  TableRow,
  TextRun,
} from 'docx';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import * as XLSX from 'xlsx';

import {
  configureDocumentPrinter,
  convertDocument,
  documentPrintTimeout,
  findHeadlessBrowser,
  headlessBrowser,
} from '../dist-server/server/engines/docEngine.js';
import { embedLocalFiles, inlineLocalStylesheets, wordPictureSizes } from '../dist-server/server/engines/documentPictures.js';
import { assertSoundDocx, convertOmmlToMathMl, prepareDocxWithoutLibreOffice } from '../dist-server/server/engines/docxLayout.js';
import { resolveFfmpegCommand } from '../dist-server/server/engines/ffmpegLocator.js';
import { convertMedia, cutShort, detectFfmpeg } from '../dist-server/server/engines/mediaEngine.js';
import {
  libreOfficeDetection,
  libreOfficeTimeout,
} from '../dist-server/server/engines/officeLocator.js';
import { inspectExcelPackage, renderOoxmlChartToSvg } from '../dist-server/server/engines/ooxmlCharts.js';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { resolveSevenZipCommand, sevenZipDetection } from '../dist-server/server/engines/sevenZipLocator.js';
import { toEnglish } from '../dist-server/shared/messages.js';
import { createConverter } from './helpers/convert.mjs';
import { hasAudioEncoder } from './helpers/ffmpeg.mjs';

const HAS_CHROME = Boolean(findHeadlessBrowser());

async function buildRichDocx() {
  const cols = Array.from({ length: 12 }, (_, i) => `指标${i + 1}`);
  const wideTable = new Table({
    rows: [
      new TableRow({ children: cols.map((c) => new TableCell({ children: [new Paragraph(c)] })) }),
      new TableRow({ children: cols.map((_, i) => new TableCell({ children: [new Paragraph(`V${100 + i}`)] })) }),
    ],
  });

  const doc = new Document({
    sections: [
      {
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                children: [
                  new TextRun('机密页眉 HEADER-01'),
                  new TextRun({ children: [new Tab(), '居中栏目'] }),
                  new TextRun({ children: [new Tab(), '第 ', PageNumber.CURRENT, '/', PageNumber.TOTAL_PAGES, ' 页'] }),
                ],
              }),
            ],
          }),
        },
        footers: { default: new Footer({ children: [new Paragraph('统一页脚 FOOTER-99')] }) },
        children: [
          new Paragraph({ text: '第一章：公式与正文', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            children: [
              new TextRun('质能方程：'),
              new DocxMath({
                children: [
                  new MathRun('E = m'),
                  new MathSuperScript({ children: [new MathRun('c')], superScript: [new MathRun('2')] }),
                ],
              }),
            ],
          }),
          new Paragraph({
            children: [
              new DocxMath({
                children: [
                  new MathRun('x = '),
                  new MathFraction({
                    numerator: [
                      new MathRun('-b ± '),
                      new MathRadical({
                        children: [
                          new MathSuperScript({ children: [new MathRun('b')], superScript: [new MathRun('2')] }),
                          new MathRun(' - 4ac'),
                        ],
                      }),
                    ],
                    denominator: [new MathRun('2a')],
                  }),
                ],
              }),
            ],
          }),
          new Paragraph('EXTRA_BLOCK_ANCHOR'),
          new Paragraph('第一章结束'),
        ],
      },
      {
        properties: { page: { size: { orientation: PageOrientation.LANDSCAPE } } },
        headers: { default: new Header({ children: [new Paragraph('横向页眉 LANDSCAPE-HDR')] }) },
        footers: { default: new Footer({ children: [new Paragraph('横向页脚 LANDSCAPE-FTR')] }) },
        children: [
          new Paragraph({ text: '第二章：横向宽表', heading: HeadingLevel.HEADING_1 }),
          wideTable,
        ],
      },
    ],
  });

  const baseBuf = await Packer.toBuffer(doc);
  const zip = await JSZip.loadAsync(baseBuf);
  let xml = await zip.file('word/document.xml').async('string');
  const extraXml = `
<w:p>
  <m:oMathPara>
    <m:oMath>
      <m:nary>
        <m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/></m:naryPr>
        <m:sub><m:r><m:t>i=1</m:t></m:r></m:sub>
        <m:sup><m:r><m:t>n</m:t></m:r></m:sup>
        <m:e><m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub></m:e>
      </m:nary>
    </m:oMath>
  </m:oMathPara>
</w:p>
<w:p><w:r><w:drawing><wp:inline><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>文本框内容：圆面积 </w:t></w:r><m:oMath><m:r><m:t>A = π</m:t></m:r><m:sSup><m:e><m:r><m:t>r</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
<w:p><w:r><w:drawing><wp:inline><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdWordChart1"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  xml = xml.replace(/<w:p>(?:(?!<\/w:p>)[\s\S])*EXTRA_BLOCK_ANCHOR[\s\S]*?<\/w:p>/, extraXml);
  zip.file('word/document.xml', xml);

  let rels = await zip.file('word/_rels/document.xml.rels').async('string');
  rels = rels.replace(
    '</Relationships>',
    '<Relationship Id="rIdWordChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/></Relationships>'
  );
  zip.file('word/_rels/document.xml.rels', rels);
  zip.file(
    'word/charts/chart1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Word 内嵌图表</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/>
      <c:tx><c:v>指标</c:v></c:tx>
      <c:cat><c:strLit><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numLit><c:pt idx="0"><c:v>40</c:v></c:pt><c:pt idx="1"><c:v>85</c:v></c:pt></c:numLit></c:val>
    </c:ser></c:barChart></c:plotArea>
  </c:chart>
</c:chartSpace>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function buildChartWorkbook({ withChartSheet = true, withChartEx = false, withPicture = false } = {}) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['季度', '收入', '利润'],
      ['Q1', 120, 30],
      ['Q2', 180, 55],
      ['Q3', 240, 82],
    ]),
    '财务'
  );
  const base = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const zip = await JSZip.loadAsync(base);

  // Column chart referencing workbook cells directly (no cached values)
  zip.file(
    'xl/charts/chart1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>季度收入柱状图</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea><c:barChart><c:barDir val="col"/>
      <c:ser><c:idx val="0"/><c:order val="0"/>
        <c:tx><c:strRef><c:f>财务!$B$1</c:f></c:strRef></c:tx>
        <c:cat><c:strRef><c:f>财务!$A$2:$A$4</c:f></c:strRef></c:cat>
        <c:val><c:numRef><c:f>财务!$B$2:$B$4</c:f></c:numRef></c:val>
      </c:ser>
    </c:barChart></c:plotArea>
  </c:chart>
</c:chartSpace>`
  );

  const picMarkup = withPicture ? '<xdr:oneCellAnchor><xdr:pic/></xdr:oneCellAnchor>' : '';
  const cxMarkup = withChartEx
    ? '<xdr:twoCellAnchor><xdr:graphicFrame><a:graphic><a:graphicData><cx:chart xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" r:id="rId2"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor>'
    : '';
  zip.file(
    'xl/drawings/drawing1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <xdr:twoCellAnchor><xdr:graphicFrame><a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor>
  ${cxMarkup}
  ${picMarkup}
</xdr:wsDr>`
  );
  zip.file(
    'xl/drawings/_rels/drawing1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
  ${withChartEx ? '<Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2014/relationships/chartEx" Target="../charts/chartEx1.xml"/>' : ''}
</Relationships>`
  );
  if (withChartEx) {
    zip.file('xl/charts/chartEx1.xml', '<?xml version="1.0" encoding="UTF-8"?><cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"/>');
  }
  zip.file(
    'xl/worksheets/_rels/sheet1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`
  );
  const ws1 = await zip.file('xl/worksheets/sheet1.xml').async('string');
  zip.file('xl/worksheets/sheet1.xml', ws1.replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>'));

  if (withChartSheet) {
    zip.file(
      'xl/charts/chart2.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>独立饼图页</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:order val="0"/>
      <c:tx><c:v>占比</c:v></c:tx>
      <c:cat><c:strRef><c:f>财务!$A$2:$A$4</c:f></c:strRef></c:cat>
      <c:val><c:numRef><c:f>财务!$B$2:$B$4</c:f></c:numRef></c:val>
    </c:ser></c:pieChart></c:plotArea>
  </c:chart>
</c:chartSpace>`
    );
    zip.file(
      'xl/chartsheets/sheet1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><drawing r:id="rId1"/></chartsheet>`
    );
    zip.file(
      'xl/chartsheets/_rels/sheet1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing2.xml"/>
</Relationships>`
    );
    zip.file(
      'xl/drawings/drawing2.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <xdr:absoluteAnchor><xdr:graphicFrame><a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:absoluteAnchor>
</xdr:wsDr>`
    );
    zip.file(
      'xl/drawings/_rels/drawing2.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart2.xml"/>
</Relationships>`
    );
    const wbXml = await zip.file('xl/workbook.xml').async('string');
    zip.file('xl/workbook.xml', wbXml.replace('</sheets>', '<sheet name="独立图表" sheetId="2" r:id="rIdChartSheet"/></sheets>'));
    const wbRels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
    zip.file(
      'xl/_rels/workbook.xml.rels',
      wbRels.replace(
        '</Relationships>',
        '<Relationship Id="rIdChartSheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>'
      )
    );
  }

  return zip.generateAsync({ type: 'nodebuffer' });
}

async function writePosixNodeScript(dir, name, code) {
  const file = path.join(dir, name);
  await fs.writeFile(file, `#!/usr/bin/env node\n${code}\n`, { mode: 0o755 });
  return file;
}

describe('Conversion quality regressions', () => {
  let converter;
  const origDetectLo = libreOfficeDetection.get;
  const origLoTimeout = libreOfficeTimeout.ms;
  const origPrintTimeout = documentPrintTimeout.ms;
  const origFindBrowser = headlessBrowser.find;

  before(async () => {
    converter = await createConverter('quality');
  });

  afterEach(() => {
    libreOfficeDetection.get = origDetectLo;
    libreOfficeTimeout.ms = origLoTimeout;
    documentPrintTimeout.ms = origPrintTimeout;
    headlessBrowser.find = origFindBrowser;
    configureDocumentPrinter(undefined);
  });

  after(async () => {
    await converter.dispose();
  });

  describe('DOCX non-LibreOffice layout, fallback transparency, and integrity', () => {
    it('rejects malformed DOCX XML and encrypted OLE2 DOCX before LibreOffice', async () => {
      let loCalled = false;
      libreOfficeDetection.get = async () => {
        loCalled = true;
        return { available: true, version: 'Mock', command: 'soffice' };
      };

      const validBuf = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('ok')] }] }));
      const brokenZip = await JSZip.loadAsync(validBuf);
      const docXml = await brokenZip.file('word/document.xml').async('string');
      brokenZip.file('word/document.xml', docXml.slice(0, 120));
      await assert.rejects(
        converter.convert('broken.docx', await brokenZip.generateAsync({ type: 'nodebuffer' }), 'pdf'),
        /文件已损坏或不完整/
      );
      assert.equal(loCalled, false, 'damaged DOCX should fail before invoking LibreOffice');

      const encrypted = Buffer.concat([
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        Buffer.alloc(64),
        Buffer.from('EncryptedPackage', 'utf16le'),
      ]);
      await assert.rejects(assertSoundDocx(encrypted), /密码/);
    });

    it('emits an explicit warning when LibreOffice fails and never falls back silently', async () => {
      const richDocx = await buildRichDocx();
      const missingBinary = path.join(converter.work, 'missing-soffice-bin');
      libreOfficeDetection.get = async () => ({ available: true, version: 'Mock 24', command: missingBinary });

      configureDocumentPrinter(async (_url, output) => {
        const pdf = await PDFDocument.create();
        pdf.addPage();
        await fs.writeFile(output, await pdf.save());
      });

      const { warnings } = await converter.convert('lo-fail.docx', richDocx, 'pdf');
      assert.ok(
        warnings.some((w) => w.includes('LibreOffice 转换失败，已改用内置排版引擎生成 PDF')),
        `expected explicit LibreOffice failure fallback warning, got: ${JSON.stringify(warnings)}`
      );
    });

    it('enforces LibreOffice timeout and validates LibreOffice output integrity on POSIX', { skip: process.platform === 'win32' }, async () => {
      const richDocx = await buildRichDocx();
      configureDocumentPrinter(async (_url, output) => {
        const pdf = await PDFDocument.create();
        pdf.addPage();
        await fs.writeFile(output, await pdf.save());
      });

      const slowBin = await writePosixNodeScript(converter.work, 'slow-soffice', 'setTimeout(() => {}, 30000);');
      libreOfficeDetection.get = async () => ({ available: true, version: 'Slow 24', command: slowBin });
      libreOfficeTimeout.ms = 250;
      const t0 = Date.now();
      const timedOut = await converter.convert('lo-timeout.docx', richDocx, 'pdf');
      assert.ok(Date.now() - t0 < 8_000, 'timed-out LibreOffice process must be terminated promptly');
      assert.ok(
        timedOut.warnings.some((w) => w.includes('LibreOffice 转换超时，已改用内置排版引擎生成 PDF')),
        `expected timeout fallback warning, got: ${JSON.stringify(timedOut.warnings)}`
      );

      const corruptBin = await writePosixNodeScript(
        converter.work,
        'corrupt-soffice',
        `const fs = require('node:fs');
         const path = require('node:path');
         const outIdx = process.argv.indexOf('--outdir');
         const outdir = process.argv[outIdx + 1];
         const src = process.argv[process.argv.length - 1];
         const base = path.basename(src, path.extname(src));
         fs.writeFileSync(path.join(outdir, base + '.pdf'), 'NOT_A_VALID_PDF');`
      );
      libreOfficeTimeout.ms = origLoTimeout;
      libreOfficeDetection.get = async () => ({ available: true, version: 'Corrupt 24', command: corruptBin });
      const corrupted = await converter.convert('lo-corrupt.docx', richDocx, 'pdf');
      assert.ok(
        corrupted.warnings.some((w) => w.includes('LibreOffice 转换失败，已改用内置排版引擎生成 PDF')),
        `expected corrupt LibreOffice output to trigger fallback warning, got: ${JSON.stringify(corrupted.warnings)}`
      );
    });

    it('preserves headers, footers, landscape sections, OMML formulas, textboxes, and charts without LibreOffice', async () => {
      const richDocx = await buildRichDocx();
      const prepared = await prepareDocxWithoutLibreOffice(path.join(converter.work, 'rich.docx'), richDocx);
      const pdfHtml = prepared.buildPdfHtml('rich.docx');

      // Section 1 portrait + 3-slot header/footer + page counters
      assert.match(pdfHtml, /@page docx-sec-0 \{ size: 210mm 297mm;/);
      assert.match(pdfHtml, /@top-left \{ content: "机密页眉 HEADER-01"/);
      assert.match(pdfHtml, /@top-center \{ content: "居中栏目"/);
      assert.match(pdfHtml, /@top-right \{ content: "第 " counter\(page\) "\/" counter\(pages\) " 页"/);
      assert.match(pdfHtml, /@bottom-left \{ content: "统一页脚 FOOTER-99"/);
      // Section 2 landscape + its own header/footer
      assert.match(pdfHtml, /@page docx-sec-1 \{ size: 297mm 210mm;/);
      assert.match(pdfHtml, /@top-left \{ content: "横向页眉 LANDSCAPE-HDR"/);
      assert.match(pdfHtml, /@bottom-left \{ content: "横向页脚 LANDSCAPE-FTR"/);
      // MathML Core elements for fraction, radical, superscript, summation, and nested textbox math
      assert.match(pdfHtml, /<math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML"/);
      assert.match(pdfHtml, /<mfrac>/);
      assert.match(pdfHtml, /<msqrt>/);
      assert.match(pdfHtml, /<munderover>/);
      assert.match(pdfHtml, /<aside class="docx-textbox">[\s\S]*文本框内容：圆面积[\s\S]*<math/);
      assert.match(pdfHtml, /<figure class="docx-chart"><svg[\s\S]*Word 内嵌图表/);

      // Markdown & TXT preserve formula text and text boxes instead of dropping them
      libreOfficeDetection.get = async () => ({ available: false });
      const md = (await converter.convert('rich.docx', richDocx, 'md')).text;
      assert.match(md, /E = mc\^2/);
      assert.match(md, /4ac/);
      assert.match(md, /文本框内容：圆面积/);
      assert.match(md, /Word 内嵌图表/);

      // Real Chromium PDF verification when Chromium/Chrome is present
      if (HAS_CHROME) {
        const { bytes, warnings } = await converter.convert('rich-real.docx', richDocx, 'pdf');
        assert.match(warnings.join(), /安装 LibreOffice/);
        await withPdfDocument(bytes, (pdf) => {
          assert.equal(pdf.pageCount, 2);
          const p1 = pdf.getPageSize(0);
          const p2 = pdf.getPageSize(1);
          assert.ok(p1.width < p1.height, `page 1 should be portrait, got ${p1.width}x${p1.height}`);
          assert.ok(p2.width > p2.height, `page 2 should be landscape, got ${p2.width}x${p2.height}`);
          const t1 = pdf.getPageText(0);
          const t2 = pdf.getPageText(1);
          assert.match(t1, /HEADER-01/);
          assert.match(t1, /FOOTER-99/);
          assert.match(t1, /1\/2/);
          assert.match(t1, /文本框内容/);
          assert.match(t1, /Word 内嵌图表/);
          assert.match(t2, /LANDSCAPE-HDR/);
          assert.match(t2, /LANDSCAPE-FTR/);
          assert.match(t2, /指标12/);
        });
      }
    });

    it('reports honest warnings for unsupported DOCX features and RTF without LibreOffice', async () => {
      libreOfficeDetection.get = async () => ({ available: false });
      const baseBuf = await Packer.toBuffer(
        new Document({
          sections: [
            {
              headers: { default: new Header({ children: [new Paragraph('H')] }) },
              children: [new Paragraph('Body')],
            },
          ],
        })
      );
      const zip = await JSZip.loadAsync(baseBuf);
      const docXml = await zip.file('word/document.xml').async('string');
      const augmented = docXml.replace(
        '<w:sectPr>',
        '<w:p><w:r><w:drawing><cx:chart xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"/></w:drawing></w:r></w:p>' +
          '<w:p><w:r><w:object><o:OLEObject/></w:object></w:r></w:p>' +
          '<w:sectPr><w:cols w:num="2"/>'
      );
      zip.file('word/document.xml', augmented);
      zip.file('word/diagrams/data1.xml', '<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>');
      const hdrPath = Object.keys(zip.files).find((k) => /^word\/header\d+\.xml$/.test(k));
      if (hdrPath) {
        const hdr = await zip.file(hdrPath).async('string');
        zip.file(hdrPath, hdr.replace('</w:hdr>', '<w:p><w:r><w:drawing/></w:r></w:p></w:hdr>'));
      }
      const prepared = await prepareDocxWithoutLibreOffice(path.join(converter.work, 'warn.docx'), await zip.generateAsync({ type: 'nodebuffer' }));
      const joined = prepared.warnings.join('\n');
      assert.match(joined, /SmartArt/);
      assert.match(joined, /扩展或无法解析的图表/);
      assert.match(joined, /旧版 OLE/);
      assert.match(joined, /页眉或页脚中包含图片或表格/);
      assert.match(joined, /多栏版式/);

      const rtf = '{\\rtf1\\ansi Hello RTF}';
      const rtfDocx = await converter.convert('note.rtf', rtf, 'docx');
      assert.ok(rtfDocx.warnings.some((w) => w.includes('RTF 仅保留纯文本')));
    });

    it('escapes header CSS breakout payloads, decodes OMML numeric entities, and handles degHide/eqArr/groupChr', async () => {
      // 1. Header/footer CSS breakout payload must never close <style>
      const secDoc = await Packer.toBuffer(
        new Document({
          sections: [
            {
              headers: {
                default: new Header({
                  children: [new Paragraph('SAFE"</style><div id="pwned">INJECTED</div><style>a{content:"')],
                }),
              },
              children: [new Paragraph('Normal body')],
            },
          ],
        })
      );
      const secPrep = await prepareDocxWithoutLibreOffice(path.join(converter.work, 'hdr-inject.docx'), secDoc);
      const secHtml = secPrep.buildPdfHtml('hdr-inject.docx');
      assert.ok(!secHtml.includes('</style><div id="pwned">'), 'header text must never break out of <style>');
      assert.match(secHtml, /\\3c \/style\\3e /);

      // 2. OMML numeric entities (hex & decimal), bare <m:degHide/>, <m:eqArr>, and stretchy <m:groupChr>
      const acc = convertOmmlToMathMl(
        '<m:oMath><m:acc><m:accPr><m:chr m:val="&#x0302;"/></m:accPr><m:e><m:r><m:t>&#x03B1;+&#946;</m:t></m:r></m:e></m:acc></m:oMath>',
        false
      );
      assert.ok(!acc.mathml.includes('&amp;#x0302;'), 'hex entity in m:chr must not double-escape');
      assert.ok(acc.mathml.includes('\u0302'), 'accent character U+0302 must be decoded');
      assert.equal(acc.text, 'α+β');

      const rad = convertOmmlToMathMl(
        '<m:oMath><m:rad><m:radPr><m:degHide/></m:radPr><m:deg><m:r><m:t>9</m:t></m:r></m:deg><m:e><m:r><m:t>y</m:t></m:r></m:e></m:rad></m:oMath>',
        false
      );
      assert.match(rad.mathml, /<msqrt>/);
      assert.ok(!rad.mathml.includes('<mroot>'), 'bare <m:degHide/> must hide degree');
      assert.equal(rad.text, '√(y)');

      const eqArr = convertOmmlToMathMl(
        '<m:oMath><m:eqArr><m:e><m:r><m:t>f(x)=a</m:t></m:r></m:e><m:e><m:r><m:t>g(x)=b</m:t></m:r></m:e></m:eqArr></m:oMath>',
        true
      );
      assert.equal(eqArr.text, 'f(x)=a; g(x)=b');

      const grp = convertOmmlToMathMl(
        '<m:oMath><m:groupChr><m:groupChrPr><m:chr m:val="&#x23DF;"/><m:pos m:val="bot"/></m:groupChrPr><m:e><m:r><m:t>a+b</m:t></m:r></m:e></m:groupChr></m:oMath>',
        false
      );
      assert.match(grp.mathml, /stretchy="true"/);
    });

    it('resolves nested mc:AlternateContent, self-closing header tags, continuous sections, and DOCX->HTML styling', async () => {
      // 1. Nested mc:AlternateContent inside textbox picks supported Choice once and resolves inner Fallback without duplication
      const baseNested = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('NESTED_ANCHOR')] }] }));
      const nestedZip = await JSZip.loadAsync(baseNested);
      const nestedXml = (await nestedZip.file('word/document.xml').async('string')).replace(
        /<w:p>(?:(?!<\/w:p>)[\s\S])*NESTED_ANCHOR[\s\S]*?<\/w:p>/,
        `<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
          <mc:Choice Requires="wps"><w:drawing><wp:inline><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>
            <w:p><w:r><w:t>OUTER_START </w:t></w:r><mc:AlternateContent><mc:Choice Requires="w14"><w:r><w:t>INNER_CHOICE</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>INNER_FALLBACK</w:t></w:r></mc:Fallback></mc:AlternateContent><w:r><w:t> OUTER_END</w:t></w:r></w:p>
          </w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>
          <mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>VML_DUPLICATE</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback>
        </mc:AlternateContent></w:r></w:p>`
      );
      nestedZip.file('word/document.xml', nestedXml);
      const nestedPrep = await prepareDocxWithoutLibreOffice(
        path.join(converter.work, 'nested-mc.docx'),
        await nestedZip.generateAsync({ type: 'nodebuffer' })
      );
      assert.match(nestedPrep.bodyHtml, /OUTER_START INNER_FALLBACK OUTER_END/);
      assert.ok(!nestedPrep.bodyHtml.includes('INNER_CHOICE'), 'unresolved inner Choice must not concatenate with Fallback');
      assert.ok(!nestedPrep.bodyHtml.includes('VML_DUPLICATE'), 'outer VML Fallback must be discarded when DrawingML Choice is used');

      // 2. Self-closing <w:t/>, <w:fldSimple w:instr="PAGE"/>, and <w:br/> inside header
      const hdrDoc = await Packer.toBuffer(
        new Document({
          sections: [
            {
              headers: { default: new Header({ children: [new Paragraph('HDR_PLACEHOLDER')] }) },
              children: [new Paragraph('Body')],
            },
          ],
        })
      );
      const hdrZip = await JSZip.loadAsync(hdrDoc);
      const hdrFile = Object.keys(hdrZip.files).find((k) => /^word\/header\d+\.xml$/.test(k));
      const hdrXml = await hdrZip.file(hdrFile).async('string');
      hdrZip.file(
        hdrFile,
        hdrXml.replace(
          /<w:p\b[\s\S]*?<\/w:p>/,
          '<w:p><w:r><w:t/><w:t>Hello</w:t><w:br/><w:t>World</w:t><w:tab/></w:r><w:fldSimple w:instr=" PAGE "/><w:r><w:tab/><w:t>Right</w:t></w:r></w:p>'
        )
      );
      const hdrPrep = await prepareDocxWithoutLibreOffice(
        path.join(converter.work, 'self-close-hdr.docx'),
        await hdrZip.generateAsync({ type: 'nodebuffer' })
      );
      const hdrPdfHtml = hdrPrep.buildPdfHtml('self-close-hdr.docx');
      assert.match(hdrPdfHtml, /@top-left \{ content: "Hello\\A World";/);
      assert.match(hdrPdfHtml, /@top-center \{ content: counter\(page\);/);
      assert.ok(!hdrPdfHtml.includes('</w:r>'), 'self-closing <w:t/> must not swallow sibling XML tags');

      // 3. Continuous section break shares previous page name; self-closing <w:sectPr/> & even/Sec2-titlePg emit warning
      const secDoc = await Packer.toBuffer(
        new Document({
          sections: [
            {
              headers: {
                default: new Header({ children: [new Paragraph('ODD-HDR')] }),
                even: new Header({ children: [new Paragraph('EVEN-HDR')] }),
              },
              children: [new Paragraph('SEC1_ANCHOR'), new Paragraph('SEC2_BODY')],
            },
          ],
        })
      );
      const secZip = await JSZip.loadAsync(secDoc);
      const sXml = (await secZip.file('word/document.xml').async('string'))
        .replace(
          /<w:p>(?:(?!<\/w:p>)[\s\S])*SEC1_ANCHOR[\s\S]*?<\/w:p>/,
          '<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>Before self-closing sectPr</w:t></w:r></w:p>'
        )
        .replace(/<w:sectPr\b/, '<w:sectPr><w:type w:val="continuous"/></w:sectPr><!--keep--><w:sectPr')
        .replace(/<w:sectPr><w:type w:val="continuous"\/><\/w:sectPr><!--keep-->/, '');
      secZip.file('word/document.xml', sXml);
      const contPrep = await prepareDocxWithoutLibreOffice(
        path.join(converter.work, 'even-sect.docx'),
        await secZip.generateAsync({ type: 'nodebuffer' })
      );
      assert.equal(
        (contPrep.buildPdfHtml('even-sect.docx').match(/<section class="docx-section/g) ?? []).length,
        2,
        'self-closing <w:sectPr/> must split sections'
      );
      assert.ok(
        contPrep.warnings.some((w) => w.includes('奇偶页不同或后续分节首页不同的页眉页脚')),
        `expected even/titlePg header warning, got: ${JSON.stringify(contPrep.warnings)}`
      );

      // Continuous section with matching page geometry does not force a new CSS @page name
      const contDoc = await Packer.toBuffer(
        new Document({
          sections: [
            { children: [new Paragraph('Intro 1-col')] },
            { properties: { type: 'continuous' }, children: [new Paragraph('Cont same page')] },
          ],
        })
      );
      const contHtml = (
        await prepareDocxWithoutLibreOffice(path.join(converter.work, 'cont.docx'), contDoc)
      ).buildPdfHtml('cont.docx');
      const secClasses = [...contHtml.matchAll(/class="docx-section (docx-sec-\d+)/g)].map((m) => m[1]);
      assert.deepEqual(secClasses, ['docx-sec-0', 'docx-sec-0']);

      // 4. DOCX -> HTML export includes math/textbox/chart styles and falls back to first-page header when default is absent
      libreOfficeDetection.get = async () => ({ available: false });
      const firstOnlyDoc = await Packer.toBuffer(
        new Document({
          sections: [
            {
              properties: { titlePage: true },
              headers: { first: new Header({ children: [new Paragraph('FIRST-ONLY-HDR')] }) },
              children: [new Paragraph('Title Page Body')],
            },
          ],
        })
      );
      const htmlOut = (await converter.convert('first-only.docx', firstOnlyDoc, 'html')).text;
      assert.match(htmlOut, /\.docx-math-block/);
      assert.match(htmlOut, /\.docx-textbox/);
      assert.match(htmlOut, /\.docx-chart/);
      assert.match(htmlOut, /FIRST-ONLY-HDR/);
    });

    it('rejects corrupt-XML DOCX produced by LibreOffice on POSIX', { skip: process.platform === 'win32' }, async () => {
      const corruptDocxBin = await writePosixNodeScript(
        converter.work,
        'corrupt-docx-soffice',
        `const fs = require('node:fs');
         const path = require('node:path');
         const JSZip = require(${JSON.stringify(path.resolve('node_modules/jszip'))});
         const outIdx = process.argv.indexOf('--outdir');
         const outdir = process.argv[outIdx + 1];
         const src = process.argv[process.argv.length - 1];
         const base = path.basename(src, path.extname(src));
         const z = new JSZip();
         z.file('[Content_Types].xml', '<Types/>');
         z.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>TRUNCATED');
         z.generateAsync({ type: 'nodebuffer' }).then((b) => fs.writeFileSync(path.join(outdir, base + '.docx'), b));`
      );
      libreOfficeDetection.get = async () => ({ available: true, version: 'CorruptDocx 24', command: corruptDocxBin });
      await assert.rejects(
        converter.convert('from-rtf.rtf', '{\\rtf1\\ansi Safe fallback}', 'docx'),
        /LibreOffice 生成的结果文件不完整或已损坏/
      );
    });
  });

  describe('HTML to Word heading contrast and styling', () => {
    it('keeps gradient, CSS-variable, external-stylesheet, and dark-body white headings readable in Word', async () => {
      const dir = path.join(converter.work, 'html-word');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'theme.css'), '.ext-hero { background-color: #1e293b; } .ext-hero h1 { color: #ffffff; }');

      const inspectFirstParagraph = async (name, html) => {
        const file = path.join(dir, name);
        await fs.writeFile(file, html);
        const { bytes, warnings } = await converter.convert(name, file, 'docx');
        const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml').async('string');
        const p = xml.match(/<w:p\b[\s\S]*?<\/w:p>/)?.[0] ?? '';
        const fill = p.match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/i)?.[1]?.toUpperCase();
        const color = p.match(/<w:color\b[^>]*w:val="([0-9A-Fa-f]{6})"/i)?.[1]?.toUpperCase();
        return { p, fill, color, warnings, xml };
      };

      // 1. Dark linear-gradient banner preserves solid dark shading + white heading
      const grad = await inspectFirstParagraph(
        'gradient.html',
        '<html><head><style>.hero { background: linear-gradient(135deg, #1e3a8a, #3b82f6); } .hero h1 { color: #fff; }</style></head><body><div class="hero"><h1>渐变深底白色标题</h1></div></body></html>'
      );
      assert.ok(grad.fill && grad.fill !== 'FFFFFF', `gradient banner should keep dark shading, got ${grad.fill}`);
      assert.equal(grad.color, 'FFFFFF');

      // 2. External stylesheet preserves dark shading + white heading
      const ext = await inspectFirstParagraph(
        'ext.html',
        '<html><head><link rel="stylesheet" href="theme.css"></head><body><div class="ext-hero"><h1>外链样式白色标题</h1></div></body></html>'
      );
      assert.equal(ext.fill, '1E293B');
      assert.equal(ext.color, 'FFFFFF');

      // 3. Dark-mode body (white text on Word's white page) is auto-adjusted to dark ink with warning
      const darkBody = await inspectFirstParagraph(
        'dark-body.html',
        '<html><head><style>body { background-color: #0f172a; color: #f8fafc; } h1 { color: #ffffff; }</style></head><body><h1>暗色页白色标题</h1></body></html>'
      );
      assert.equal(darkBody.color, '14171C');
      assert.ok(darkBody.warnings.some((w) => w.includes('浅色或低对比度文字颜色已自动调整')));

      // 4. Explicit white heading on white paper is adjusted to dark ink with warning
      const explicitWhite = await inspectFirstParagraph(
        'white.html',
        '<html><body><h1 style="color: white">白纸纯白标题</h1></body></html>'
      );
      assert.equal(explicitWhite.color, '14171C');
      assert.ok(explicitWhite.warnings.some((w) => w.includes('浅色或低对比度文字颜色已自动调整')));

      // 5. Default dark Word Heading1 inside dark shading without explicit color becomes white
      const darkDefaultH1 = await inspectFirstParagraph(
        'dark-h1.html',
        '<html><head><style>.card { background-color: #0f172a; }</style></head><body><div class="card"><h1>深底默认标题</h1></div></body></html>'
      );
      assert.equal(darkDefaultH1.fill, '0F172A');
      assert.equal(darkDefaultH1.color, 'FFFFFF');

      // 6. Inline SVG is rasterized into an embedded PNG drawing instead of being dropped
      const withSvg = await inspectFirstParagraph(
        'svg.html',
        '<html><body><p>图表：</p><svg width="120" height="60" viewBox="0 0 120 60"><rect width="120" height="60" fill="#2563eb"/></svg></body></html>'
      );
      assert.match(withSvg.xml, /<w:drawing\b/);
    });

    it('fixes default text inside dark cards/tables, shorthand gradient overlays, 148 named colors, nested SVGs, and WCAG 3.0 floor', async () => {
      const dir = path.join(converter.work, 'html-word-extended');
      await fs.mkdir(dir, { recursive: true });

      // 1. Dark card containing H1, p, th, td with NO explicit color must all receive light text
      const darkCardFile = path.join(dir, 'dark-card.html');
      await fs.writeFile(
        darkCardFile,
        '<html><head><style>.card{background:#0f172a;} th{background:#1e293b;} td{background:#0f172a;}</style></head>' +
          '<body><div class="card"><h1>Card H1</h1><p>Card Body</p><table><tr><th>Dark TH</th></tr><tr><td>Dark TD</td></tr></table></div></body></html>'
      );
      const darkCard = await converter.convert('dark-card.html', darkCardFile, 'docx');
      const darkCardXml = await (await JSZip.loadAsync(darkCard.bytes)).file('word/document.xml').async('string');
      for (const label of ['Card H1', 'Card Body', 'Dark TH', 'Dark TD']) {
        const runMatch = darkCardXml.match(new RegExp(`<w:r\\b[^>]*>(?:(?!</w:r>)[\\s\\S])*?<w:t[^>]*>${label}</w:t>[\\s\\S]*?</w:r>`));
        assert.ok(runMatch, `run for ${label} should exist`);
        const fg = runMatch[0].match(/<w:color\b[^>]*w:val="([0-9A-Fa-f]{6})"/i)?.[1]?.toUpperCase();
        assert.ok(fg === 'FFFFFF' || fg === 'F8FAFC', `${label} over dark shading must get light ink, got ${fg}`);
      }

      // 2. Shorthand base color + translucent gradient overlay preserves dark shading, and W3C named color dodgerblue resolves
      const gradFile = path.join(dir, 'shorthand-named.html');
      await fs.writeFile(
        gradFile,
        '<html><head><style>' +
          '.ov{background:#1e293b linear-gradient(rgba(255,255,255,0.2),transparent);color:#fff;}' +
          '.named{background:linear-gradient(dodgerblue,deepskyblue);color:#fff;}' +
          '.pale{color:#94a3b8;} .midgray{color:#a0a0a0;}' +
          '</style></head><body>' +
          '<div class="ov"><h1>Overlay Hero</h1></div>' +
          '<div class="named"><h1>Dodgerblue Hero</h1></div>' +
          '<p class="pale">Slate 400</p><p class="midgray">Mid Gray</p>' +
          '<svg width="160" height="80" xmlns="http://www.w3.org/2000/svg"><rect width="160" height="80" fill="#0f766e"/><svg x="10" y="10" width="60" height="60"><circle cx="30" cy="30" r="24" fill="#fff"/></svg></svg>' +
          '</body></html>'
      );
      const gradRes = await converter.convert('shorthand-named.html', gradFile, 'docx');
      const gradZip = await JSZip.loadAsync(gradRes.bytes);
      const gradXml = await gradZip.file('word/document.xml').async('string');
      const paras = [...gradXml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
      const ovPara = paras.find((p) => p.includes('Overlay Hero')) ?? '';
      assert.match(ovPara, /w:fill="4B5462"/i, 'dark #1e293b base + 20% white overlay must blend to dark #4B5462');
      assert.match(ovPara, /w:val="FFFFFF"/i);
      const namedPara = paras.find((p) => p.includes('Dodgerblue Hero')) ?? '';
      assert.match(namedPara, /w:fill="0FA8FF"/i, 'W3C named colors dodgerblue/deepskyblue must resolve');
      const palePara = paras.find((p) => p.includes('Slate 400')) ?? '';
      assert.match(palePara, /w:val="14171C"/i, 'pale #94a3b8 on white (contrast < 3.0) must be darkened');
      const midPara = paras.find((p) => p.includes('Mid Gray')) ?? '';
      assert.match(midPara, /w:val="14171C"/i, 'pale #a0a0a0 on white (contrast < 3.0) must be darkened');
      assert.match(gradXml, /<w:drawing\b/, 'nested <svg> must rasterize into embedded PNG drawing');
    });

    it('blocks parent directory traversal, symlink escapes, and nested </style> CSS breakout in local files', async () => {
      const parentDir = path.join(converter.work, 'sec-parent');
      const docDir = path.join(parentDir, 'sub');
      await fs.mkdir(docDir, { recursive: true });
      const secretCss = path.join(parentDir, 'secret.css');
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      );
      const secretPng = path.join(parentDir, 'secret.png');
      await fs.writeFile(secretCss, 'body { color: #ff00ff; }');
      await fs.writeFile(secretPng, tinyPng);
      await fs.writeFile(path.join(docDir, 'nested-breakout.css'), 'h1{color:red}</sty</stylele><div id="pwn">X</div><style>');

      if (process.platform !== 'win32') {
        await fs.symlink(secretCss, path.join(docDir, 'link.css')).catch(() => {});
        await fs.symlink(secretPng, path.join(docDir, 'link.png')).catch(() => {});
      }

      const html =
        '<link rel="stylesheet" href="../secret.css">' +
        '<link rel="stylesheet" href="link.css">' +
        '<link rel="stylesheet" href="nested-breakout.css">' +
        '<img src="../secret.png"><img src="link.png">';

      const inlined = await inlineLocalStylesheets(html, docDir);
      assert.ok(!inlined.includes('#ff00ff'), 'parent traversal and symlink CSS must never be inlined');
      assert.ok(!/<\/style><div id="pwn">/i.test(inlined), 'nested </sty</stylele> must not close <style> tag');
      assert.equal((inlined.match(/<\/style>/gi) ?? []).length, 1);

      const embedded = await embedLocalFiles(html, docDir);
      assert.ok(!embedded.html.includes('data:image/png'), 'parent traversal and symlink images must never be embedded');
      assert.ok(embedded.warnings.length > 0);
    });
  });

  describe('Excel charts, chartsheets, warnings, and XML integrity', () => {
    it('renders column, bar, line, area, pie, doughnut, and scatter OOXML charts to SVG', () => {
      const sampleXml = (plotXml) => `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>测试图表</a:t></a:r></a:p></c:rich></c:tx></c:title>
  <c:plotArea>${plotXml}</c:plotArea></c:chart>
</c:chartSpace>`;
      const catVal =
        '<c:ser><c:tx><c:v>S1</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strLit></c:cat>' +
        '<c:val><c:numLit><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numLit></c:val></c:ser>';
      const scatter =
        '<c:scatterChart><c:ser><c:tx><c:v>XY</c:v></c:tx>' +
        '<c:xVal><c:numLit><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>3</c:v></c:pt></c:numLit></c:xVal>' +
        '<c:yVal><c:numLit><c:pt idx="0"><c:v>2</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt></c:numLit></c:yVal></c:ser></c:scatterChart>';
      for (const [kind, xml] of [
        ['col', `<c:barChart><c:barDir val="col"/>${catVal}</c:barChart>`],
        ['bar', `<c:barChart><c:barDir val="bar"/>${catVal}</c:barChart>`],
        ['line', `<c:lineChart>${catVal}</c:lineChart>`],
        ['area', `<c:areaChart>${catVal}</c:areaChart>`],
        ['pie', `<c:pieChart>${catVal}</c:pieChart>`],
        ['doughnut', `<c:doughnutChart>${catVal}</c:doughnutChart>`],
        ['scatter', scatter],
      ]) {
        const rendered = renderOoxmlChartToSvg(sampleXml(xml));
        assert.ok(rendered, `${kind} should render`);
        assert.equal(rendered.chartType, kind);
        assert.match(rendered.svg, /^<svg\b[\s\S]*测试图表[\s\S]*<\/svg>$/);
      }
    });

    it('preserves OOXML charts and standalone chartsheets in HTML and PDF and warns on non-visual or unsupported exports', async () => {
      const workbookBuf = await buildChartWorkbook({ withChartSheet: true, withChartEx: false, withPicture: false });

      // HTML preserves both the embedded chart (resolved from cells) and the standalone chartsheet
      const htmlRes = await converter.convert('charts.xlsx', workbookBuf, 'html');
      assert.match(htmlRes.text, /<svg\b[\s\S]*季度收入柱状图/);
      assert.match(htmlRes.text, /<h2>独立图表<\/h2>[\s\S]*<svg\b[\s\S]*独立饼图页/);
      assert.deepEqual(htmlRes.warnings, []);

      // PDF preserves both charts (verified via real Chromium when installed)
      if (HAS_CHROME) {
        const pdfRes = await converter.convert('charts.xlsx', workbookBuf, 'pdf');
        assert.deepEqual(pdfRes.warnings, []);
        await withPdfDocument(pdfRes.bytes, (pdf) => {
          const allText = Array.from({ length: pdf.pageCount }, (_, i) => pdf.getPageText(i)).join('\n');
          assert.match(allText, /季度收入柱状图/);
          assert.match(allText, /独立饼图页/);
        });
      }

      // Plain XLSX -> XLSX preserves the original package byte-for-byte (including charts); stripMetadata rebuild warns explicitly
      const reXlsx = await converter.convert('charts.xlsx', workbookBuf, 'xlsx');
      assert.equal(reXlsx.result.engineUsed, 'XLSX (original)');
      assert.deepEqual(reXlsx.bytes, workbookBuf);
      assert.deepEqual(reXlsx.warnings, []);
      const strippedXlsx = await converter.convert('charts.xlsx', workbookBuf, 'xlsx', { stripMetadata: true });
      assert.ok(strippedXlsx.warnings.some((w) => w.includes('包含 2 个图表') && w.includes('图表未保留')));
      const csv = await converter.convert('charts.xlsx', workbookBuf, 'csv');
      assert.ok(csv.warnings.some((w) => w.includes('包含 2 个图表') && w.includes('CSV 格式仅保留数据')));

      // Extended chartEx and embedded picture trigger honest warnings in HTML/PDF
      const mixedBuf = await buildChartWorkbook({ withChartSheet: false, withChartEx: true, withPicture: true });
      const mixedHtml = await converter.convert('mixed.xlsx', mixedBuf, 'html');
      assert.ok(mixedHtml.warnings.some((w) => w.includes('1 个图表无法直接渲染')));
      assert.ok(mixedHtml.warnings.some((w) => w.includes('1 张嵌入图片')));
    });

    it('rejects truncated worksheet XML inside a valid-CRC XLSX archive instead of returning an empty table', async () => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a', 'b'], [1, 2]]), 'S');
      const zip = await JSZip.loadAsync(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
      const sheetXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
      zip.file('xl/worksheets/sheet1.xml', sheetXml.slice(0, 120));
      await assert.rejects(
        converter.convert('truncated.xlsx', await zip.generateAsync({ type: 'nodebuffer' }), 'json'),
        /文件已损坏或不完整/
      );
    });

    it('detects charts in ODS and legacy BIFF8 XLS packages and preserves single-row worksheets', async () => {
      const odsZip = new JSZip();
      odsZip.file('content.xml', '<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"/>');
      odsZip.file('Object 1/content.xml', '<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0"><chart:chart/></office:document-content>');
      const odsReport = await inspectExcelPackage(await odsZip.generateAsync({ type: 'nodebuffer' }));
      assert.equal(odsReport.totalCharts, 1);
      assert.equal(odsReport.unrenderedCharts, 1);

      const biff8WithChart = Buffer.concat([
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        Buffer.from([0x09, 0x08, 0x10, 0x00, 0x00, 0x06, 0x20, 0x00]),
      ]);
      const xlsReport = await inspectExcelPackage(biff8WithChart);
      assert.equal(xlsReport.totalCharts, 1);
      assert.equal(xlsReport.unrenderedCharts, 1);

      // Single-row non-blank worksheet must not be silently dropped in HTML/CSV
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['项目', '状态', '负责人']]), '单行');
      const oneRow = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const html = (await converter.convert('one-row.xlsx', oneRow, 'html')).text;
      assert.match(html, /<th>项目<\/th><th>状态<\/th><th>负责人<\/th>/);
    });

    it('renders sparse null-gap, 100%-stacked area/neg-col, CJK-rotated, combo, scatter-X, and >12-slice pie charts cleanly', () => {
      const wrap = (title, plot) =>
        `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`;

      // 1. Sparse null-gap line chart (missing idx 2, 3) -> no NaN, renders segmented polylines
      const sparseLine = renderOoxmlChartToSvg(
        wrap(
          '空值断点折线图',
          `<c:lineChart><c:ser><c:tx><c:v>温度</c:v></c:tx>` +
            `<c:cat><c:strLit><c:pt idx="0"><c:v>Mon</c:v></c:pt><c:pt idx="1"><c:v>Tue</c:v></c:pt><c:pt idx="2"><c:v>Wed</c:v></c:pt><c:pt idx="3"><c:v>Thu</c:v></c:pt><c:pt idx="4"><c:v>Fri</c:v></c:pt><c:pt idx="5"><c:v>Sat</c:v></c:pt></c:strLit></c:cat>` +
            `<c:val><c:numLit><c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="1"><c:v>18</c:v></c:pt><c:pt idx="4"><c:v>24</c:v></c:pt><c:pt idx="5"><c:v>21</c:v></c:pt></c:numLit></c:val></c:ser></c:lineChart>`
        )
      );
      assert.ok(sparseLine && !sparseLine.svg.includes('NaN'));
      assert.equal((sparseLine.svg.match(/<polyline\b/g) ?? []).length, 2, 'two non-gap runs produce two polyline segments');

      // 2. 100% stacked area uses cumulative ribbon polygons up to 100%
      const pctArea = renderOoxmlChartToSvg(
        wrap(
          '100% 堆叠面积图',
          `<c:areaChart><c:grouping val="percentStacked"/>` +
            `<c:ser><c:tx><c:v>A</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>40</c:v></c:pt><c:pt idx="1"><c:v>60</c:v></c:pt></c:numLit></c:val></c:ser>` +
            `<c:ser><c:tx><c:v>B</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>60</c:v></c:pt><c:pt idx="1"><c:v>40</c:v></c:pt></c:numLit></c:val></c:ser>` +
            `</c:areaChart>`
        )
      );
      assert.ok(pctArea && !pctArea.svg.includes('NaN'));
      assert.match(pctArea.svg, /100%/);
      assert.equal((pctArea.svg.match(/<path\b/g) ?? []).length, 2);

      // 3. 100% stacked column with negatives includes negative tick rather than clamping to [0, 100]
      const negPctCol = renderOoxmlChartToSvg(
        wrap(
          '负值 100% 堆叠柱状图',
          `<c:barChart><c:barDir val="col"/><c:grouping val="percentStacked"/>` +
            `<c:ser><c:tx><c:v>正</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>60</c:v></c:pt></c:numLit></c:val></c:ser>` +
            `<c:ser><c:tx><c:v>负</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>-40</c:v></c:pt></c:numLit></c:val></c:ser>` +
            `</c:barChart>`
        )
      );
      assert.ok(negPctCol && !negPctCol.svg.includes('NaN'));
      assert.match(negPctCol.svg, /-\d+%/, 'negative percent tick must appear on Y axis');

      // 4. Dense CJK column chart rotates X-axis labels; horizontal bar expands left margin
      const cats12 = Array.from({ length: 12 }, (_, i) => `<c:pt idx="${i}"><c:v>第${i + 1}周期华东区域业务</c:v></c:pt>`).join('');
      const vals12 = Array.from({ length: 12 }, (_, i) => `<c:pt idx="${i}"><c:v>${(i + 1) * 10}</c:v></c:pt>`).join('');
      const cjkCol = renderOoxmlChartToSvg(
        wrap('长中文柱图', `<c:barChart><c:barDir val="col"/><c:ser><c:tx><c:v>营收</c:v></c:tx><c:cat><c:strLit>${cats12}</c:strLit></c:cat><c:val><c:numLit>${vals12}</c:numLit></c:val></c:ser></c:barChart>`)
      );
      assert.ok(cjkCol && cjkCol.svg.includes('rotate(-32'));

      const horizBar = renderOoxmlChartToSvg(
        wrap(
          '长中文水平条图',
          `<c:barChart><c:barDir val="bar"/><c:ser><c:tx><c:v>值</c:v></c:tx>` +
            `<c:cat><c:strLit><c:pt idx="0"><c:v>人工智能与云计算核心产品研发部</c:v></c:pt></c:strLit></c:cat>` +
            `<c:val><c:numLit><c:pt idx="0"><c:v>180</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>`
        )
      );
      assert.ok(horizBar && !horizBar.svg.includes('NaN'));
      const axisX = Number(horizBar.svg.match(/<line x1="([\d.]+)" y1="[\d.]+" x2="[\d.]+" y2="[\d.]+" stroke="#e2e8f0"/)?.[1] ?? 0);
      assert.ok(axisX >= 140, `horizontal bar left margin should expand for long CJK labels, got x=${axisX}`);

      // 5. Combo chart (column + line overlay) renders bars AND polyline with secondary right axis
      const combo = renderOoxmlChartToSvg(
        wrap(
          '组合图表',
          `<c:barChart><c:barDir val="col"/><c:ser><c:tx><c:v>营收</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>1200</c:v></c:pt><c:pt idx="1"><c:v>2400</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>` +
            `<c:lineChart><c:ser><c:tx><c:v>增长率</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>0.15</c:v></c:pt><c:pt idx="1"><c:v>0.35</c:v></c:pt></c:numLit></c:val></c:ser></c:lineChart>`
        )
      );
      assert.ok(combo && combo.svg.includes('<rect') && combo.svg.includes('<polyline') && combo.svg.includes('text-anchor="start"'));

      // 6. Scatter chart with negative X & Y renders X-axis ticks and negative Y ticks
      const scatter = renderOoxmlChartToSvg(
        wrap(
          '负坐标散点图',
          `<c:scatterChart><c:ser><c:tx><c:v>A</c:v></c:tx>` +
            `<c:xVal><c:numLit><c:pt idx="0"><c:v>-50</c:v></c:pt><c:pt idx="1"><c:v>80</c:v></c:pt></c:numLit></c:xVal>` +
            `<c:yVal><c:numLit><c:pt idx="0"><c:v>-30</c:v></c:pt><c:pt idx="1"><c:v>90</c:v></c:pt></c:numLit></c:val></c:ser></c:scatterChart>`.replace('</c:val>', '</c:yVal>')
        )
      );
      assert.ok(scatter && scatter.svg.includes('>-50<') && scatter.svg.includes('>-100<'));

      // 7. Pie chart with 14 slices adds "+3" summary row instead of overflowing
      const pieCats = Array.from({ length: 14 }, (_, i) => `<c:pt idx="${i}"><c:v>分类${i + 1}</c:v></c:pt>`).join('');
      const pieVals = Array.from({ length: 14 }, (_, i) => `<c:pt idx="${i}"><c:v>${140 - i * 8}</c:v></c:pt>`).join('');
      const pie14 = renderOoxmlChartToSvg(
        wrap('多切片饼图', `<c:pieChart><c:ser><c:tx><c:v>占比</c:v></c:tx><c:cat><c:strLit>${pieCats}</c:strLit></c:cat><c:val><c:numLit>${pieVals}</c:numLit></c:val></c:ser></c:pieChart>`)
      );
      assert.ok(pie14 && pie14.svg.includes('… +3'));
    });

    it('isolates hidden-sheet charts, formats date/leading-equals chart formulas, and rejects truncated workbook/sharedStrings/ODS XML', async () => {
      // 1. Workbook with formatted dates, currency, percentage, leading '=' formula chart, and HIDDEN sheet with confidential chart
      const wb = XLSX.utils.book_new();
      const wsVis = XLSX.utils.aoa_to_sheet([
        ['Date', 'Revenue', 'Margin'],
        [45292, 12500.5, 0.245],
        [45323, 18900.0, 0.312],
      ]);
      wsVis.A2.z = 'yyyy-mm-dd';
      wsVis.A3.z = 'yyyy-mm-dd';
      wsVis.B2.z = '$#,##0.00';
      wsVis.B3.z = '$#,##0.00';
      wsVis.C2.z = '0.0%';
      wsVis.C3.z = '0.0%';
      XLSX.utils.book_append_sheet(wb, wsVis, 'Q1 Sales & Ops');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Exec', 'Bonus'], ['CEO', 999999]]), 'HiddenPayroll');
      wb.Workbook = { Sheets: [{ name: 'Q1 Sales & Ops', Hidden: 0 }, { name: 'HiddenPayroll', Hidden: 1 }] };

      const zip = await JSZip.loadAsync(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
      zip.file('xl/worksheets/sheet1.xml', (await zip.file('xl/worksheets/sheet1.xml').async('string')).replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>'));
      zip.file('xl/worksheets/_rels/sheet1.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>');
      zip.file('xl/drawings/drawing1.xml', '<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:twoCellAnchor><xdr:graphicFrame><a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>');
      zip.file('xl/drawings/_rels/drawing1.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>');
      zip.file(
        'xl/charts/chart1.xml',
        `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Date Equals Chart</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:lineChart><c:ser><c:tx><c:v>Margin</c:v></c:tx><c:cat><c:numRef><c:f>='Q1 Sales &amp; Ops'!$A$2:$A$3</c:f></c:numRef></c:cat><c:val><c:numRef><c:f>='Q1 Sales &amp; Ops'!$C$2:$C$3</c:f></c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`
      );

      // Attach confidential chart to HIDDEN sheet2
      zip.file('xl/worksheets/sheet2.xml', (await zip.file('xl/worksheets/sheet2.xml').async('string')).replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>'));
      zip.file('xl/worksheets/_rels/sheet2.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing2.xml"/></Relationships>');
      zip.file('xl/drawings/drawing2.xml', '<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:twoCellAnchor><xdr:graphicFrame><a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>');
      zip.file('xl/drawings/_rels/drawing2.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart2.xml"/></Relationships>');
      zip.file(
        'xl/charts/chart2.xml',
        `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>SECRET_HIDDEN_PAYROLL_CHART</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:tx><c:v>Bonus</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>CEO</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>999999</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`
      );

      const multiBuf = await zip.generateAsync({ type: 'nodebuffer' });
      const htmlRes = await converter.convert('hidden-isolation.xlsx', multiBuf, 'html');
      assert.ok(htmlRes.text.includes('Date Equals Chart'), 'leading = formula chart must render');
      assert.ok(htmlRes.text.includes('2024-01-01'), 'date serial must format as ISO date on chart axis');
      assert.ok(!htmlRes.text.includes('>45292<'), 'raw Excel date serial must not appear on chart axis');
      assert.ok(!htmlRes.text.includes('SECRET_HIDDEN_PAYROLL_CHART'), 'hidden-sheet chart must never leak onto visible sheets');
      assert.ok(htmlRes.warnings.some((w) => w.includes('HiddenPayroll')));
      assert.ok(!htmlRes.warnings.some((w) => w.includes('无法直接渲染')));

      // 2. Truncated xl/workbook.xml, xl/sharedStrings.xml, and ODS content.xml all reject with DAMAGED_FILE
      const simpleWb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(simpleWb, XLSX.utils.aoa_to_sheet([['K', 'V'], ['Alpha', 1]]), 'S');
      const xlsxBase = XLSX.write(simpleWb, { type: 'buffer', bookType: 'xlsx', bookSST: true });
      for (const part of ['xl/workbook.xml', 'xl/sharedStrings.xml']) {
        const z = await JSZip.loadAsync(xlsxBase);
        const raw = await z.file(part).async('string');
        z.file(part, raw.slice(0, 50));
        await assert.rejects(
          converter.convert(`trunc-${path.basename(part)}.xlsx`, await z.generateAsync({ type: 'nodebuffer' }), 'json'),
          /文件已损坏或不完整/
        );
      }
      const odsBase = XLSX.write(simpleWb, { type: 'buffer', bookType: 'ods' });
      const odsZip = await JSZip.loadAsync(odsBase);
      odsZip.file('content.xml', (await odsZip.file('content.xml').async('string')).slice(0, 80));
      await assert.rejects(
        converter.convert('trunc.ods', await odsZip.generateAsync({ type: 'nodebuffer' }), 'json'),
        /文件已损坏或不完整/
      );
    });
  });

  describe('Browser timeouts, PDF integrity, and pdf-lib CJK fallback', () => {
    it('fails with a timeout error rather than silently degrading to plain text when browser printing times out', async () => {
      configureDocumentPrinter(async () => {
        throw Object.assign(new Error('文档排版超时，文件可能过大或样式过于复杂'), { code: 'PRINT_TIMEOUT' });
      });
      await assert.rejects(converter.convert('slow.md', '# Slow\n', 'pdf'), /文档排版超时/);
    });

    it('rejects corrupt PDF output from browser printer and warns distinctly on browser failure vs missing browser', async () => {
      headlessBrowser.find = () => null;
      configureDocumentPrinter(async (_url, output) => {
        await fs.writeFile(output, 'NOT_A_PDF');
      });

      const failedBrowser = await converter.convert('fallback.md', '# 中文标题 🚀\n\n测试正文内容与 ASCII。\n', 'pdf');
      assert.equal(failedBrowser.result.engineUsed, 'pdf-lib + System Font');
      assert.ok(failedBrowser.warnings.some((w) => w.includes('浏览器排版失败，已降级为纯文本 PDF')));
      assert.ok(!failedBrowser.warnings.some((w) => w.includes('没有找到能排版的浏览器')));
      await withPdfDocument(failedBrowser.bytes, (pdf) => {
        assert.ok(pdf.pageCount >= 1);
        const text = pdf.getPageText(0);
        assert.match(text, /ASCII/);
        // When a CJK font is available on the host (e.g. NotoSansCJK .ttc on Linux, YaHei on Windows, PingFang on macOS),
        // Simplified Chinese text must be preserved without .ttc FontCollection crash or dropped glyphs.
        if (text.includes('中文')) {
          assert.match(text, /中文标题/);
          assert.match(text, /测试正文/);
        }
      });

      configureDocumentPrinter(undefined);
      const missingBrowser = await converter.convert('no-browser.md', '# Hello\n', 'pdf');
      assert.ok(missingBrowser.warnings.some((w) => w.includes('没有找到能排版的浏览器')));
    });

    it('terminates a hung headless browser after documentPrintTimeout on POSIX', { skip: process.platform === 'win32' }, async () => {
      const hangBrowser = await writePosixNodeScript(converter.work, 'hang-browser', 'setTimeout(() => {}, 30000);');
      headlessBrowser.find = () => hangBrowser;
      documentPrintTimeout.ms = 250;
      const t0 = Date.now();
      await assert.rejects(converter.convert('hang-cli.md', '# Hang\n', 'pdf'), /文档排版超时/);
      assert.ok(Date.now() - t0 < 8_000, 'hung headless browser must be terminated promptly');
    });

    it('renders visible CJK glyphs in pdf-lib fallback for 100+ Han chars, handles empty HTML, and translates new messages', async () => {
      headlessBrowser.find = () => null;
      configureDocumentPrinter(undefined);

      const poem =
        '# 简体中文长文档测试\n\n' +
        '春眠不觉晓处处闻啼鸟夜来风雨声花落知多少。床前明月光疑是地上霜举头望明月低头思故乡。' +
        '白日依山尽黄河入海流欲穷千里目更上一层楼。国破山河在城春草木深感时花溅泪恨别鸟惊心。' +
        '两个黄鹂鸣翠柳一行白鹭上青天窗含西岭千秋雪门泊东吴万里船。人生自古谁无死留取丹心照汗青。';
      const longZh = await converter.convert('long-zh.md', poem, 'pdf');
      assert.equal(longZh.result.engineUsed, 'pdf-lib + System Font');
      await withPdfDocument(longZh.bytes, (pdf) => {
        const text = pdf.getPageText(0);
        assert.ok(pdf.pageCount >= 1);
        // Pixel check catches CFF-only font regressions (e.g. NotoSansCJK.ttc) where text extracts cleanly but renders 100% blank white!
        if (text.includes('春眠不觉晓')) {
          const { data } = pdf.renderPage(0, 1, { grayscale: true });
          let inkPixels = 0;
          for (let i = 0; i < data.length; i++) {
            if (data[i] < 220) inkPixels++;
          }
          assert.ok(inkPixels > 1500, `pdf-lib CJK fallback must draw visible non-blank glyphs, found only ${inkPixels} dark pixels`);
        } else {
          // On hosts without a TrueType CJK font (only CFF Noto + Latin DejaVu), must warn explicitly instead of silent tofu
          assert.ok(
            longZh.warnings.some((w) => w.includes('未找到可用的 TrueType 中文字体')),
            `expected explicit missing TrueType CJK font warning, got: ${JSON.stringify(longZh.warnings)}`
          );
        }
      });

      // Comment-only / empty HTML must not crash pdf-lib font subsetting
      const emptyHtml = await converter.convert('empty-comment.html', '<!-- only comment -->', 'pdf');
      assert.equal(emptyHtml.result.engineUsed, 'pdf-lib + System Font');
      await withPdfDocument(emptyHtml.bytes, (pdf) => {
        assert.equal(pdf.pageCount, 1);
      });

      // Newly added messages translate to English with zero Han characters remaining
      for (const zh of [
        '已降级生成纯文本 PDF',
        '文档包含奇偶页不同或后续分节首页不同的页眉页脚，内置排版仅按默认页眉页脚输出',
        '本机未找到可用的 TrueType 中文字体，降级生成的纯文本 PDF 中中文字符可能无法显示；安装浏览器或 LibreOffice 可完整排版',
        '当前 7-Zip 未包含 RAR 解压模块，请使用支持 RAR 的完整版本',
        'Excel 工作簿已原样保存 (2 个工作表)',
        '无法完成音频时长校验，请检查音轨',
        '源音轨没有有效时长，已按解码样本重建时间戳，请核对音频',
        '音频疑似严重截短，实际只解码出 0.021 秒，未保存',
        '容器标明的时长不准确，实际解码约 1.24 秒',
      ]) {
        const en = toEnglish(zh);
        assert.ok(!/[\u4e00-\u9fff]/.test(en), `expected English translation for "${zh}", got "${en}"`);
      }
    });
  });

  describe('Adversarial hardening & ported integrity regressions', () => {
    it('prevents infinite loops on extreme chart bounds and stack overflow / OOM on huge sparse indices or ranges', () => {
      // Single point at 1e17 (1e17 + 1 === 1e17 in float64) must terminate immediately
      const scatterExtreme = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:scatterChart><c:ser><c:tx><c:v>Extreme</c:v></c:tx><c:xVal><c:numLit><c:pt idx="0"><c:v>1e17</c:v></c:pt></c:numLit></c:xVal><c:yVal><c:numLit><c:pt idx="0"><c:v>5</c:v></c:pt></c:numLit></c:yVal></c:ser></c:scatterChart></c:plotArea></c:chart></c:chartSpace>`;
      const scatterSvg = renderOoxmlChartToSvg(scatterExtreme);
      assert.ok(scatterSvg && scatterSvg.svg.includes('<circle'));

      // Range [-1e308, 1e308] where hi - lo overflows Infinity must terminate immediately without NaN
      const colOverflow = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:tx><c:v>Span</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>-1e308</c:v></c:pt><c:pt idx="1"><c:v>1e308</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
      const colSvg = renderOoxmlChartToSvg(colOverflow);
      assert.ok(colSvg && colSvg.svg.includes('<rect') && !colSvg.svg.includes('NaN'));

      // Huge sparse idx must compact safely without allocating 500k elements or overflowing call stack
      const sparseXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:tx><c:v>Sparse</c:v></c:tx><c:cat><c:strLit><c:pt idx="500000"><c:v>Late</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="500000"><c:v>42</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
      const sparseSvg = renderOoxmlChartToSvg(sparseXml);
      assert.ok(sparseSvg && sparseSvg.svg.includes('Late'));

      // Huge formula range must cap cell iteration cleanly
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['K', 'V'], ['X', 12]]), 'S');
      const hugeRangeXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:cat><c:strRef><c:f>S!$A$1:$Z$50000</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>S!$B$1:$B$50000</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
      const rangeSvg = renderOoxmlChartToSvg(hugeRangeXml, wb);
      assert.ok(rangeSvg && rangeSvg.svg.includes('<svg'));
    });

    it('formats real Excel date numCache categories, preserves stacked-col + line combos, and avoids mc:Fallback double counting', async () => {
      // Real Excel date category axis with <c:numCache><c:formatCode>yyyy-mm-dd</c:formatCode>
      const dateChartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:tx><c:v>Trend</c:v></c:tx><c:cat><c:numRef><c:f>Sheet1!$A$2:$A$3</c:f><c:numCache><c:formatCode>yyyy-mm-dd</c:formatCode><c:pt idx="0"><c:v>45292</c:v></c:pt><c:pt idx="1"><c:v>45323</c:v></c:pt></c:numCache></c:numRef></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numLit></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`;
      const dateSvg = renderOoxmlChartToSvg(dateChartXml);
      assert.ok(dateSvg);
      assert.match(dateSvg.svg, /2024-01-01/);
      assert.match(dateSvg.svg, /2024-02-01/);
      assert.ok(!dateSvg.svg.includes('>45292<'));

      // Stacked column + standard line combo preserves column stacking (60 + 70 = 130)
      const stackedComboXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea>
        <c:barChart><c:barDir val="col"/><c:grouping val="stacked"/>
          <c:ser><c:tx><c:v>A</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>60</c:v></c:pt></c:numLit></c:val></c:ser>
          <c:ser><c:tx><c:v>B</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>70</c:v></c:pt></c:numLit></c:val></c:ser>
        </c:barChart>
        <c:lineChart><c:grouping val="standard"/>
          <c:ser><c:tx><c:v>Rate</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>0.25</c:v></c:pt></c:numLit></c:val></c:ser>
        </c:lineChart>
      </c:plotArea></c:chart></c:chartSpace>`;
      const comboSvg = renderOoxmlChartToSvg(stackedComboXml);
      assert.ok(comboSvg);
      assert.match(comboSvg.svg, />140<|>150<|>130</, 'primary axis must cover stacked column total 60+70=130');

      // Excel 2016+ chartEx wrapped in mc:AlternateContent with fallback xdr:pic must NOT double-count embeddedPictures
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item', 'Val'], ['A', 1]]), 'S');
      const zip = await JSZip.loadAsync(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
      const sXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
      zip.file('xl/worksheets/sheet1.xml', sXml.replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>'));
      zip.file(
        'xl/worksheets/_rels/sheet1.xml.rels',
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>`
      );
      zip.file(
        'xl/drawings/drawing1.xml',
        `<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><mc:AlternateContent><mc:Choice Requires="cx1"><cx:chart r:id="rId1"/></mc:Choice><mc:Fallback><xdr:pic/></mc:Fallback></mc:AlternateContent></xdr:wsDr>`
      );
      zip.file(
        'xl/drawings/_rels/drawing1.xml.rels',
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.microsoft.com/office/2014/relationships/chartEx" Target="../charts/chartEx1.xml"/></Relationships>`
      );
      zip.file('xl/charts/chartEx1.xml', `<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"/>`);
      const report = await inspectExcelPackage(await zip.generateAsync({ type: 'nodebuffer' }), wb);
      assert.equal(report.unrenderedCharts, 1);
      assert.equal(report.embeddedPictures, 0);
    });

    it('blocks bare CR CSS injection in DOCX headers, handles paired w:br, tracked sectPrChange, fldSimple attrs, grouped textboxes, AlternateContent fallback, and single-pass OMML entities', async () => {
      // Single-pass OMML entity decoding: &amp;lt;tag&amp;gt; stays literal &lt;tag&gt; and &amp;#65; stays &#65;
      const ommlRes = convertOmmlToMathMl(
        `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>&amp;lt;tag&amp;gt; &amp;#65; &#x0302;</m:t></m:r></m:oMath>`,
        false
      );
      assert.match(ommlRes.text, /&lt;tag&gt;/);
      assert.match(ommlRes.text, /&#65;/);
      assert.ok(ommlRes.text.includes('\u0302'));

      // Build synthetic DOCX exercising CR injection, paired <w:br></w:br>, <w:fldSimple w:dirty="true">, tracked <w:sectPrChange>, grouped textboxes, and cx:chart fallback PNG
      const base = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('base')] }] }));
      const zip = await JSZip.loadAsync(base);
      const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
      zip.file('word/media/fallback.png', png1x1);
      zip.file(
        'word/header1.xml',
        `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>SAFE&#x0d;} } body { display: none !important; } @page { /*</w:t></w:r><w:tab/><w:fldSimple w:instr="PAGE" w:dirty="true"><w:r><w:t>999</w:t></w:r></w:fldSimple></w:p></w:hdr>`
      );
      const relsPath = 'word/_rels/document.xml.rels';
      const oldRels = await zip.file(relsPath).async('string');
      zip.file(
        relsPath,
        oldRels.replace(
          '</Relationships>',
          `<Relationship Id="rHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fallback.png"/></Relationships>`
        )
      );
      zip.file(
        'word/document.xml',
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>` +
        `<w:p><w:r><w:t>BODY_MUST_REMAIN_VISIBLE</w:t><w:br w:type="page"></w:br></w:r><m:oMath><m:f><m:num><m:r><m:t>x</m:t></m:r></m:num><m:den><m:r><m:t>y</m:t></m:r></m:den></m:f></m:oMath></w:p>` +
        `<w:p><w:r><w:drawing><wpg><w:txbxContent><w:p><w:r><w:t>GROUP_BOX_ONE</w:t></w:r></w:p></w:txbxContent><w:txbxContent><w:p><w:r><w:t>GROUP_BOX_TWO</w:t></w:r></w:p></w:txbxContent></wpg></w:drawing></w:r></w:p>` +
        `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="cx1"><w:drawing><cx:chart r:id="rMissing"/></w:drawing></mc:Choice><mc:Fallback><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Fallback></mc:AlternateContent></w:r></w:p>` +
        `<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:headerReference w:type="default" r:id="rHdr1"/></w:sectPr></w:pPr><w:r><w:t>SEC1_TEXT</w:t></w:r></w:p>` +
        `<w:p><w:r><w:t>SEC2_LANDSCAPE_TEXT</w:t></w:r></w:p>` +
        `<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:headerReference w:type="default" r:id="rHdr1"/><w:sectPrChange w:id="1"><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:sectPrChange></w:sectPr>` +
        `</w:body></w:document>`
      );

      const docxBuf = await zip.generateAsync({ type: 'nodebuffer' });
      const docxPath = path.join(converter.work, 'hardened.docx');
      await fs.writeFile(docxPath, docxBuf);
      const prepared = await prepareDocxWithoutLibreOffice(docxPath, docxBuf);
      const pdfHtml = prepared.buildPdfHtml('hardened');

      // Bare CR must be escaped as \A, not emitted raw
      assert.ok(!pdfHtml.includes('\r} } body'));
      assert.match(pdfHtml, /\\A \} \} body/);
      // Paired <w:fldSimple w:dirty="true"> emits counter(page) instead of static 999
      assert.match(pdfHtml, /counter\(page\)/);
      assert.ok(!pdfHtml.includes('"999"'));
      // Paired <w:br></w:br> preserved MathML and sections cleanly
      assert.match(pdfHtml, /<mfrac>/);
      assert.match(pdfHtml, /docx-sec-1[\s\S]*SEC2_LANDSCAPE_TEXT/);
      // Tracked <w:sectPrChange> kept active landscape 297x210mm
      assert.match(pdfHtml, /@page docx-sec-1 \{ size: 297mm 210mm;/);
      // Both text boxes inside grouped shape extracted
      assert.match(pdfHtml, /GROUP_BOX_ONE/);
      assert.match(pdfHtml, /GROUP_BOX_TWO/);
      // AlternateContent fell back from unrenderable cx:chart to Fallback PNG
      assert.match(pdfHtml, /data:image\/png;base64,/);

      if (HAS_CHROME) {
        libreOfficeDetection.get = async () => ({ available: false });
        const pdfRes = await converter.convert('hardened.docx', docxBuf, 'pdf');
        await withPdfDocument(pdfRes.bytes, (pdf) => {
          const allText = Array.from({ length: pdf.pageCount }, (_, i) => pdf.getPageText(i)).join('\n');
          assert.match(allText, /BODY_MUST_REMAIN_VISIBLE/, 'bare CR payload in header must not hide PDF body in Chromium');
          assert.match(allText, /SEC2_LANDSCAPE_TEXT/);
        });
      }
    });

    it('skips HTML comments in inlineLocalStylesheets, strips url() and resolves nested/chained CSS var() in HTML->DOCX, and orders w:color before w:sz', async () => {
      const dir = path.join(converter.work, 'html-edge');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'evil.css'), '--> <div id="INJECTED">HI</div> <!--');

      // Commented-out <link> must NOT be expanded
      const inlined = await inlineLocalStylesheets('<!-- <link rel="stylesheet" href="evil.css"> --><p>OK</p>', dir);
      assert.ok(!inlined.includes('INJECTED'), 'commented-out stylesheet link must remain untouched');

      // Nested <mc:Fallback> in wordPictureSizes must not truncate widths
      const nestedDocx = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('img')] }] }));
      const nestedZip = await JSZip.loadAsync(nestedDocx);
      nestedZip.file(
        'word/document.xml',
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><mc:Fallback><mc:Fallback><w:drawing><a:blip/></w:drawing></mc:Fallback></mc:Fallback><w:drawing><wp:extent cx="1905000"/><a:blip/></w:drawing></w:body></w:document>`
      );
      const nestedPath = path.join(dir, 'nested-fb.docx');
      await fs.writeFile(nestedPath, await nestedZip.generateAsync({ type: 'nodebuffer' }));
      const sized = await wordPictureSizes('<img src="a.png">', nestedPath);
      assert.match(sized, /width="200"/);

      // HTML -> DOCX: url("red-bg.png") must not match named color red; nested var(--x, rgba(...)) & chained vars resolve; w:color precedes w:sz
      const html = `<!doctype html><html><head><style>
        :root { --base: #0f172a; --chain: var(--base); }
        .u { background: url("red-bg.png") linear-gradient(135deg, #1e293b, #0f172a); color: #ffffff; }
        .v { background: linear-gradient(135deg, var(--missing, rgba(15, 23, 42, 1)), var(--chain)); }
      </style></head><body><h1 class="u">URL_GRADIENT</h1><h2 class="v">CHAIN_VAR_DARK</h2></body></html>`;
      const docxRes = await converter.convert('edge-css.html', html, 'docx');
      const docXml = await (await JSZip.loadAsync(docxRes.bytes)).file('word/document.xml').async('string');
      assert.ok(!docXml.includes('w:fill="CC0000"') && !docXml.includes('w:fill="FF0000"'), 'url("red-bg.png") must not be treated as red base color');
      assert.match(docXml, /w:fill="(?:0F172A|172033|1E293B)"/, 'chained and rgba-fallback CSS variables should resolve dark shading');
      // Verify any auto-inserted w:color inside w:rPr appears BEFORE w:sz when both are present
      for (const [rPr] of docXml.matchAll(/<w:rPr>[\s\S]*?<\/w:rPr>/g)) {
        const cIdx = rPr.indexOf('<w:color');
        const szIdx = rPr.indexOf('<w:sz');
        if (cIdx >= 0 && szIdx >= 0) {
          assert.ok(cIdx < szIdx, `<w:color> must precede <w:sz> inside <w:rPr>: ${rPr}`);
        }
      }
    });

    it('embeds local Markdown pictures into HTML while blocking parent traversal, and detects missing 7-Zip RAR module', async () => {
      const notesDir = path.join(converter.work, 'md-notes');
      await fs.mkdir(notesDir, { recursive: true });
      const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
      await fs.writeFile(path.join(converter.work, 'outside-secret.png'), png1x1);
      await fs.writeFile(path.join(notesDir, 'local.png'), png1x1);
      const mdPath = path.join(notesDir, 'note.md');
      const outHtml = path.join(notesDir, 'note.html');
      await fs.writeFile(mdPath, '![](local.png)\n\n![](../outside-secret.png)');
      const res = await convertDocument(mdPath, 'md', 'html', outHtml, {}, converter.work);
      const html = await fs.readFile(outHtml, 'utf-8');
      assert.equal(html.split('data:image/png;base64,').length - 1, 1);
      assert.ok((res.warnings ?? []).some((w) => w.includes('1 张图片')));

      // 7-Zip RAR module check
      const origGet = sevenZipDetection.get;
      try {
        sevenZipDetection.get = async () => ({ available: true, rar: false, source: 'system', command: '7za' });
        await assert.rejects(resolveSevenZipCommand('rar'), /RAR 解压模块/);
        assert.equal(await resolveSevenZipCommand('7z'), '7za');
      } finally {
        sevenZipDetection.get = origGet;
      }
    });

    it('rebuilds broken RealMedia audio timestamps AND still warns when a severely truncated MP3 (<10%) is converted', async (t) => {
      assert.match(cutShort(1.24, 0.021).join(), /0\.021 秒.*1\.24 秒/);
      assert.deepEqual(cutShort(1.216, 1.22), []);

      if (!(await detectFfmpeg()).available) return t.skip('Needs FFmpeg');
      const runFf = (args) => promisify(execFile)(resolveFfmpegCommand(), ['-v', 'error', ...args], { encoding: 'buffer' });

      // 1. Severely truncated MP3 (<10% of container duration) MUST still emit cutShort warning (fixes PR #27 regression)
      if (await hasAudioEncoder('libmp3lame')) {
        const fullMp3 = path.join(converter.work, 'full-10s.mp3');
        const truncMp3 = path.join(converter.work, 'trunc-4pct.mp3');
        const outWav = path.join(converter.work, 'trunc-4pct.wav');
        await runFf(['-y', '-f', 'lavfi', '-i', 'sine=f=440:d=10:r=44100', '-c:a', 'libmp3lame', '-b:a', '128k', fullMp3]);
        const raw = await fs.readFile(fullMp3);
        await fs.writeFile(truncMp3, raw.subarray(0, Math.floor(raw.length * 0.04)));
        const truncRes = await convertMedia(truncMp3, 'mp3', 'wav', outWav, {}, converter.work);
        assert.ok(
          (truncRes.warnings ?? []).some((w) => w.includes('可能没有下载完整')),
          `expected cutShort warning for 4%-truncated MP3, got: ${JSON.stringify(truncRes.warnings)}`
        );
      }

      // 2. RealMedia with broken audio timestamps preserves full decoded duration when converted to Opus
      if ((await hasAudioEncoder('real_144')) && (await hasAudioEncoder('libopus'))) {
        const rmInput = path.join(converter.work, 'clock.rmvb');
        const opusOut = path.join(converter.work, 'clock.opus');
        await runFf(['-y', '-f', 'lavfi', '-i', 'sine=f=700:d=1.2:r=8000', '-c:a', 'real_144', '-f', 'rm', rmInput]);
        const samples = async (src) => (await runFf(['-i', src, '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'])).stdout.length / 2;
        const rmRes = await convertMedia(rmInput, 'rmvb', 'opus', opusOut, {}, converter.work);
        const origSamples = await samples(rmInput);
        const outSamples = await samples(rmRes.outputPath);
        assert.ok(origSamples > 48_000);
        assert.ok(Math.abs(origSamples - outSamples) < 2400, `expected ~${origSamples} samples, got ${outSamples}`);
      }
    });
  });
});
