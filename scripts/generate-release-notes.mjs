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

- 监控文件夹可筛选“需复核”的结果，查看缩小尺寸、体积超标、缺少音轨或识别不完整等提示。转换列表和快转盘也会提醒。
- 位图转 SVG 会嵌入 PNG。PDF 转 Word 会提取文字，无法保留原版式、图片和表格结构。选择格式和完成转换时都能看到说明。
- 扫描页渲染或识别出错时会停止转换并报告错误。超过 30 页识别上限时，会提示哪些页未处理。
- 设置中可选“仅保存文件信息”和“本次不记录”。解锁过的文件和接着转换的结果默认不保留文字摘要。
- 转换记录无法读取、保存或删除时会提示。写入失败后可在关闭程序前重试。
- 用“分享照片”预设导出 JPG 时，保存前会复查拍摄信息。压缩图片时，缩小尺寸和超出目标会同时提示。
- 随源码提供的命令行可以通过 info 查看可转换的格式、必需程序及其安装状态。

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Mutabo Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
