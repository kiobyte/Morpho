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

- 修复对比过网页文件后，从右键菜单或快转盘打开的文件不再出现在窗口里的问题。
- 开机后在后台启动时，从右键菜单打开文件会显示窗口。
- 从 U 盘里的文件打开 Mutabo 后，不会再一直占用那个文件夹，U 盘可以正常弹出。
- 以“MAC”“DSD”等字母开头的文本和表格不会再被认成音乐或图片文件。
- 32 位灰度的 Photoshop 文件不再转成全黑的图片。
- 电子书中整页的矢量图和里面的照片不再丢失，图片说明里含有“>”时也能正常显示。
- 手机和录屏软件的视频帧率不均匀，现在也能准确压到指定大小，转成 MP4 或 MOV 后长度不变、画面不少；动图转视频时，最后停留的画面不再被剪短。
- 压到指定大小时，AVI 和 WMV 不再中途失败；声音采样率少见的视频也能转成 WMV 和 OGV。
- 合并剪过的视频时，剪掉的部分不会再出现；第一段几乎静止时，后面的视频不再变卡。
- 内容很多的加密压缩包不再因为验证超过 20 秒而打不开；验证期间把文件移出列表，会停止验证，也不会再转换它。
- 磁盘满了会直接说明，不再说文件有问题。
- 输入密码后可以直接按 \`Ctrl+Enter\` 打开并转换。
- 合并视频或音频时，移除其中的文件或清空列表会停止合并。
- 选了“只换外壳”的视频换格式时，不会再带上旋转和裁剪等用不上的设置。

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Mutabo Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
