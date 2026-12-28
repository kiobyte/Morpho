// Every sheet, list entry and archive member has to arrive, and what cannot be done has to be said.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { XMLValidator } from 'fast-xml-parser';
import JSZip from 'jszip';
import sharp from 'sharp';
import * as tar from 'tar';
import * as XLSX from 'xlsx';

import { detectSevenZip } from '../dist-server/server/engines/sevenZipLocator.js';
import { listWithSevenZip } from '../dist-server/server/engines/archiveEngine.js';
import { detectOcrCapabilities } from '../dist-server/server/engines/ocrEngine.js';
import { chooseOcrLanguage, joinEastAsianText } from '../dist-server/server/engines/ocrLanguage.js';
import { prepareOcrTiles } from '../dist-server/server/engines/ocrTiles.js';
import { createConverter } from './helpers/convert.mjs';

describe('Tables and structured data', () => {
  let converter;
  let convert;
  let workbook;

  before(async () => {
    converter = await createConverter('tables');
    convert = converter.convert;
    const book = XLSX.utils.book_new();
    const orders = XLSX.utils.aoa_to_sheet([
      ['名称', '日期', '时刻', '价'],
      ['甲', 45292, 45292.354166667, 19.9],
    ]);
    orders.B2.z = 'yyyy-mm-dd';
    orders.C2.z = 'yyyy/m/d h:mm';
    orders.D2.z = '0.00';
    XLSX.utils.book_append_sheet(book, orders, '订单');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ id: 1 }, { id: 2 }]), '客户');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ x: 1 }]), '内部');
    book.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 0 }, { Hidden: 1 }] };
    workbook = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  });
  after(() => converter.dispose());

  it('exports every visible sheet, with readable dates, and names the hidden ones', async () => {
    const { text, warnings } = await convert('b.xlsx', workbook, 'json');
    const data = JSON.parse(text);
    assert.deepEqual(Object.keys(data), ['订单', '客户']);
    assert.deepEqual(data['订单'], [{ 名称: '甲', 日期: '2024-01-01', 时刻: '2024-01-01 08:30:00', 价: 19.9 }]);
    assert.match(warnings.join(), /内部/);

    const csv = await convert('b.xlsx', workbook, 'csv');
    assert.equal(csv.result.outputFormat, 'zip');
    assert.match(csv.result.outputName, /\.zip$/);
    const zip = await JSZip.loadAsync(csv.bytes);
    assert.deepEqual(Object.keys(zip.files), ['订单.csv', '客户.csv']);
    for (const target of ['md', 'html', 'sql', 'ndjson', 'yaml', 'toml', 'xml']) {
      assert.match((await convert('b.xlsx', workbook, target)).text, /客户/, target);
    }
  });

  it('keeps text, blanks and impossible dates in columns formatted as dates', async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['交期'], [45292], ['待定'], [true], [-5], [99999999]]);
    for (const row of [2, 3, 4, 5, 6]) sheet[`A${row}`].z = 'yyyy-mm-dd';
    XLSX.utils.book_append_sheet(book, sheet, '订单');
    const { text } = await convert('dates.xlsx', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), 'json');
    assert.deepEqual(JSON.parse(text).map((row) => row['交期']), ['2024-01-01', '待定', true, -5, 99999999]);
  });

  it('retains worksheets and numeric cell formats when upgrading legacy Excel files', async () => {
    const book = XLSX.read(workbook, { cellNF: true });
    const old = XLSX.write(book, { type: 'buffer', bookType: 'xls' });
    const { bytes } = await convert('legacy.xls', old, 'xlsx');
    const upgraded = XLSX.read(bytes, { cellNF: true });
    assert.deepEqual(upgraded.SheetNames, book.SheetNames);
    assert.equal(upgraded.Sheets['订单'].D2.w, '19.90');
    assert.equal(upgraded.Sheets['订单'].B2.w, '2024-01-01');
  });

  it('reads Chinese text in Excel 95 files', async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['AAAA'], ['BBBB']]), 'S');
    const file = XLSX.write(book, { type: 'buffer', bookType: 'biff5' });
    Buffer.from('d0d5c3fb', 'hex').copy(file, file.indexOf('AAAA')); // 姓名 and 张三 in GBK
    Buffer.from('d5c5c8fd', 'hex').copy(file, file.indexOf('BBBB'));
    file.writeUInt16LE(936, file.indexOf(Buffer.from([0x42, 0, 2, 0])) + 4); // the CODEPAGE record
    assert.deepEqual(JSON.parse((await convert('old.xls', file, 'json')).text), [{ 姓名: '张三' }]);
  });

  it('writes valid XML from XML and from any JSON keys', async () => {
    const xml = '<?xml version="1.0"?>\n<a x="1"><!-- c --><b>1.10</b><c/><b>x &lt; y</b><d><![CDATA[<z>]]></d></a>';
    const again = (await convert('x.xml', xml, 'xml')).text;
    assert.equal(XMLValidator.validate(again), true);
    assert.equal(again.match(/<\?xml/g).length, 1);
    for (const part of ['<!-- c -->', '<b>1.10</b>', 'x &lt; y', '<![CDATA[<z>]]>']) assert.ok(again.includes(part), part);

    const odd = JSON.stringify({ 'a b': 1, 'a&b': 2, '1x': 3, 'x:y': 4, list: [1, [2, 3]] });
    const fromJson = await convert('k.json', odd, 'xml');
    assert.equal(XMLValidator.validate(fromJson.text), true);
    assert.equal(fromJson.warnings.length, 1);
  });

  it('accepts lists that mix records with null and plain values', async () => {
    for (const target of ['json', 'yaml', 'toml', 'xml', 'csv', 'xlsx', 'ndjson', 'html', 'md', 'sql', 'env']) {
      assert.ok((await convert('n.json', '[{"a":1}, null, {"b":"x"}, 5]', target)).bytes.length > 0, target);
    }
  });

  it('writes CSV columns that first appear after the first row', async () => {
    const { text } = await convert('items.json', '[{"id":1},{"id":2,"extra":"later"}]', 'csv');
    const rows = XLSX.utils.sheet_to_json(XLSX.read(text, { type: 'string' }).Sheets.Sheet1);
    assert.deepEqual(rows, [{ id: 1 }, { id: 2, extra: 'later' }]);
  });

  it('keeps every variable in ENV files, whatever its script', async () => {
    const { text } = await convert('e.json', JSON.stringify({ 主机: 'h', 端口: 1, 'a-b': 1, a_b: 2 }), 'env');
    assert.deepEqual(text.trim().split('\n'), ['主机=h', '端口=1', 'A_B=1', 'A_B_2=2']);
  });

  it('keeps dates when keys are sorted', async () => {
    const yaml = 'z: 2024-01-01\na: 2024-01-01T10:20:30Z\n';
    assert.equal((await convert('d.yaml', yaml, 'json', { sortKeys: true, pretty: false })).text.trim(), '{"a":"2024-01-01T10:20:30Z","z":"2024-01-01"}');
    assert.match((await convert('d.yaml', yaml, 'yaml', { sortKeys: true })).text, /^a: 2024-01-01T10:20:30.*\nz: 2024-01-01\n$/);
    assert.match((await convert('d.toml', 'z = 2024-01-01\na = 1\n', 'toml', { sortKeys: true })).text, /a = 1\nz = 2024-01-01\n/);
  });

  it('writes SQL that a database accepts', async (t) => {
    const { DatabaseSync } = await import('node:sqlite').catch(() => ({}));
    if (!DatabaseSync) return t.skip('This Node.js has no SQLite');
    const rows = [{ 'a"b': 1, mix: 1, "o'k": "it's" }, { 'a"b': 2.5, mix: 'x' }];
    const db = new DatabaseSync(':memory:');
    db.exec((await convert('s.json', JSON.stringify(rows), 'sql', { sqlTableName: 't' })).text);
    const saved = db.prepare('SELECT * FROM t').all();
    assert.deepEqual(saved.map((r) => [r['a"b'], r.mix, r["o'k"]]), [[1, '1', "it's"], [2.5, 'x', null]]);
  });
});

