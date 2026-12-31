import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const [releaseDir = 'release', outputPath = 'release/release-notes.md'] = process.argv.slice(2);

const resolvedReleaseDir = path.resolve(releaseDir);
const { version } = JSON.parse(await fs.readFile('package.json', 'utf8'));
const releaseFiles = [
  `Mutabo-Setup-${version}-win-x64.exe`,
  `Mutabo-Portable-${version}-win-x64.exe`,
  `Mutabo-Portable-${version}-win-x64.zip`,
];
const entries = (await fs.readdir(resolvedReleaseDir)).filter(name => /^Mutabo-.*\.(exe|zip)$/i.test(name));
assert.deepEqual(entries.sort(), [...releaseFiles].sort(), 'Expected exactly the Setup EXE, Portable EXE and Portable ZIP for ' + version);
const hashes = [];
const fileRows = [];
for (const name of releaseFiles) {
  const file = path.join(resolvedReleaseDir, name);
  const stat = await fs.lstat(file);
  assert.ok(stat.isFile() && stat.size > 0, 'Missing or empty release file: ' + name);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  hashes.push(`${hash.digest('hex')}  ${name}`);
  const sizeMB = (stat.size / (1024 * 1024)).toFixed(1);
  const label = /Setup.*\.exe$/i.test(name)
    ? '安装版（推荐），可以自选安装位置，带桌面和开始菜单快捷方式'
    : /Portable.*\.exe$/i.test(name)
      ? '单文件便携版，不用安装，双击就能用'
      : /\.zip$/i.test(name)
        ? '免安装压缩包，解压后双击 `Mutabo.exe`'
        : 'Windows x64 发布包';
  fileRows.push(`- **\`${name}\`**（${sizeMB} MB）：${label}`);
}

const checksums = hashes.join('\n');
await fs.writeFile(path.join(resolvedReleaseDir, 'SHA256SUMS.txt'), checksums + '\n', 'utf8');

const markdown = `在自己的电脑上转换文件：图片、视频、音频、文档、表格、压缩包，90 种格式。文件不上传，没有账号，没有广告。

### 下载（Windows 10 / 11，64 位）
${fileRows.join('\n')}

安装包没有数字签名，第一次运行时 Windows 可能提示“Windows 已保护你的电脑”，点“更多信息”，再点“仍要运行”。转换视频和音频要用 FFmpeg，电脑上没有的话，Mutabo 会在用到时给出安装按钮。

### Mutabo ${version} 的变化

- 未安装 LibreOffice 时，Word（DOCX）转 PDF 和网页现在可以保留分节纸张尺寸与横纵向页面、页眉页脚（含首页不同与页码）、常见数学公式、文本框与内嵌图表，并对无法完整还原的复杂元素给出明确提示。
- Excel 转网页和 PDF 现在可以直接绘制常见图表（柱状图、条形图、折线图、面积图、饼图、环形图、散点图、双轴组合图）与独立图表页，并自动隔离隐藏工作表中的图表；普通 XLSX 另存为 XLSX 时原样保留图表、条件格式与冻结窗格。
- 网页（HTML）转 Word 支持内联本地样式表（并拦截上级目录与符号链接越权访问）、将内联 SVG 转为图片、保留 CSS 变量与渐变背景底色，并自动调整浅色或低对比度文字，避免在 Word 中出现白底白字。
- Markdown 转网页会自动嵌入本地图片；缺少 RAR 解压模块时会直接提示更换完整版 7-Zip，不再误报压缩包损坏。
- 修复老旧 RMVB 音轨时间戳异常导致转换后声音严重截短的问题，并在音轨不完整时保留准确提示。
- 为 LibreOffice 和浏览器排版增加超时保护、产物完整性校验与空文件拦截，不再悄悄降级或保存损坏的 PDF/Word 文件；无浏览器时的纯文本 PDF 回退会校验 TrueType 中文字体并在缺失时给出明确提醒。
- 升级 \`tar\` 依赖至 8.2.3，修复已知安全问题。

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Mutabo Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
