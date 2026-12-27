// Text files from before Unicode, or from programs that still do not write it, have to be read as what they say.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { decodeText } from '../dist-server/server/engines/textDecoding.js';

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
];

describe('Text in old encodings', () => {
  it('is told apart by its characters, on a computer of any language', () => {
    for (const [encoding, text, bytes] of FILES) {
      for (const home of ['windows-1252', 'gb18030', 'shift_jis', 'euc-kr', 'big5']) {
        assert.equal(decodeText(Buffer.from(bytes, 'base64'), home), text, `${encoding} on a computer with ${home}`);
      }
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
  });
});
