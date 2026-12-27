// Text files from before Unicode, or from programs that still do not write it, have to be read as what they say.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';

import { decodeNames, decodeText } from '../dist-server/server/engines/textDecoding.js';
import { readZipDirectory } from '../dist-server/server/registry/containerDirectory.js';
import { createConverter } from './helpers/convert.mjs';

// The bytes are written out, because Node can decode these encodings but not write them
const FILES = [
  ['gb18030', '姓名,城市\n张三,北京\n', '0NXD+yyzx8rQCtXFyP0ssbG+qQo='],
  ['gb18030', '今天天气很好，我们一起去公园散步吧。', 'vfHM7Mzsxvi63LrDo6zO0sPH0rvG8MiluavUsMmisr2wyaGj'],
  ['gb18030', '1年2月', 'McTqMtTC'],
  ['gb18030', '第一章 总则', 'tdrSu9XCINfc1PI='],
  ['gb18030', '鼙鼓动地来，惊破霓裳羽衣曲', '3LG5xLavtdjAtKOsvqrGxsTeydHT8NLCx/o='],
  ['big5', '姓名,城市\n王小明,台北\n', 'qW2mVyyrsKWrCqT9pHCp+iyleKVfCg=='],
  ['big5', '產品名稱,價格\n蘋果,3', 'sqOrfqZXutksu/mu5grEq6pHLDM='],
  ['shift_jis', '名前,都市\n田中,東京\n', 'lryRTyyTc45zCpNjkoYsk4yLngo='],
  ['shift_jis', '今日は天気がいいので、公園へ散歩に行きましょう。', 'jaGT+oLNk1aLQ4KqgqKCooLMgsWBQYz2iYCC1o5VleCCyY1zgquC3IK1guWCpIFC'],
  ['euc-jp', '今日は天気がいいので、公園へ散歩に行きましょう。', 'uqPG/KTPxbe1pKSspKSkpKTOpMehorj4seCk2Lu2yuKky7nUpK2k3qS3pOekpqGj'],
  ['euc-kr', '이름,도시\n김철수,서울\n', 'wMy4pyy1tb3DCrHow7a89iy8rb/vCg=='],
  ['euc-kr', '오늘은 날씨가 좋아서 공원에 산책하러 갑니다.', 'v8C0w8C6ILOvvr6woSDBwb7GvK0gsPi/+L+hILvqw6XHz7evILCptM+02S4='],
  ['windows-1251', 'Имя,Город\nИван,Москва\n', 'yOz/LMPu8O7kCsji4O0szO7x6uLgCg=='],
  ['windows-1251', 'ООО «Ромашка», г. Москва, ул. Ленина, д. 5', 'zs7OIKvQ7uzg+Orguywg4y4gzO7x6uLgLCDz6y4gy+Xt6O3gLCDkLiA1'],
  ['windows-1252', 'Müller,Köln\nJosé,São Paulo', 'TfxsbGVyLEv2bG4KSm9z6SxT428gUGF1bG8='],
  ['windows-1252', 'Größe: 5 °C', 'R3L232U6IDUgsEM='],
  ['windows-1252', 'L’été “chaud”', 'TJLpdOkgk2NoYXVklA=='],
  ['windows-1252', 'Ärger', 'xHJnZXI='],
  ['windows-1251', 'Договор', 'xO7j7uLu8A=='],
];

// Too short to be sure of, unless the computer is taken into account
const CHINESE_AT_HOME = [
  ['《合同》', 'oba6z82sobc='],
  ['最后.txt', '1+668y50eHQ='],
  ['武汉', 'zuS6ug=='],
  ['个', 'uPY='],
  ['①', 'otk='],
  ['优の良品', '08WkzsG8xrc='],
  ['篮球比赛', 'wLrH8rHIyPw='], // could be Korean
  ['目前', 'xL/HsA=='], // is sound UTF-8 as well
  ['模式,平台,学习', 'xKPKvSzGvcyoLNGnz7A='],
];
const WESTERN = [
  ['Temperature (°C)', 'VGVtcGVyYXR1cmUgKLBDKQ=='],
  ['20 µm ±3', 'MjAgtW0gsTM='],
  ['Café', 'Q2Fm6Q=='],
  ['it’s “quoted” – here', 'aXSScyCTcXVvdGVklCCWIGhlcmU='],
];

