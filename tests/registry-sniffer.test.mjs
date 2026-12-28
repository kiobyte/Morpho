import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import JSZip from 'jszip';
import * as tar from 'tar';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { Document, Packer, Paragraph } from 'docx';
import * as XLSX from 'xlsx';

import {
  FORMAT_REGISTRY,
  FORMAT_BY_ID,
  CONVERSION_MAP,
  SAMPLE_PRESETS,
  detectFormatFromFilename,
  findFormatByFilename,
  detectFormatFromTextContent,
  getDefaultTargetForSource,
  validatePreferredTargets,
  getCommonTargetsForSources,
} from '../dist-server/server/registry/formats.js';
import { requiredTools } from '../dist-server/shared/conversionTools.js';
import { sniffFileFormat } from '../dist-server/server/registry/fileSniffer.js';

const require = createRequire(import.meta.url);
const { acceleratorToVKeys } = require('../dist-electron/explorerBridge.js');

describe('Registry, Conversion Matrix & File Sniffer', () => {
  let workDir = '';

  before(async () => {
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-sniffer-'));
  });

  after(async () => {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  });

  it('lists just the mandatory programs for each default route, including utilities and combinations', () => {
    for (const [source, target, tools] of [
      ['bmp', 'docx', ['ffmpeg', 'ocr']], ['bmp', 'hash', []], ['heif', 'base64', []], ['gif', 'apng', ['ffmpeg']],
      ['png', 'svg', []], ['svg', 'svg', []], ['pdf', 'docx', []], ['pdf', 'bmp', ['ffmpeg']], ['pdf', 'png', []],
      ['doc', 'docx', ['libreoffice']], ['pptx', 'txt', ['libreoffice']], ['docx', 'txt', []],
      ['rar', 'json', ['7zip']], ['zip', '7z', ['7zip']], ['xz', 'hash', []], ['zip', 'json', []],
      ['wav', 'mp3', ['ffmpeg']], ['mp4', 'jpg', ['ffmpeg']],
    ]) {
      assert.ok(CONVERSION_MAP[source].includes(target), `${source} to ${target}`);
      assert.deepEqual(requiredTools(FORMAT_BY_ID[source], target), tools, `${source} to ${target}`);
    }
  });

  it('FORMAT_REGISTRY IDs are unique and every canOutput format is reachable', () => {
    const ids = new Set();
    for (const f of FORMAT_REGISTRY) {
      assert.ok(!ids.has(f.id), `Duplicate format id: ${f.id}`);
      ids.add(f.id);
      assert.ok(f.label && f.ext && f.category && f.mimeTypes.length > 0 && f.engine);
    }

    const reachable = new Set();
    for (const [src, targets] of Object.entries(CONVERSION_MAP)) {
      assert.ok(FORMAT_BY_ID[src]?.canInput, `Invalid source ${src} in CONVERSION_MAP`);
      for (const tgt of targets) {
        assert.ok(FORMAT_BY_ID[tgt]?.canOutput, `Invalid target ${tgt} for source ${src}`);
        reachable.add(tgt);
      }
    }

    for (const f of FORMAT_REGISTRY) {
      if (f.canInput) {
        assert.ok(CONVERSION_MAP[f.id]?.length > 0, `Input format ${f.id} missing from CONVERSION_MAP`);
        const def = getDefaultTargetForSource(f.id);
        assert.ok(CONVERSION_MAP[f.id].includes(def), `Default target ${def} invalid for ${f.id}`);
      }
      if (f.canOutput) {
        assert.ok(reachable.has(f.id), `Orphan canOutput format not reachable in CONVERSION_MAP: ${f.id}`);
      }
    }

    for (const s of SAMPLE_PRESETS) {
      assert.ok(CONVERSION_MAP[s.format]?.includes(s.suggestedTarget), `Invalid sample preset ${s.id}`);
    }
  });

  it('rejects an unsupported preference before it can silently fall back', () => {
    assert.throws(() => validatePreferredTargets({ png: 'mp3' }), /png -> mp3/);
    validatePreferredTargets({ png: 'webp' });
  });

  it('getCommonTargetsForSources computes strict intersection', () => {
    const imgCommon = getCommonTargetsForSources(['png', 'jpg', 'webp'], 8);
    assert.ok(imgCommon.targets.length > 0);
    assert.equal(getCommonTargetsForSources(['mp3', 'pdf'], 8).targets.length, 0);
    assert.equal(getCommonTargetsForSources(['unknown'], 8).targets.length, 0);
  });

  it('resolves every input extension and alias, even when outputs have the same extension', () => {
    for (const format of FORMAT_REGISTRY.filter((f) => f.canInput)) {
      for (const extension of [format.ext, ...(format.aliases ?? [])]) {
        const name = `report.v2.${extension.toUpperCase()}`;
        assert.equal(findFormatByFilename(name), format.id, name);
      }
    }
  });

  it('identifies 22 binary & container signatures without loading whole archives', async (t) => {
    const pngBuf = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    }).png().toBuffer();
    const jpgBuf = await sharp(pngBuf).jpeg().toBuffer();
    const webpBuf = await sharp(pngBuf).webp().toBuffer();
    const gifBuf = await sharp(pngBuf).gif().toBuffer();
    const tiffBuf = await sharp(pngBuf).tiff().toBuffer();

    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([200, 200]);
    const pdfBuf = Buffer.from(await pdfDoc.save());

    const docxBuf = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('hello')] }] }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ a: 1 }]), 'S1');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const z = new JSZip();
    z.file('hello.txt', 'hello zip');
    const zipBuf = await z.generateAsync({ type: 'nodebuffer' });

    const plainFile = path.join(workDir, 'plain.txt');
    await fs.writeFile(plainFile, 'hello tar', 'utf-8');
    const tarPath = path.join(workDir, 'test.tar');
    const targzPath = path.join(workDir, 'test.tar.gz');
    await tar.create({ file: tarPath, cwd: workDir }, ['plain.txt']);
    await tar.create({ file: targzPath, cwd: workDir, gzip: true }, ['plain.txt']);
    const gzBuf = zlib.gzipSync(Buffer.from('hello gzip'));

    const bmpBuf = Buffer.concat([Buffer.from('BM'), Buffer.alloc(64, 0)]);
    const icoBuf = Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
    const wavBuf = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(32)]);
    const flacBuf = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(16)]);
    const mp3Buf = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(16)]);
    const opusBuf = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(16)]);
    const oggBuf = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('vorbis'), Buffer.alloc(16)]);
    const qoiBuf = Buffer.concat([Buffer.from('qoif'), Buffer.alloc(16)]);
    const jp2Buf = Buffer.from([0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a]);
    const ppmBuf = Buffer.from('P6\n2 2\n255\n\x00\x00\x00\xff\xff\xff\x00\x00\x00\xff\xff\xff', 'binary');

    const cases = [
      ['a.png', pngBuf, 'png'],
      ['a.jpg', jpgBuf, 'jpg'],
      ['a.webp', webpBuf, 'webp'],
      ['a.gif', gifBuf, 'gif'],
      ['a.tiff', tiffBuf, 'tiff'],
      ['a.pdf', pdfBuf, 'pdf'],
      ['a.docx', docxBuf, 'docx'],
      ['a.xlsx', xlsxBuf, 'xlsx'],
      ['a.zip', zipBuf, 'zip'],
      ['a.gz', gzBuf, 'gz'],
      ['a.bmp', bmpBuf, 'bmp'],
      ['a.ico', icoBuf, 'ico'],
      ['a.wav', wavBuf, 'wav'],
      ['a.flac', flacBuf, 'flac'],
      ['a.mp3', mp3Buf, 'mp3'],
      ['a.opus', opusBuf, 'opus'],
      ['a.ogg', oggBuf, 'ogg'],
      ['a.qoi', qoiBuf, 'qoi'],
      ['a.jp2', jp2Buf, 'jp2'],
      ['a.ppm', ppmBuf, 'ppm'],
    ];

    const read = t.mock.method(fs, 'readFile');
    for (const [fname, buf, expected] of cases) {
      const p = path.join(workDir, fname);
      await fs.writeFile(p, buf);
      assert.equal((await sniffFileFormat(p, fname)).formatId, expected, `Mismatch for ${fname}`);
    }
    assert.equal((await sniffFileFormat(tarPath, 'test.tar')).formatId, 'tar');
    assert.equal((await sniffFileFormat(targzPath, 'test.tar.gz')).formatId, 'targz');
    const loaded = read.mock.calls.map((call) => call.arguments[0]).filter((file) => path.dirname(String(file)) === workDir);
    assert.deepEqual(loaded, [], 'sniffing must use bounded reads, even for ZIP and GZIP');
  });

  it('limits actual reads to the header, ZIP trailer and directory on large inputs', async t => {
    const open = fs.open;
    const reads = [];
    t.mock.method(fs, 'open', async (...args) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle);
      handle.read = (...params) => {
        reads.push(params[2] ?? params[0].length);
        return read(...params);
      };
      return handle;
    });
    const data = Buffer.alloc(4 * 1024 * 1024, 65);
    const zip = await new JSZip().file('large.txt', data).generateAsync({ type: 'nodebuffer', compression: 'STORE' });
    for (const [type, input] of [['zip', zip], ['gz', zlib.gzipSync(data, { level: 0 })]]) {
      const name = `large.${type}`;
      const file = path.join(workDir, name);
      await fs.writeFile(file, input);
      reads.length = 0;
      assert.equal((await sniffFileFormat(file, name)).formatId, type);
      const total = reads.reduce((a, b) => a + b, 0);
      assert.ok(total > 0 && total <= 96 * 1024, `${name} requested ${total} bytes`);
    }
  });

  it('detects disguised extensions and prevents .txt/P1-text misclassifications', async () => {
    const pngBuf = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 128, b: 255, alpha: 1 } },
    }).png().toBuffer();
    const fakeJpg = path.join(workDir, 'fake.jpg');
    await fs.writeFile(fakeJpg, pngBuf);
    const rFake = await sniffFileFormat(fakeJpg, 'fake.jpg');
    assert.equal(rFake.formatId, 'png');
    assert.equal(rFake.detection.extensionMismatch, true);

    // .txt files must map to txt, never ascii!
    assert.equal(detectFormatFromFilename('notes.txt'), 'txt');
    const txtPath = path.join(workDir, 'notes.txt');
    await fs.writeFile(txtPath, '普通会议纪要文本。\n第二行内容。', 'utf-8');
    assert.equal((await sniffFileFormat(txtPath, 'notes.txt')).formatId, 'txt');

    const aboutTags = path.join(workDir, 'tags.txt');
    await fs.writeFile(aboutTags, 'ID3 tags are what music players show.');
    assert.equal((await sniffFileFormat(aboutTags, 'tags.txt')).formatId, 'txt');

    const emptyTxt = path.join(workDir, 'empty.txt');
    await fs.writeFile(emptyTxt, '', 'utf-8');
    assert.equal((await sniffFileFormat(emptyTxt, 'empty.txt')).formatId, 'txt');

    // text starting with "P1 " or "BM" must NOT become ppm/bmp!
    const p1Md = path.join(workDir, 'p1-tasks.md');
    await fs.writeFile(p1Md, 'P1 优先级任务列表\n- 修复缺陷\n- 回归测试\n', 'utf-8');
    assert.equal((await sniffFileFormat(p1Md, 'p1-tasks.md')).formatId, 'md');

    const p1Txt = path.join(workDir, 'p1-notes.txt');
    await fs.writeFile(p1Txt, 'P1 Priority List\n1. Ship release\n', 'utf-8');
    assert.equal((await sniffFileFormat(p1Txt, 'p1-notes.txt')).formatId, 'txt');

    const bmTxt = path.join(workDir, 'bm25.txt');
    await fs.writeFile(bmTxt, 'BM25 ranking algorithm overview\n', 'utf-8');
    assert.equal((await sniffFileFormat(bmTxt, 'bm25.txt')).formatId, 'txt');
  });

  it('detects UTF-8 text AST formats and maps Electron accelerators to Win32 VKeys', async () => {
    const textCases = [
      ['noext_json', '\uFEFF{"a": 1, "b": [2, 3]}', 'json'],
      ['noext_ndjson', '{"id":1}\n{"id":2}\n', 'ndjson'],
      ['noext_svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', 'svg'],
      ['noext_html', '<!DOCTYPE html><html><body><h1>Hi</h1></body></html>', 'html'],
      ['noext_xml', '<?xml version="1.0"?><root><item>1</item></root>', 'xml'],
      ['noext_srt', '1\n00:00:01,000 --> 00:00:02,000\nHello\n', 'srt'],
      ['noext_vtt', 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n', 'vtt'],
      ['noext_ass', '[Script Info]\nTitle: T\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hi\n', 'ass'],
      ['noext_toml', '[server]\nhost = "127.0.0.1"\nport = 8080\n', 'toml'],
      ['noext_csv', 'name,age\nAlice,30\nBob,25\n', 'csv'],
      ['noext_tsv', 'name\tage\nAlice\t30\nBob\t25\n', 'tsv'],
      ['noext_yaml', 'app: mutabo\nmode: local\n', 'yaml'],
      ['noext_env', 'API_KEY=secret\nPORT=3847\n', 'env'],
      ['noext_md', '# Title\n\nHello **world**\n', 'md'],
      ['noext_css', '.btn { color: red; padding: 8px; }', 'css'],
      ['noext_b64', Buffer.from('Hello Mutabo Base64 Content Test!').toString('base64'), 'base64'],
    ];
    for (const [name, content, expected] of textCases) {
      const p = path.join(workDir, name);
      await fs.writeFile(p, content, 'utf-8');
      assert.equal((await sniffFileFormat(p, name)).formatId, expected, `AST sniff failed for ${name}`);
    }

    assert.equal(detectFormatFromTextContent('just plain text'), 'txt');
    assert.deepEqual(acceleratorToVKeys('Alt+Q'), [0x12, 0x51]);
    assert.deepEqual(acceleratorToVKeys('Ctrl+Shift+M'), [0x11, 0x10, 0x4d]);
    assert.deepEqual(acceleratorToVKeys('CommandOrControl+F12'), [0x11, 0x7b]);
  });
});
