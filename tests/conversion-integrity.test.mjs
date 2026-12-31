import { it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { Document, Paragraph, Packer } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { convertData } from '../dist-server/server/engines/dataEngine.js';
import { configureDocumentPrinter, convertDocument } from '../dist-server/server/engines/docEngine.js';
import { checkPrintedPdf, runDocumentProcess, withPrintDeadline } from '../dist-server/server/engines/documentProcess.js';
import { libreOfficeDetection } from '../dist-server/server/engines/officeLocator.js';
import { cutShort, convertMedia, detectFfmpeg } from '../dist-server/server/engines/mediaEngine.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hasAudioEncoder } from './helpers/ffmpeg.mjs';
import { resolveFfmpegCommand } from '../dist-server/server/engines/ffmpegLocator.js';
import { sevenZipDetection, resolveSevenZipCommand } from '../dist-server/server/engines/sevenZipLocator.js';
import { wordPrintHtml } from '../dist-server/server/engines/wordPrint.js';

let dir, page, docx;
const detect = libreOfficeDetection.get;
const file = (name) => path.join(dir, name);
const convert = (name, target) => convertDocument(file(name), name.split('.')[1], target, file(name + '.' + target), {}, dir);

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-integrity-'));
  docx = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('TEST-001')] }] }));
  await fs.writeFile(file('source.docx'), docx);
  configureDocumentPrinter(async (url, output) => {
    page = await fs.readFile(new URL(url), 'utf8');
    const pdf = await PDFDocument.create();
    pdf.addPage();
    await fs.writeFile(output, await pdf.save());
  });
});
afterEach(() => { libreOfficeDetection.get = detect; });
after(async () => {
  configureDocumentPrinter(undefined);
  await fs.rm(dir, { recursive: true, force: true });
});

it('reports Office export failure even when detection succeeded', async () => {
  libreOfficeDetection.get = async () => ({ available: true, command: file('absent') });
  const result = await convert('source.docx', 'pdf');
  assert.match(result.warnings.join(), /LibreOffice.*失败/);
  assert.match(page, /TEST-001/);
  assert.equal(await checkPrintedPdf(result.outputPath), 1);
});

it('rejects a successful Office exit with a corrupt PDF before publishing', { skip: process.platform === 'win32' }, async () => {
  const cmd = file('bad-office');
  await fs.writeFile(cmd, '#!/bin/sh\nwhile [ "$1" != "--outdir" ]; do shift; done\nprintf invalid > "$2/bad.pdf"\n', { mode: 0o700 });
  libreOfficeDetection.get = async () => ({ available: true, command: cmd });
  const result = await convert('source.docx', 'pdf');
  assert.match(result.warnings.join(), /不完整/);
  assert.equal(await checkPrintedPdf(result.outputPath), 1);
  assert.ok(!(await fs.readdir(dir)).some((n) => n.startsWith('lo-')));
});

it('distinguishes cancellation and deadline expiry, even for an unresponsive printer', async () => {
  const never = () => new Promise(() => {});
  await assert.rejects(withPrintDeadline(never, undefined, 25), /超时/);
  const controller = new AbortController();
  const printing = withPrintDeadline(never, controller.signal);
  controller.abort();
  await assert.rejects(printing, /取消/);
  const args = ['-e', 'setInterval(() => {}, 500)'];
  await assert.rejects(runDocumentProcess(process.execPath, args, 'test', undefined, 80), /超时/);
  await runDocumentProcess(process.execPath, ['-e', 'process.exit(0)'], 'test');
});

it('refuses empty or truncated PDF files', async () => {
  for (const data of ['', '%PDF-', '%PDF-1.7\nbad\n%%EOF']) {
    await fs.writeFile(file('broken.pdf'), data);
    await assert.rejects(checkPrintedPdf(file('broken.pdf')), /无法读取|不完整/);
  }
});

it('discloses text-only RTF and script-free HTML', async () => {
  libreOfficeDetection.get = async () => ({ available: false });
  await fs.writeFile(file('a.rtf'), '{\\rtf1\\ansi Text}');
  assert.match((await convert('a.rtf', 'docx')).warnings.join(), /只提取了文字/);
  await fs.writeFile(file('a.html'), '<p>Text</p><script>document.write(123)</script>');
  assert.match((await convert('a.html', 'pdf')).warnings.join(), /动态/);
  assert.match(page, /default-src 'none'/);
});

it('keeps white titles readable by supplying a Word background for the gradient', async () => {
  await fs.writeFile(file('g.html'), '<style>header{background:linear-gradient(115deg,#102f54,#00867c);color:white}</style><header><h1>VISIBLE</h1></header>');
  const result = await convert('g.html', 'docx');
  const zip = await JSZip.loadAsync(await fs.readFile(result.outputPath));
  const xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /w:fill="102F54".*w:val="FFFFFF".*VISIBLE/);
  assert.match(result.warnings.join(), /渐变/);
});

