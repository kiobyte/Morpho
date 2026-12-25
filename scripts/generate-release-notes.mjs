import fs from 'node:fs/promises';
import path from 'node:path';

const [tag = 'v2.1.0', releaseDir = 'release', outputPath = 'release/release-notes.md'] = process.argv.slice(2);

const resolvedReleaseDir = path.resolve(releaseDir);
const entries = await fs.readdir(resolvedReleaseDir);
const releaseFiles = entries
  .filter((name) => /^Morpho-.*\.(exe|zip)$/i.test(name))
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
        ? '免安装压缩包，解压后双击 `Morpho.exe`'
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

安装包没有数字签名，第一次运行时 Windows 可能提示“Windows 已保护你的电脑”，点“更多信息”，再点“仍要运行”。转换视频和音频要用 FFmpeg，电脑上没有的话，Morpho 会在用到时给出安装按钮。

### 这一版的变化
**整套界面重做**
- 打开软件，三千多片会动的鳞片聚成一只大蓝闪蝶；放进文件，同一批鳞片飞过去拼成这个文件的形体，转换时一片片翻面，翻完就是结果
- 可以用鼠标拨动、转动它；换页面时它飞到新的位置，不会消失重来
- 每个页面都换了新的排版，深色和浅色都重新配色，主色跟着文件种类变

**动画**
- 所有动作都能随时打断，中途改主意不会卡住或跳一下
- 格式转盘有惯性，甩一下自己滑到位
- 转换按钮变成进度条，再变成下载按钮；对比结果从形体中间展开；切换深浅色时从按钮处铺开
- 系统里开了“减少动态效果”的话，直接显示最后的样子

**用起来**
- 开始页可以按种类选文件，指到哪一种，蝴蝶就先变成那一种的形体
- 监控文件夹的页面会照着那句话先演示一遍
- 没有可用的显卡时改用普通画法；电脑偏慢时自动降低画面精细度

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Morpho Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