describe('Archives', () => {
  let converter;
  let convert;
  let sevenZip;
  before(async () => {
    converter = await createConverter('archives');
    convert = converter.convert;
    sevenZip = (await detectSevenZip()).available;
  });
  after(() => converter.dispose());

  async function names(file, format) {
    if (format === '7z') return (await listWithSevenZip(file)).entries.filter((e) => !e.isDir).map((e) => e.name);
    if (format === 'zip') return Object.values((await JSZip.loadAsync(await fs.readFile(file))).files).filter((e) => !e.dir).map((e) => e.name);
    const found = [];
    await tar.list({ file, onEntry: (entry) => entry.type === 'File' && found.push(entry.path.replace(/^\.\//, '')) });
    return found;
  }

  it('packs every top-level name even when their list exceeds the Windows command line', async (t) => {
    if (!sevenZip) return t.skip('7-Zip is unavailable');
    const zip = new JSZip();
    const files = Array.from({ length: 420 }, (_, i) => `${i}-${'a'.repeat(80)}.txt`);
    assert.ok(files.join(' ').length > 32767);
    for (const file of files) zip.file(file, file);
    const { outputPath } = await convert('many.zip', await zip.generateAsync({ type: 'nodebuffer' }), '7z');
    assert.deepEqual((await names(outputPath, '7z')).sort(), files.sort());
  });

  it('reads long Chinese name lists with the real 7-Zip without corrupting split UTF-8 characters', async () => {
    assert.ok(sevenZip, '7-Zip is required for this integration test');
    const zip = new JSZip();
    const files = Array.from({ length: 1800 }, (_, i) => `第${i}份-中文文件名称-读取测试.txt`);
    for (const file of files) zip.file(file, file);
    const archive = path.join(converter.work, '中文.zip');
    await fs.writeFile(archive, await zip.generateAsync({ type: 'nodebuffer' }));
    assert.deepEqual((await names(archive, '7z')).sort(), files.sort());
  });

  it('packs folders named like @scope or -dash, and leaves links out with a notice', async (t) => {
    const dir = path.join(converter.work, 'tree');
    await fs.mkdir(path.join(dir, '@scope', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(dir, '-dash'));
    await fs.mkdir(path.join(dir, 'empty'));
    await fs.writeFile(path.join(dir, '@scope', 'pkg', 'i.js'), 'x');
    await fs.writeFile(path.join(dir, '-dash', 'a.txt'), '1');
    // Creating links needs special rights on Windows
    const linked = await fs.symlink('i.js', path.join(dir, '@scope', 'pkg', 'link.js')).then(() => true, () => false);
    const source = path.join(converter.work, 'tree.tar');
    await tar.create({ file: source, cwd: dir }, ['.']);
    for (const target of ['zip', 'targz', ...(sevenZip ? ['7z'] : [])]) {
      const { outputPath, warnings } = await convert('tree.tar', source, target);
      assert.deepEqual((await names(outputPath, target)).sort(), ['-dash/a.txt', '@scope/pkg/i.js'], target);
      if (target === '7z') {
        const { entries } = await listWithSevenZip(outputPath);
        assert.ok(entries.some((entry) => entry.isDir && entry.name.replace(/\/$/, '') === 'empty'));
      } else if (target === 'zip') {
        assert.equal((await JSZip.loadAsync(await fs.readFile(outputPath))).files['empty/']?.dir, true);
      }
      assert.equal(warnings.length, linked ? 1 : 0, target);
    }
    if (!sevenZip) t.diagnostic('7-Zip is not installed, 7Z was not checked');
  });

  /** One 512-byte header, and the content padded to full blocks. */
  function tarEntry({ name, type = '0', link = '', body = '' }) {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write('0000644\x000000000\x000000000\x00', 100);
    header.write(`${Buffer.byteLength(body).toString(8).padStart(11, '0')}\x00`, 124);
    header.write('00000000000\x00        ', 136);
    header.write(type, 156);
    header.write(link, 157);
    header.write('ustar\x0000', 257);
    header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\x00 `, 148);
    const content = Buffer.alloc(Math.ceil(Buffer.byteLength(body) / 512) * 512);
    content.write(body);
    return Buffer.concat([header, content]);
  }
  const tarFile = (...entries) => Buffer.concat([...entries.map(tarEntry), Buffer.alloc(1024)]);

  it('never writes or reads outside the folder a TAR is unpacked into', async () => {
    const secret = path.join(converter.work, 'secret.txt');
    await fs.writeFile(secret, 'SECRET');
    const hostile = tarFile(
      { name: 'ok.txt', body: 'fine' },
      { name: '../../escaped.txt', body: 'x' },
      { name: 'out', type: '2', link: '../../..' },
      { name: 'out/through-link.txt', body: 'x' },
      { name: 'peek.txt', type: '2', link: secret },
      { name: 'hard.txt', type: '1', link: secret },
      { name: 'hard2.txt', type: '1', link: '../../secret.txt' }
    );
    const { outputPath, warnings } = await convert('hostile.tar', hostile, 'zip');
    const zip = await JSZip.loadAsync(await fs.readFile(outputPath));
    assert.deepEqual(Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort(), ['ok.txt', 'out/through-link.txt']);
    for (const file of Object.values(zip.files)) assert.doesNotMatch(await file.async('string'), /SECRET/);
    assert.match(warnings.join(), /2 个符号链接.*3 个条目的路径不安全/);
    const written = await fs.readdir(converter.work, { recursive: true });
    assert.ok(!written.some((name) => path.basename(name) === 'escaped.txt'));
  });

  it('keeps files that a TAR stores as hard links, and counts their size', async () => {
    const twice = tarFile({ name: 'a.txt', body: 'same' }, { name: 'b.txt', type: '1', link: 'a.txt' });
    const { outputPath } = await convert('twice.tar', twice, 'zip');
    const zip = await JSZip.loadAsync(await fs.readFile(outputPath));
    assert.equal(await zip.file('b.txt').async('string'), 'same');

    const big = 'a'.repeat(1024 * 1024);
    const links = Array.from({ length: 5000 }, (_, i) => ({ name: `l${i}`, type: '1', link: 'big' }));
    await assert.rejects(convert('links.tar', tarFile({ name: 'big', body: big }, ...links), 'zip'), /超过|压缩炸弹/);
  });

  it('accepts an empty TAR and refuses a damaged one', async () => {
    const { outputPath } = await convert('empty.tar', Buffer.alloc(10240), 'zip');
    assert.equal(Object.keys((await JSZip.loadAsync(await fs.readFile(outputPath))).files).length, 0);
    const whole = tarFile({ name: 'a.txt', body: 'a'.repeat(5000) });
    await assert.rejects(convert('cut.tar', whole.subarray(0, 3000), 'zip'), /已损坏或不完整/);
  });

  it('stops unpacking decompression bombs', async () => {
    const zeros = async function* () {
      for (let i = 0; i < 300; i++) yield Buffer.alloc(1024 * 1024);
    };
    const gz = path.join(converter.work, 'bomb.gz');
    await pipeline(zeros, zlib.createGzip(), createWriteStream(gz));
    await assert.rejects(convert('bomb.gz', gz, 'zip'), /压缩炸弹/);

    const zip = new JSZip();
    zip.file('zeros', createReadStream(gz).pipe(zlib.createGunzip()), { compression: 'DEFLATE' });
    const zipPath = path.join(converter.work, 'bomb.zip');
    await pipeline(zip.generateNodeStream({ type: 'nodebuffer' }), createWriteStream(zipPath));
    await assert.rejects(convert('bomb.zip', zipPath, 'tar'), /压缩炸弹/);
  });
});

describe('Text recognition', () => {
  const windows = (languages, defaultLanguage) => ({ engine: 'windows-ocr', languages, defaultLanguage });
  let converter;
  let card;
  before(async () => {
    converter = await createConverter('ocr');
    card = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="200"><rect width="900" height="200" fill="#fff"/><text x="30" y="120" font-size="60" font-family="Arial, Helvetica, DejaVu Sans, sans-serif" font-weight="bold">MUTABO OFFLINE 2026</text></svg>'
      )
    )
      .flatten({ background: '#fff' })
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
  });
  after(() => converter.dispose());

  it('never swaps a missing language silently', () => {
    assert.throws(() => chooseOcrLanguage('zh-Hans', windows(['en-US'], 'en-US')), /没有安装简体中文.*Language\.OCR~~~zh-CN/);
    assert.throws(() => chooseOcrLanguage('ja', { engine: 'tesseract', languages: ['eng', 'chi_sim'] }), /日文/);
    assert.match(chooseOcrLanguage('auto', windows(['en-US'], 'en-US')).warning, /中文/);
    assert.deepEqual(chooseOcrLanguage('auto', windows(['en-US', 'zh-Hans-CN'], 'en-US')), { code: 'zh-Hans-CN' });
    assert.deepEqual(chooseOcrLanguage('zh-Hant', windows(['zh-Hans-CN', 'zh-Hant-TW'])), { code: 'zh-Hant-TW' });
    assert.deepEqual(chooseOcrLanguage('zh+en', { engine: 'tesseract', languages: ['chi_sim', 'eng'] }), { code: 'chi_sim+eng' });
    assert.equal(chooseOcrLanguage('en', windows(['zh-Hans-CN'])).code, 'zh-Hans-CN');
    assert.equal(joinEastAsianText('你 好 ， 世 界 hello world'), '你好，世界 hello world');
  });

  it('cuts oversized pictures between lines of text', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `<rect x="30" y="${i * 60 + 10}" width="${300 + ((i * 37) % 400)}" height="34"/>`);
    const file = path.join(converter.work, 'long.png');
    await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="6000">${lines.join('')}</svg>`)).png().toFile(file);
    const { whole, tiles } = await prepareOcrTiles(file, 0, 2600, converter.work, []);
    assert.equal((await sharp(whole).metadata()).height, 6000);
    let total = 0;
    for (const tile of tiles) {
      const { data, info } = await sharp(tile).greyscale().raw().toBuffer({ resolveWithObject: true });
      total += info.height;
      assert.ok(info.height <= 2600);
      const edges = [...data.subarray(0, info.width), ...data.subarray(-info.width)];
      assert.ok(edges.every((v) => v > 250), 'a line was cut in two');
    }
    assert.equal(total, 6000);
  });

  it('reads formats the picture library does not know, and points out pictures without text', async (t) => {
    const caps = await detectOcrCapabilities();
    if (!caps.available) return t.skip('No OCR engine is installed');
    const { data, info } = card;
    const bgr = Buffer.from(data);
    for (let i = 0; i < bgr.length; i += 3) bgr.writeUIntBE((data[i + 2] << 16) | (data[i + 1] << 8) | data[i], i, 3);
    const tga = Buffer.alloc(18);
    tga[2] = 2;
    tga.writeUInt16LE(info.width, 12);
    tga.writeUInt16LE(info.height, 14);
    tga[16] = 24;
    tga[17] = 0x20;
    const files = { 'c.ppm': Buffer.concat([Buffer.from(`P6\n${info.width} ${info.height}\n255\n`), data]), 'c.tga': Buffer.concat([tga, bgr]) };
    for (const [name, bytes] of Object.entries(files)) {
      assert.match((await converter.convert(name, bytes, 'txt', { ocrLanguage: 'en' })).text, /MUTABO/, name);
    }
    const blank = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#fff' } }).png().toBuffer();
    assert.match((await converter.convert('blank.png', blank, 'txt', { ocrLanguage: 'en' })).warnings.join(), /没有识别到任何文字/);
    const page = await sharp(data, { raw: info }).png().toBuffer();
    const empty = await sharp(blank).resize(info.width, info.height).png().toBuffer();
    const tiff = await sharp([empty, page], { join: { animated: true } }).tiff().toBuffer();
    const { text } = await converter.convert('second-page.tiff', tiff, 'txt', { ocrLanguage: 'en' });
    assert.match(text, /Page 1[^\w]*Page 2[\s\S]*MUTABO/);
  });
});
