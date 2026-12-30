// Regression tests for format conversion quality: non-silent fallbacks, timeouts, integrity,
// non-LibreOffice DOCX layout (headers/footers, landscape tables, OMML formulas, charts, textboxes),
// HTML-to-Word heading contrast & styling, and Excel chart preservation/warnings.
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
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
  documentPrintTimeout,
  findHeadlessBrowser,
  headlessBrowser,
} from '../dist-server/server/engines/docEngine.js';
import { assertSoundDocx, prepareDocxWithoutLibreOffice } from '../dist-server/server/engines/docxLayout.js';
import {
  libreOfficeDetection,
  libreOfficeTimeout,
} from '../dist-server/server/engines/officeLocator.js';
import { inspectExcelPackage, renderOoxmlChartToSvg } from '../dist-server/server/engines/ooxmlCharts.js';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { createConverter } from './helpers/convert.mjs';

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

      // XLSX re-export & data-only targets warn explicitly instead of silently dropping charts
      const reXlsx = await converter.convert('charts.xlsx', workbookBuf, 'xlsx');
      assert.ok(reXlsx.warnings.some((w) => w.includes('包含 2 个图表') && w.includes('图表未保留')));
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
  });
});
