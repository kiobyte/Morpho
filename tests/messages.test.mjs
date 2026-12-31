// Whatever the engine tells people has to exist in English as well.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { toEnglish } from '../dist-server/shared/messages.js';
import { shownMessages } from './helpers/messages.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const HAN = /[\u4e00-\u9fff]/;
/** Words that belong to a language of their own: names, descriptions, what is written into files and what encodings are known by. */
const ELSEWHERE = /formats\.ts|sample(Factory|Picture)\.ts|presets\.ts|namingTemplate\.ts|shared.pipeline\.ts|pdfiumFonts\.ts|frequentCharacters\.ts|shared.messages\.ts/;
const WRITTEN_INTO_FILES = [/^第 \{\} 页$/];
/** What gave a file away is described in both languages right there. */
const isDetection = (template, where) => /fileSniffer/.test(where) && !/不|密码|空的/.test(template);

describe('Messages in English', () => {
  it('covers every error, warning and notice in the sources', async () => {
    const messages = await shownMessages(root, ['server', 'shared']);
    assert.ok(messages.size > 250, `only ${messages.size} messages found`);
    const missing = [];
    for (const [template, where] of messages) {
      if (ELSEWHERE.test(where) || isDetection(template, where) || WRITTEN_INTO_FILES.some((r) => r.test(template))) continue;
      const english = toEnglish(template.replace(/\{\}/g, 'X'));
      if (HAN.test(english)) missing.push(`${where} ${template}`);
    }
    assert.deepEqual(missing, []);
  });

  it('translates the Office fallback reason and every omitted workbook feature', () => {
    const failure = toEnglish('LibreOffice 导出失败，已改用内置排版，请核对公式、图片和分页');
    assert.match(failure, /Export failed/);
    assert.match(toEnglish('按数据表导出，未保留图表、条件格式'), /charts, conditional formatting/);
  });

  it('translates what is filled in, lists, and messages put together from several', () => {
    assert.equal(toEnglish('无法保存到 D:\\图（磁盘空间不足）'), 'Could not save to D:\\图 (the disk is full)');
    assert.equal(toEnglish('报告.xyz：暂不支持 .xyz 文件（另有 2 个文件也无法使用）'), '报告.xyz: .xyz files are not supported yet (2 more files cannot be used either)');
    assert.equal(toEnglish('「图片、视频」类的文件不能转换成 MP3，这条规则不会有任何结果。请换一个目标格式或筛选条件'), 'Files of the kind images, video cannot be converted to MP3, so this would never do anything. Choose another format or other files');
    assert.equal(
      toEnglish('没有安装简体中文 OCR 识别包，无法识别。请安装语言包 tesseract-ocr-chi-sim（Ubuntu / Debian：sudo apt install tesseract-ocr-chi-sim）'),
      'The language pack for Simplified Chinese is missing. Install tesseract-ocr-chi-sim (Ubuntu and Debian: sudo apt install tesseract-ocr-chi-sim)'
    );
    // The name of a file stays as it is, whatever is in it
    assert.equal(toEnglish('“图片、视频.mp4”不是视频，不能和视频合并'), '“图片、视频.mp4” is not a video and cannot be merged with them');
    assert.equal(toEnglish('Already English'), 'Already English');
  });
});
