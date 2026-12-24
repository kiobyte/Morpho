import fs from 'node:fs/promises';
import path from 'node:path';

const [tag = 'v2.0.0', releaseDir = 'release', outputPath = 'release/release-notes.md'] = process.argv.slice(2);

const resolvedReleaseDir = path.resolve(releaseDir);
const entries = await fs.readdir(resolvedReleaseDir);
const exeFiles = entries
  .filter((name) => /^Morpho-.*\.exe$/i.test(name))
  .sort((a, b) => a.localeCompare(b));

const fileRows = [];
for (const name of exeFiles) {
  const stat = await fs.stat(path.join(resolvedReleaseDir, name));
  const sizeMB = (stat.size / (1024 * 1024)).toFixed(1);
  const label = /Setup/i.test(name)
    ? '标准安装版（推荐，支持自选目录 + 桌面/开始菜单快捷方式）'
    : /Portable/i.test(name)
      ? '绿色便携版（免安装，双击即用）'
      : 'Windows x64 可执行文件';
  fileRows.push(`- **\`${name}\`**（${sizeMB} MB）— ${label}`);
}

let checksums = '';
try {
  checksums = (await fs.readFile(path.join(resolvedReleaseDir, 'SHA256SUMS.txt'), 'utf-8')).trim();
} catch {
  checksums = '(checksums unavailable)';
}

const markdown = `## Morpho ${tag} — Windows 桌面正式版安装包

**纯本地离线 · 零上传零广告 · 74 种跨模态格式转换工作台**

### 下载说明（Windows 10 / 11 x64）
${fileRows.join('\n')}

### 核心特性一览（v2.0 Studio）
- **74 种跨模态格式全覆盖**：图片（PNG / JPG / WebP / AVIF / HEIC / SVG / GIF / ICO / BMP / TIFF）/ 视频 / 音频 / PDF / Office（\`DOCX / PPTX / DOC / ODT / RTF\`）/ 表格与数据（\`JSON / YAML / TOML / CSV / XLSX / SQL / TS\`）/ 字幕 / 压缩包（\`ZIP / TAR / TAR.GZ / GZ / 7Z / RAR\`）。
- **可视化多步流水线（Pipeline Studio）**：10 类可执行步骤 + 5 套精选模板 + 动态光流节点画布，支持裁剪、水印、目标 KB 压缩、多图合 PDF、PDF 压缩、离线 OCR 与压缩包一键串联交付。
- **自动监控文件夹（Watch Folder）**：新文件落入目录并写稳后静默后台转换，支持绑定个人预设、输出目录防死循环隔离与实时事件流。
- **PDF 实用工具箱 & 离线 OCR**：多 PDF 合并、多图合单 PDF、按页范围拆分、MuPDF + MozJPEG 智能压缩；支持 Windows 原生零体积离线中英 OCR 与扫描件 PDF 自动识别。
- **资源管理器 \`Alt+Q\` 悬浮径向快转 & 个人预设同步**：绕过 Win11 右键二级折叠，并支持个人预设一键固定到转盘。
- **实时视听质检与命令行**：像素分割对比 + 残差热力图、AudioLab 双轨盲听频谱、独立 \`morpho-cli\`。

> **安装提示**：本安装包为开源社区未签名构建，Windows SmartScreen 首次运行时如出现「Windows 已保护你的电脑」提示，点击「更多信息」→「仍要运行」即可。音视频引擎 FFmpeg 与 7-Zip 支持在应用「保存与偏好」中一键自动下载配置。

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Morpho Release] Generated release notes at ${outputPath} (${exeFiles.length} installers)`);
