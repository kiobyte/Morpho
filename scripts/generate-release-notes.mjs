import fs from 'node:fs/promises';
import path from 'node:path';

const [tag = 'v2.2.0', releaseDir = 'release', outputPath = 'release/release-notes.md'] = process.argv.slice(2);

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
**窗口就是一片翅膀**
- 开始页、转换页重做：大蓝闪蝶的翅膀铺满整个窗口，放进文件，画面直接印到鳞片上
- 转换时鳞片像波浪一样翻过去，翻到哪里就转换到哪里；转好后下方直接写出新文件多大、小了多少
- 文字和数据文件会把开头几行写在翅膀上，声音画成波形

**选格式**
- 格式排成竖着的转轮，滚轮、拖动、方向键、直接打字都能选
- 转图片时，还没开始就能看到大概会变成多大
- 所有设置收成一列，每行写着当前的选择，点一下展开

**快转盘（Alt+Q）**
- 转盘也由鳞片组成，指向哪个格式，那一片就立起来变色；转换进度沿着圆环点亮
- 转盘围着选中的文件展开，可以一次选多个、选不同格式的文件，按 Esc、再按一次快捷键或点别处都能关闭
- 转好的文件放在原文件旁边，不再弹出多余的提示

**其他**
- 去掉了开始页的示例按钮，标题也小了一些
- 系统里开了“减少动态效果”时直接显示最后的样子；没有可用的显卡时改用普通画法
- 启动时不再连接外部服务器：原来窗口会自己去下载拼写检查用的词典，现在关掉了

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Morpho Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
