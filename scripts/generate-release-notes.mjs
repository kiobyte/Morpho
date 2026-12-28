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

### 这一版的变化
**新功能**
- 在资源管理器里右键点一个或多个文件，就能选“用 Mutabo 转换”。不想要的话，在“设置”的“后台和右键菜单”里关掉
- 视频可以压到指定大小，比如 25 MB 以内；还能旋转、裁剪画面、调音量，几段视频或音频可以合成一段
- PDF 和压缩包有密码时，输入密码就能转。密码不会保存
- 认识更多文件：PSD、相机原片、EPUB 电子书、MPG、VOB、RMVB、M4B、APE、XZ、ISO 等，一共 90 种格式

**修好的问题**
- 很大的表格不会再让整个软件卡住，超过一张工作表的行数会自动分到下一张
- 中文、日文、韩文、俄文等旧编码的文本和表格，不会再转成乱码
- 扫描的 PDF 里只有几页有文字时，其余的页也会识别，不会漏掉
- 竖着拍的视频选 720p 时，不会再被缩得更小；手机拍的 HDR 视频转换后颜色不再发灰
- 改了设置重新转换，会更新原来保存的那个文件，不再多出一份；你动过的文件不会被覆盖
- 界面意外停止时会自己恢复，不会留下一个白窗口；小屏幕上窗口也放得下
- 快转盘用不了的时候会告诉你原因；在 Word、Excel 这些软件里，Alt+Q 仍然是它们自己的快捷键
- 损坏的 Excel 表格不会再让整个软件卡死；文件坏了会直接说坏了，不再显示看不懂的英文
- 合并、拆分 PDF 时保留图层、附件和目录链接；PDF 有数字签名时会先提醒
- 流水线里有一个文件坏了，其余的照常转完
- 正在转换时退出，会先问一声

**更好用的界面**
- 不小心清空了文件列表，几秒内可以撤销，按 Ctrl+Z 也行
- 一批文件里有没转成的，会排到最前面、标红并写明原因；全部转完时显示总共省了多少空间
- Windows 的高对比度模式下，按钮、开关和选中的项目都看得清；用键盘和读屏软件操作更顺手
- 命名规则用中文写，例如 {原名}_{日期}
- “关于”页可以反馈问题、看隐私政策和新版本

**更快、更省心**
- 安装后占用的空间小了约 80 MB，停着不动时更省电
- 照片转 AVIF 快了好几倍，流水线会同时处理几个文件，图片合成 PDF 时照片不再重新压缩
- 压缩到指定大小时，会先缩小尺寸再压缩，画面清楚得多
- 安装 FFmpeg 只要下载约 35 MB，可以取消，断了会接着下，也会使用系统里设置的代理；有新版本时可以更新

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Mutabo Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
