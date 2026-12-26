import fs from 'node:fs/promises';
import path from 'node:path';

const [tag = 'v2.3.0', releaseDir = 'release', outputPath = 'release/release-notes.md'] = process.argv.slice(2);

const resolvedReleaseDir = path.resolve(releaseDir);
const entries = await fs.readdir(resolvedReleaseDir);
const releaseFiles = entries
  .filter((name) => /^Mutabo-.*\.(exe|zip)$/i.test(name))
  .sort((a, b) => {
    const rank = (n) => (/Setup.*\.exe$/i.test(n) ? 0 : /Portable.*\.exe$/i.test(n) ? 1 : 2);
    return rank(a) - rank(b) || a.localeCompare(b);
  });

const fileRows = [];
for (const name of releaseFiles) {
  const stat = await fs.stat(path.join(resolvedReleaseDir, name));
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

let checksums = '';
try {
  checksums = (await fs.readFile(path.join(resolvedReleaseDir, 'SHA256SUMS.txt'), 'utf-8')).trim();
} catch {
  checksums = '(checksums unavailable)';
}

const markdown = `在自己的电脑上转换文件：图片、视频、音频、文档、表格、压缩包，74 种格式。文件不上传，没有账号，没有广告。

### 下载（Windows 10 / 11，64 位）
${fileRows.join('\n')}

安装包没有数字签名，第一次运行时 Windows 可能提示“Windows 已保护你的电脑”，点“更多信息”，再点“仍要运行”。转换视频和音频要用 FFmpeg，电脑上没有的话，Mutabo 会在用到时给出安装按钮。

### 这一版的变化
**有了新名字：Mutabo**
- 软件原来叫 Morpho，现在叫 Mutabo，拉丁语“我会改变”的意思；图标和用法都没变
- 装过 Morpho 的话直接安装就行，旧版会被替换掉，设置、预设、流水线和监控规则都会带过来
- 新转好的文件默认放在“文档”里的 Mutabo Output；以前的结果还在 Morpho Output 里，不会动
- 便携版的文件名也换了，旧的那个可以自己删掉

**修好的问题**
- 主题、语言、转换记录和保存位置，关掉软件再打开以后不会再丢
- 全新安装后第一次启动不再自己去网上下载拼写检查用的词典

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Mutabo Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
