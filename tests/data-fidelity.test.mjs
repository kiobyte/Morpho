// Guards against silent data loss: every case here once produced wrong, partial or overwritten output.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import { PDFDocument, StandardFonts } from 'pdf-lib';

import { ConversionManager } from '../dist-server/server/engines/router.js';
import { PresetStore } from '../dist-server/server/engines/presetStore.js';
import { WatchFolderManager } from '../dist-server/server/engines/watchFolderEngine.js';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { detectLibreOffice } from '../dist-server/server/engines/officeLocator.js';
import { decodeText } from '../dist-server/server/engines/textDecoding.js';
import { sniffFileFormat } from '../dist-server/server/registry/fileSniffer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GBK bytes, because Node can only decode that encoding
const GBK = {
  姓名: 'd0d5c3fb',
  电话: 'b5e7bbb0',
  张三: 'd5c5c8fd',
  你好: 'c4e3bac3',
  世界: 'cac0bde7',
  合同: 'bacfcdac',
};
const gbk = (strings, ...words) =>
  Buffer.concat(
    strings.flatMap((s, i) => [Buffer.from(s, 'latin1'), Buffer.from(words[i] ? GBK[words[i]] : '', 'hex')])
  );
const utf16le = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

describe('Data fidelity', () => {
  let work;
  let manager;
  let counter = 0;

  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-fidelity-'));
    manager = new ConversionManager(path.join(work, 'temp'));
    await manager.init();
  });
  after(() => fs.rm(work, { recursive: true, force: true }));

  async function convert(name, content, target, options = {}) {
    const dir = path.join(work, `in-${++counter}`);
    await fs.mkdir(dir);
    const file = path.join(dir, name);
    await fs.writeFile(file, content);
    const detected = await sniffFileFormat(file, name);
    const upload = await manager.registerUpload(file, name, detected.formatId, '', detected.detection);
    const result = await manager.runConversion(upload.id, target, options);
    const bytes = await fs.readFile(manager.outputs.get(result.jobId).outputPath);
    return { result, upload, bytes, text: bytes.toString('utf-8').replace(/^\uFEFF/, '') };
  }

  describe('tables', () => {
    const CSV = 'code,phone,id,price,qty,ok\n00123,013800138000,110101199003077758,19.90,3,true\n456,13800138000,2,5.00,12,false\n';

    it('keeps codes, phone numbers and long IDs intact in JSON and still types real numbers', async () => {
      const rows = JSON.parse((await convert('t.csv', CSV, 'json')).text);
      assert.deepEqual(rows[0], {
        code: '00123',
        phone: '013800138000',
        id: '110101199003077758',
        price: '19.90',
        qty: 3,
        ok: true,
      });
      assert.equal(rows[1].code, '456', 'a column never mixes text and numbers');
      assert.equal(rows[1].qty, 12);
    });

    it('round-trips CSV -> TSV -> CSV without touching a cell', async () => {
      const tsv = await convert('t.csv', CSV, 'tsv');
      const back = await convert('t.tsv', tsv.bytes, 'csv');
      assert.equal(back.text.replace(/\r\n/g, '\n').trim(), CSV.trim());
    });

    it('writes prices to Excel as numbers that still read 19.90, and codes as text', async () => {
      const { bytes } = await convert('t.csv', CSV, 'xlsx');
      const wb = XLSX.read(bytes, { type: 'buffer', cellNF: true });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      assert.deepEqual([sheet.A2.t, sheet.A2.v], ['s', '00123']);
      assert.deepEqual([sheet.C2.t, sheet.C2.v], ['s', '110101199003077758']);
      assert.deepEqual([sheet.D2.t, sheet.D2.v, sheet.D2.w], ['n', 19.9, '19.90']);
      assert.deepEqual([sheet.E3.t, sheet.E3.v], ['n', 12]);
    });

    it('names the sheet after the file, as far as Excel allows it', async () => {
      for (const [file, sheet] of [['history.csv', 'history_'], ["'a [b]'.csv", 'a _b_'], [`${'x'.repeat(30)}'s.csv`, 'x'.repeat(30)], ['价格.csv', '价格']]) {
        assert.deepEqual(XLSX.read((await convert(file, 'a,b\n1,2\n', 'xlsx')).bytes).SheetNames, [sheet]);
      }
    });

    it('does not strip leading zeros from XML', async () => {
      const { text } = await convert('t.xml', '<r><zip>02134</zip><n>7</n></r>', 'json');
      assert.deepEqual(JSON.parse(text), { r: { zip: '02134', n: 7 } });
    });
  });

  describe('text encodings', () => {
    it('reads GBK CSV and writes CSV that Excel opens correctly', async () => {
      const { bytes, text } = await convert('t.csv', gbk`${'姓名'},${'电话'}\n${'张三'},010\n`, 'csv');
      assert.equal(text.replace(/\r\n/g, '\n').trim(), '姓名,电话\n张三,010');
      assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    });

    it('reads UTF-16 and UTF-8 with a byte order mark', async () => {
      assert.deepEqual(JSON.parse((await convert('t.csv', utf16le('姓名,n\n张三,1\n'), 'json')).text), [{ 姓名: '张三', n: 1 }]);
      assert.deepEqual(JSON.parse((await convert('t.json', '\uFEFF{"a":"你好"}', 'json')).text), { a: '你好' });
    });

    it('decodes GBK in every text document type', async () => {
      const srt = gbk`1\n00:00:01,000 --> 00:00:02,000\n${'你好'}\n`;
      const html = gbk`<html><head><meta charset="gb2312"></head><body><p>${'你好'}</p></body></html>`;
      for (const [name, content, target] of [
        ['a.txt', gbk`${'你好'}, ${'世界'}`, 'html'],
        ['a.md', gbk`# ${'你好'}\n`, 'html'],
        ['a.srt', srt, 'vtt'],
        ['a.html', html, 'md'],
      ]) {
        const { text, upload } = await convert(name, content, target);
        assert.ok(text.includes('你好'), `${name} -> ${target}: ${text.slice(0, 200)}`);
        assert.ok(upload.textSnippet.includes('你好'), `${name} preview`);
      }
    });

    it('falls back sensibly for damaged and Western text', () => {
      const truncated = Buffer.from('中文内容'.repeat(30)).subarray(0, -1);
      assert.ok(decodeText(truncated).startsWith('中文内容中文内容'));
      assert.equal(decodeText(Buffer.from('Müller, café, naïve', 'latin1')), 'Müller, café, naïve');
      assert.equal(decodeText(Buffer.from('plain ascii')), 'plain ascii');
      assert.equal(decodeText(Buffer.alloc(0)), '');
    });

    it('keeps GBK file names inside ZIP archives', async () => {
      const zip = new JSZip();
      zip.file('placeholder', 'x');
      const plain = await zip.generateAsync({
        type: 'nodebuffer',
        encodeFileName: () => gbk`${'合同'}.txt`.toString('latin1'),
      });
      const listing = JSON.parse((await convert('a.zip', plain, 'json')).text);
      assert.deepEqual(listing.entries.map((e) => e.name), ['合同.txt']);
    });

    it('extracts Chinese, accents and structure from RTF', async () => {
      const rtf =
        '{\\rtf1\\ansi\\ansicpg936\\deff0{\\fonttbl{\\f0\\fnil\\fcharset134 \\\'cb\\\'ce\\\'cc\\\'e5;}{\\f1\\fnil\\fcharset0 Calibri;}}' +
        '{\\colortbl ;\\red255\\green0\\blue0;}{\\stylesheet{\\s0 Normal;}{\\s1 heading 1;}}{\\info{\\title Secret}}' +
        "{\\*\\generator Riched20;}\\uc1\\pard\\f0\\'c4\\'e3\\'ba\\'c3\\f1  caf\\'e9\\par\n" +
        "{\\uc2\\u20320\\'c4\\'e3}\\u22909? end\\{\\}\\par {\\field{\\*\\fldinst HYPERLINK x}{\\fldrslt link}}\\cell B\\cell\\row}";
      const { text } = await convert('a.rtf', rtf, 'txt');
      assert.equal(text, '你好 café\n你好 end{}\nlink\tB');
    });
  });

  describe('images', () => {
    async function gradient() {
      const raw = Buffer.alloc(256 * 64 * 3);
      for (let i = 0; i < 256 * 64; i++) raw.set([i % 256, (i >> 8) * 4, (i * 7) % 256], i * 3);
      return { raw, png: await sharp(raw, { raw: { width: 256, height: 64, channels: 3 } }).png().toBuffer() };
    }

    it('writes lossless PNG at any quality unless colour reduction is requested', async () => {
      const { raw, png } = await gradient();
      const tiff = await sharp(png).tiff({ compression: 'lzw' }).toBuffer();
      const { bytes } = await convert('a.tiff', tiff, 'png', { quality: 60 });
      assert.ok(raw.equals(await sharp(bytes).removeAlpha().raw().toBuffer()), 'pixels must be identical');
      const reduced = await convert('a.tiff', tiff, 'png', { quality: 60, pngPalette: true });
      assert.equal((await sharp(reduced.bytes).metadata()).isPalette, true);
    });

    it('keeps true colour when the target size is already met', async () => {
      const { raw, png } = await gradient();
      const { bytes } = await convert('a.png', png, 'png', { targetSizeKB: 2000 });
      assert.ok(raw.equals(await sharp(bytes).removeAlpha().raw().toBuffer()));
    });
  });

  describe('PDF', () => {
    async function numberedPdf(pages) {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (let i = 1; i <= pages; i++) doc.addPage([200, 120]).drawText(`P${i}`, { x: 20, y: 50, size: 20, font });
      return Buffer.from(await doc.save());
    }

    it('exports every page of a PDF as an image', async () => {
      const long = await convert('long.pdf', await numberedPdf(12), 'png');
      assert.equal(long.result.outputFormat, 'zip');
      assert.equal(Object.keys((await JSZip.loadAsync(long.bytes)).files).length, 12);

      const short = await convert('short.pdf', await numberedPdf(3), 'png');
      const { width, height } = await sharp(short.bytes).metadata();
      assert.ok(height > (width * 120 * 2.9) / 200, 'three pages are stitched into one tall image');
    });

    it('edits restricted PDFs without producing blank pages', async () => {
      const locked = await fs.readFile(path.join(FIXTURES, 'restricted.pdf'));
      for (const options of [
        { pdfOperation: 'split', pdfSplitMode: 'extract', pdfPageRange: '2-3' },
        { pdfOperation: 'compress', pdfCompressPreset: 'balanced' },
      ]) {
        const { bytes } = await convert('restricted.pdf', locked, 'pdf', options);
        const { png } = await withPdfDocument(bytes, (doc) => doc.renderPagePng(0, 1));
        const pixels = await sharp(png).greyscale().raw().toBuffer();
        assert.ok(pixels.filter((v) => v < 128).length > 50, `${options.pdfOperation}: page content must survive`);
      }
    });

    it('asks for the password instead of failing obscurely', async () => {
      await assert.rejects(convert('secret.pdf', await fs.readFile(path.join(FIXTURES, 'password.pdf')), 'txt'), /密码/);
    });
  });

  it('converts legacy Office files when LibreOffice is installed', async (t) => {
    if (!(await detectLibreOffice()).available) return t.skip('LibreOffice is not installed');
    const docx = await convert('a.rtf', '{\\rtf1\\ansi\\uc1 \\u20320?\\u22909? LibreOffice\\par}', 'docx');
    assert.match(docx.result.engineUsed, /LibreOffice/);
    assert.match((await convert('b.docx', docx.bytes, 'txt')).text, /你好 LibreOffice/);
    const pdf = await convert('b.docx', docx.bytes, 'pdf');
    assert.match(pdf.result.engineUsed, /LibreOffice/);
    assert.match(await withPdfDocument(pdf.bytes, (doc) => doc.getPageText(0)), /LibreOffice/);
  });

  describe('command line', () => {
    const cli = (args, cwd) => run(process.execPath, [path.join(ROOT, 'dist-server', 'cli', 'mutabo.js'), ...args], { cwd });

    it('never overwrites a file it was not told to', async () => {
      const dir = path.join(work, 'cli');
      await fs.mkdir(dir);
      const photo = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#c33' } }).jpeg().toBuffer();
      const pdf = await (async () => {
        const doc = await PDFDocument.create();
        doc.addPage([100, 100]);
        return Buffer.from(await doc.save());
      })();
      await fs.writeFile(path.join(dir, 'a.jpg'), photo);
      await fs.writeFile(path.join(dir, 'one.pdf'), pdf);
      await fs.writeFile(path.join(dir, 'two.pdf'), pdf);

      await cli(['convert', 'a.jpg', '-t', 'jpg', '-q', '10'], dir);
      assert.ok((await fs.readdir(dir)).includes('a (1).jpg'));
      await assert.rejects(cli(['convert', 'a.jpg', '-t', 'jpg', '-o', 'a.jpg', '--force'], dir), /overwrite the input/i);
      await assert.rejects(cli(['pdf', 'merge', 'one.pdf', 'two.pdf'], dir), /-o <out\.pdf>/);
      await assert.rejects(cli(['pdf', 'merge', 'one.pdf', 'two.pdf', '-o', 'two.pdf', '--force'], dir), /overwrite the input/i);
      await cli(['pdf', 'merge', 'one.pdf', 'two.pdf', '-o', 'all.pdf'], dir);
      await assert.rejects(cli(['pdf', 'merge', 'one.pdf', 'two.pdf', '-o', 'all.pdf'], dir), /already exists/i);
      await cli(['pdf', 'merge', 'one.pdf', 'two.pdf', '-o', 'all.pdf', '--force'], dir);

      // Whatever it does not understand is an error, never ignored
      const refused = [
        [['-t', 'webp', '-q', 'abc'], /--quality/],
        [['-t', 'webp', '-q', '0'], /--quality/],
        [['-t', 'webp', '--qualty', '50'], /--qualty/],
        [['-t', 'webp', '--crop', 'wide'], /--crop/],
        [['-t', 'webp', '--crop', '0:1'], /--crop/],
        [['-t', 'webp', '--crop', '1:0'], /--crop/],
        [['-t', 'webp', '--crop', '12:1'], /--crop/],
        [['-t', 'webp', '--crop', '1:12'], /--crop/],
        [['-t', 'webp', '-o', 'x.png'], /\.png.*WEBP/i],
        [['-t', 'nope'], /Unknown target format/],
        [['b.jpg', '-t', 'webp'], /one input file/i],
      ];
      await Promise.all(refused.map(([args, message]) => assert.rejects(cli(['convert', 'a.jpg', ...args], dir), message)));
      await cli(['convert', 'a.jpg', '-o', 'named.webp'], dir);
      assert.equal((await fs.readFile(path.join(dir, 'named.webp'))).subarray(8, 12).toString(), 'WEBP');
      assert.match((await cli(['--version'], dir)).stdout, /^\d+\.\d+\.\d+\n$/);

      assert.ok(photo.equals(await fs.readFile(path.join(dir, 'a.jpg'))));
      assert.ok(pdf.equals(await fs.readFile(path.join(dir, 'one.pdf'))));
      assert.ok(pdf.equals(await fs.readFile(path.join(dir, 'two.pdf'))));
    });
  });

  it('watch folder converts a slowly written file once, complete, and replaces its result when the source changes', async () => {
    const watched = path.join(work, 'watched');
    await fs.mkdir(watched);
    const watcher = new WatchFolderManager(path.join(work, 'watch-store'), manager, new PresetStore(path.join(work, 'watch-store')));
    await fs.mkdir(path.join(work, 'watch-store'), { recursive: true });
    await watcher.init();
    try {
      await watcher.create({ name: 'slow', watchDir: watched, targetFormat: 'json' });
      const outDir = path.join(watched, 'Mutabo Output');
      const source = path.join(watched, 'slow.csv');
      const results = async () => {
        const names = await fs.readdir(outDir).catch(() => []);
        return Promise.all(names.map(async (n) => [n, JSON.parse(await fs.readFile(path.join(outDir, n), 'utf-8')).length]));
      };
      const waitFor = async (expected) => {
        for (let i = 0; i < 60; i++) {
          await sleep(250);
          if (JSON.stringify(await results().catch(() => null)) === JSON.stringify(expected)) return;
        }
        assert.deepEqual(await results(), expected);
      };

      await fs.writeFile(path.join(watched, 'movie.csv.crdownload'), 'a\n1\n');
      await fs.writeFile(source, 'id,name\n');
      for (let i = 0; i < 6; i++) {
        await sleep(700);
        await fs.appendFile(source, `${i},row\n`);
        assert.deepEqual(await results(), [], 'nothing may appear while the file is still growing');
      }
      await waitFor([['slow.json', 6]]);

      await fs.appendFile(source, '6,row\n');
      await waitFor([['slow.json', 7]]);
    } finally {
      watcher.dispose();
    }
  });
});
