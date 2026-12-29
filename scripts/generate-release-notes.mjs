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

- 格式化 JSON 和在 JSON、NDJSON 之间转换时，保留原始数字写法，避免金额被舍入、极小数变成零或长整数末位改变。
- 重新保存 ENV 文件时，名称中含短横线、点或下划线的不同变量会分别保留，例如 \`API-URL\`、\`API.URL\` 和 \`API_URL\`。
- 多行文字转成 INI 后仍属于同一个字段，重新导入时能还原换行。请保留文件开头的转义说明注释。无法安全写入的键名会提示修改。
- 修复使用 FFmpeg 9 将 GIF 转成 WebM 时可能失败的问题，并保留透明背景和每一帧的显示时长。
- 同名文件自动编号后，转换页和历史记录会显示实际保存的文件名，搜索也能找到新名称。
- 命令行 \`--crop\` 会拒绝宽高为零或宽高比超出 0.1 到 10 范围的输入，避免生成未经裁剪的文件。

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Mutabo Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