it('preserves a real XLSX package but reports graphics omitted by the data report', async () => {
  const book = XLSX.utils.book_new(XLSX.utils.aoa_to_sheet([['A'], [12]]), 'Sales');
  const zip = await JSZip.loadAsync(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
  const name = 'xl/worksheets/sheet1.xml';
  const sheet = await zip.file(name).async('string');
  zip.file(name, sheet.replace('</worksheet>', '<conditionalFormatting sqref="A2"/></worksheet>'));
  zip.file('xl/charts/chart1.xml', '<chart/>');
  const original = await zip.generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(file('test.xlsx'), original);
  const run = (ext) => convertData(file('test.xlsx'), 'xlsx', ext, file('new.' + ext), {}, dir);
  const copy = await run('xlsx');
  assert.deepEqual(await fs.readFile(copy.outputPath), original);
  assert.match((await run('pdf')).warnings.join(), /图表、条件格式/);
});

it('retains explicit Word styling, orientation, text escaping and a stacked fraction without Office', async () => {
  const zip = await JSZip.loadAsync(docx);
  const word = async (formula) => {
    zip.file('word/document.xml', '<w:document xmlns:w="w" xmlns:m="m"><w:body><w:p><w:r><w:rPr><w:color w:val="174D97"/><w:sz w:val="52"/></w:rPr><w:t>&lt;img&gt;</w:t><w:br w:type="page"/></w:r><m:oMath>' + formula + '</m:oMath></w:p><w:sectPr><w:pgSz w:w="16838" w:h="11906"/></w:sectPr></w:body></w:document>');
    return wordPrintHtml(await zip.generateAsync({ type: 'nodebuffer' }), []);
  };
  const result = await word('<m:f><m:num><m:r><m:t>α+1</m:t></m:r></m:num><m:den><m:r><m:t>β−2</m:t></m:r></m:den></m:f>');
  assert.match(result, /font-size:26pt;color:#174D97/);
  assert.match(result, /&lt;img&gt;/);
  assert.match(result, /break-after:page/);
  assert.match(result, /<mfrac>.*α\+1.*β−2.*<\/mfrac>/);
  assert.match(result, /size:841.9pt 595.3pt/);
  await assert.rejects(word('<m:rad/>'), /公式/);
});

it('does not round a damaged short recording down to zero seconds', () => {
  assert.match(cutShort(1.24, 0.021).join(), /0\.021 秒.*1\.24 秒/);
  assert.deepEqual(cutShort(1.216, 1.22), []);
});

it('preserves decoded samples from RealMedia packets with a broken clock', async (t) => {
  if (!(await detectFfmpeg()).available || !(await hasAudioEncoder('real_144')) || !(await hasAudioEncoder('libopus'))) {
    return t.skip('Needs the RealAudio 14.4 and Opus encoders');
  }
  const run = (args) => promisify(execFile)(resolveFfmpegCommand(), ['-v', 'error', ...args], { encoding: 'buffer' });
  const input = file('clock.rmvb');
  await run(['-f', 'lavfi', '-i', 'sine=f=700:d=1.2:r=8000', '-c:a', 'real_144', '-f', 'rm', input]);
  const samples = async (source) => (await run(['-i', source, '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'])).stdout.length / 2;
  const result = await convertMedia(input, 'rmvb', 'opus', file('clock.opus'), {}, dir);
  const original = await samples(input);
  assert.ok(original > 48000);
  assert.ok(Math.abs(original - await samples(result.outputPath)) < 2400);
});

it('distinguishes missing RAR support from a damaged archive', async () => {
  const original = sevenZipDetection.get;
  try {
    sevenZipDetection.get = async () => ({ available: true, rar: false, command: '7zz' });
    await assert.rejects(resolveSevenZipCommand('rar'), /RAR 解压模块/);
    assert.equal(await resolveSevenZipCommand('7z'), '7zz');
  } finally {
    sevenZipDetection.get = original;
  }
});

it('embeds nearby Markdown pictures in HTML without including a parent folder', async () => {
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await fs.mkdir(file('notes'));
  await fs.writeFile(file('outside.png'), data);
  await fs.writeFile(file('notes/local.png'), data);
  await fs.writeFile(file('notes/test.md'), '![](local.png)\n\n![](../outside.png)');
  const output = await convert('notes/test.md', 'html');
  const html = await fs.readFile(output.outputPath, 'utf8');
  assert.equal(html.split('data:image/png;base64,').length - 1, 1);
  assert.match(output.warnings.join(), /1 张图片/);
});
