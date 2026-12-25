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
    ? '标准安装版（推荐，支持自选目录 + 桌面/开始菜单快捷方式，启动最快）'
    : /Portable.*\.exe$/i.test(name)
      ? '单文件便携版（免安装，已启用 ASAR 秒级启动，双击即开）'
      : /\.zip$/i.test(name)
        ? '绿色免安装压缩包（解压一次后双击 `Morpho.exe` 零等待秒开）'
        : 'Windows x64 发布包';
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

### 本次更新要点（${tag}）
- **彻底修复绿色便携版双击无界面假死问题**：启用 \`app.asar\` 单文件打包 + 剔除前端已由 Vite 打包的 10,000+ 冗余散碎依赖，便携版需释放的文件数由约 18,000 个骤降至百个左右，大幅规避 Windows Defender 逐文件扫描阻塞，实现双击秒级弹出主窗口。
- **启动稳定性与单实例保护加固**：新增 \`requestSingleInstanceLock()\` 重复双击自动唤起已有窗口、窗口可见性多重兜底防隐藏卡死、\`%APPDATA%\\Morpho\\morpho-startup.log\` 启动诊断日志与异常原生弹窗提示。
- **新增绿色免安装 \`.zip\` 压缩包**：适合 U 盘或长期便携使用，解压一次即可零临时目录解压秒开。
- **真实 Windows 桌面端到端实测通过**：CI 现直接双击运行打包产物 \`Morpho.exe\` 与 \`Morpho-Portable.exe\`，验证真实可见窗口弹出、前端渲染、74 种格式引擎、\`sharp\` 与 \`pdf-lib\` 转换全链路通过后才自动发布。

### 核心特性一览
- **全新界面**：每个文件是一个由鳞片组成的形体，转换时鳞片一片片翻过去，露出结果。
- **74 种跨模态格式全覆盖**：图片 / 视频 / 音频 / PDF / Office（\`DOCX / PPTX / DOC / ODT / RTF\`）/ 表格与数据（\`JSON / YAML / TOML / CSV / XLSX / SQL / TS\`）/ 字幕 / 压缩包（\`ZIP / TAR / TAR.GZ / GZ / 7Z / RAR\`）。
- **流水线**：10 种步骤，5 套现成的，几步连起来一次做完。
- **自动监控文件夹（Watch Folder）**：新文件落入目录并写稳后静默后台转换，支持绑定个人预设与防死循环隔离。
- **PDF 实用工具箱 & 离线 OCR**：多 PDF 合并、多图合单 PDF、按页拆分、PDFium + MozJPEG 智能压缩、Windows 原生零体积离线中英 OCR。
- **快转盘（\`Alt+Q\`）**：在资源管理器里选中文件，朝想要的格式一挥就转好，个人预设也在上面。

> **安装提示**：本安装包为开源社区未签名构建，Windows SmartScreen 首次运行时如出现「Windows 已保护你的电脑」提示，点击「更多信息」→「仍要运行」即可。音视频引擎 FFmpeg 与 7-Zip 可以在“设置”里的“转换用的组件”安装。

### SHA-256 校验值
\`\`\`text
${checksums}
\`\`\`
`;

await fs.writeFile(path.resolve(outputPath), markdown, 'utf-8');
console.log(`[Morpho Release] Generated release notes at ${outputPath} (${releaseFiles.length} packages)`);