describe('Text in old encodings', () => {
  it('is told apart by its characters, on a computer of any language', () => {
    for (const [encoding, text, bytes] of FILES) {
      for (const home of ['windows-1252', 'gb18030', 'shift_jis', 'euc-kr', 'big5']) {
        assert.equal(decodeText(Buffer.from(bytes, 'base64'), home), text, `${encoding} on a computer with ${home}`);
      }
    }
  });

  it('is read the usual way of the computer when there is little of it', () => {
    for (const home of ['gb18030', 'windows-1252']) {
      for (const [text, bytes] of [...CHINESE_AT_HOME, ...WESTERN]) assert.equal(decodeText(Buffer.from(bytes, 'base64'), home), text, `${text} on a computer with ${home}`);
    }
  });

  it('does not depend on a word that fills a column', () => {
    // "平台" could be two letters in UTF-8, unlike the words above it
    const column = Buffer.concat([Buffer.from('w/uzxizGvcyoCg==', 'base64'), ...Array.from({ length: 200 }, (_, i) => Buffer.concat([Buffer.from(`A${i},`), Buffer.from('xr3MqAo=', 'base64')]))]);
    assert.match(decodeText(column, 'gb18030'), /^名称,平台\nA0,平台\n/);

    // With many headings on top, parts of which could be letters as well
    const headings = '18qy+rHgusUs18qy+sP7s8YsxrfFxtDNusUstaXOuyzK/cG/LNSt1rUsubrWw8jVxtosyrnTw7K/w8UstOa3xbXYteMs1PDIzsjLLNe0zKwK';
    const rows = Array.from({ length: 1500 }, (_, i) => Buffer.concat([Buffer.from(`ZC-${i},Laptop,X${i % 9},`), Buffer.from('zKgK', 'base64')]));
    const assets = decodeText(Buffer.concat([Buffer.from(headings, 'base64'), ...rows]), 'gb18030');
    assert.match(assets, /^资产编号,资产名称,品牌型号,单位,数量,原值,购置日期,使用部门,存放地点,责任人,状态\nZC-0,Laptop,X0,台\n/);
    const heading = Buffer.from('seC6xSzD+7PGLMr9wb8staXOuwo=', 'base64');
    for (const [unit, bytes] of [['个', 'uPY='], ['学校', '0afQow=='], ['水平', 'y67GvQ==']]) {
      const rows = Array.from({ length: 200 }, (_, i) => Buffer.concat([Buffer.from(`A${i},M${i}x0 screw,0,`), Buffer.from(bytes, 'base64'), Buffer.from('\n')]));
      const expected = `编号,名称,数量,单位\n${rows.map((_, i) => `A${i},M${i}x0 screw,0,${unit}\n`).join('')}`;
      for (const home of ['gb18030', 'windows-1252']) assert.equal(decodeText(Buffer.concat([heading, ...rows]), home), expected, `${unit}, ${home}`);
    }
  });

  it('goes by the language of the computer where the characters do not tell', () => {
    const cases = [
      ['windows-1250', 'Příliš žluťoučký kůň', 'UPjtbGmaIJ5sdZ1vdehr/SBr+fI='],
      ['windows-1253', 'Καλημέρα κόσμε', 'yuHr5+zd8eEg6vzz7OU='],
      ['windows-1255', 'שלום עולם', '+ezl7SDy5ezt'],
      ['windows-1256', 'مرحبا بالعالم', '49HNyMcgyMfh2sfh4w=='],
    ];
    for (const [home, text, bytes] of cases) assert.equal(decodeText(Buffer.from(bytes, 'base64'), home), text, home);
  });

  it('is only guessed when the file is no Unicode', () => {
    assert.equal(decodeText(Buffer.from('目录 é ü 日本語')), '目录 é ü 日本語');
    assert.equal(decodeText(Buffer.from('\ufeff你好', 'utf16le')), '你好');
    for (const text of ['ə', 'nǐ hǎo', 'Oʻzbekiston', 'Əli', 'Қазақстан', '·', '°C', 'é']) assert.equal(decodeText(Buffer.from(text), 'gb18030'), text);
    for (const text of ['zhí bǎn', '拼音: shí jǐ yè', 'Phương Vũ', 'Əliyev Rəşad\n'.repeat(100)]) assert.equal(decodeText(Buffer.from(text), 'gb18030'), text);
    const declared = '<meta charset="utf-8"><p>ǎ</p>';
    assert.equal(decodeText(Buffer.from(declared), 'gb18030'), declared);
    const cut = Buffer.from('这一段文字在下载的时候断开了，最后一个字不完整').subarray(0, -1);
    assert.match(decodeText(cut, 'gb18030'), /^这一段文字.*不完\ufffd$/);
  });
});

describe('File names in archives of old programs', () => {
  let converter;
  before(async () => (converter = await createConverter('old-names')));
  after(() => converter.dispose());

  const bytes = (list) => list.map((name) => Buffer.from(name, 'base64'));
  const CHINESE = ['xL/CvC8=', 'xL/CvC+12tK71cIudHh0', 'xL/CvC/LtcP3LnR4dA==']; // the first alone would also be "Ŀ¼/" in UTF-8
  const JAPANESE = ['jpGXvy8=', 'jpGXvy+MqZDPj5EudHh0'];

  it('are judged together, as one alone can be read in several ways', () => {
    for (const home of ['windows-1252', 'gb18030', 'shift_jis']) {
      assert.deepEqual(decodeNames(bytes(CHINESE), home), ['目录/', '目录/第一章.txt', '目录/说明.txt'], home);
      assert.deepEqual(decodeNames(bytes(JAPANESE), home), ['資料/', '資料/見積書.txt'], home);
    }
    assert.deepEqual(decodeNames([Buffer.from('说明.txt'), Buffer.from('plain.txt'), ...bytes(CHINESE.slice(0, 2))]), ['说明.txt', 'plain.txt', '目录/', '目录/第一章.txt']);
  });

  /** A ZIP without compression and without a word about its encoding, as Explorer on a Chinese computer writes it. */
  const oldZip = (names) => {
    const [files, directory] = [[], []];
    let offset = 0;
    for (const name of names) {
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(name.length, 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      files.push(local, name);
      directory.push(central, name);
      offset += local.length + name.length;
    }
    const list = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(names.length, 8);
    end.writeUInt16LE(names.length, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...files, list, end]);
  };

  it('stay readable in the list and in the converted archive', async () => {
    const zip = oldZip(bytes(CHINESE));
    const file = path.join(converter.work, 'old.zip');
    await fs.writeFile(file, zip);
    assert.deepEqual((await readZipDirectory(file)).map((entry) => entry.name), ['目录/', '目录/第一章.txt', '目录/说明.txt']);
    const packed = await converter.convert('old.zip', zip, 'targz');
    const again = await converter.convert('old.tar.gz', packed.bytes, 'zip');
    const names = Object.keys((await JSZip.loadAsync(again.bytes)).files).filter((name) => !name.endsWith('/'));
    assert.deepEqual(names.sort(), ['目录/第一章.txt', '目录/说明.txt'].sort());
  });
});
