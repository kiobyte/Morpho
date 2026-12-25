import fs from 'node:fs/promises';
import path from 'node:path';

const [tag = 'v2.0.1', releaseDir = 'release', outputPath = 'release/release-notes.md'] = process.argv.slice(2);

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
**全新界面**
- 每个文件是一个由鳞片组成的形体，轮廓代表格式，颜色代表种类；转换时鳞片一片片翻过去，露出结果
- 用转盘选格式，拖动、滚轮、方向键或直接打字都行
- 结果就地查看：图片左右对比，声音同步盲听，PDF 逐页看
- 监控文件夹用一句话设定；深色和浅色、中文和英文都齐全，可以全程用键盘操作

**结果更可靠**
- 限制编辑的 PDF 处理后不再出现空白页，有打开密码的会提示先去掉密码；PDF 转图片输出全部页
- CSV、表格和 JSON 里的编号、长数字和前导零保持原样，表格里的日期不会变成一串数字；GBK、UTF-16 等编码的中文不再乱码
- 同名结果不会互相覆盖，也不会覆盖源文件；存不进所选文件夹时会说明改存到了哪里
- 监控文件夹等文件写完整才开始转换，关闭期间放进来的文件下次打开时补转
- 图片和流水线可以随时取消；退出后不再留下后台进程

**更安全**
- 网页和 Markdown 转 PDF 时断网，不运行其中的脚本
- 按需下载的 FFmpeg 和 7-Zip 固定版本，并校验 SHA-256
- 解压时拦截越界路径和压缩炸弹；升级了有已知漏洞的第三方组件

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Morpho Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
