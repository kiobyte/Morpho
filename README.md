# Morpho — Native Desktop Universal Format Transmutation Studio

**Morpho** 是一款 100% 纯本地运行、零云端上传、零广告捆绑的全能桌面格式转换工作室（Electron + React 19 + TypeScript + Express 本地引擎），覆盖 **68 种格式、960+ 条领域纯净转换路径**。

> 📱 **手机端 / 云端继续开发入口**：如果你是在无历史对话上下文的新环境（手机端 AI 助手 / 云端容器 / GitHub Codespaces）中接手本项目，请优先阅读 [**`docs/HANDOFF.md`**](docs/HANDOFF.md)，其中包含当前进度、工程安全红线、精确的 `v1.2` / `v2.0` 任务清单及开箱即用的续接提示词。

---

## 核心特性（截至 v1.1）

- **全品类纯本地引擎（68 种格式）**：
  - **图像**：PNG / JPG / WebP / AVIF / GIF / ICO（自定义多尺寸） / TIFF / BMP / TGA / PPM / QOI / JP2 / SVG（SVGO 压缩）/ ASCII / Base64 / Data URI / Checksum（MD5/SHA）
  - **视频与动图**：MP4 / WebM / MKV / MOV / AVI / FLV / WMV / OGV / M4V / MPEG-TS / 3GP / 2-Pass 调色板 GIF / WebP 动图 / APNG；支持 **无损极速换封装 Remux (`-c:v copy`)**、**GPU 硬件加速（NVIDIA NVENC / Intel QSV / AMD AMF 自动探测与 CPU 无缝回退）**、H.264/H.265/VP9/AV1 编码、时间轴裁剪与指定秒数抽帧
  - **音频**：MP3 / WAV / FLAC / AAC / M4A / OGG / OPUS / AIFF / AC3 / WMA / MP2 / AMR；支持响度均衡、0.5×–2× 变速、片段裁剪与单/立体声切换
  - **文档与字幕**：PDF / DOCX / Markdown / HTML / TXT / SRT / WebVTT / ASS；支持 Chromium 高精度中文排版导出（A4/Letter）、PDFium WASM 栅格化渲染长图、Markdown 表格与代码块转原生 Word DOCX
  - **结构化数据与代码**：JSON / YAML / TOML / XML / CSV / TSV / XLSX / NDJSON / INI / .ENV / 自动生成 SQL 建表插入语句 / TypeScript Interface 推导 / 词法感知 CSS 压缩与美化
  - **压缩归档**：ZIP / TAR / TAR.GZ / GZIP 互转与目录结构清单导出
- **实时质检对比体验**：图像分割对比滑块 + 像素残差 ×8 MAE 热力图 + AudioLab 双轨同步 PCM 波形 / 实时 FFT 频谱盲听。
- **Windows 资源管理器全局悬浮快转（`Alt+Q`）**：基于常驻 PowerShell STA + C# Win32/UIA 助手（~18 ms 选区探测），在资源管理器选中文件后弹出径向转盘原地转换，绕过 Windows 11 右键二级折叠。
- **自包含与安全加固**：FFmpeg 与 7-Zip 可一键下载，版本固定并校验 SHA-256；网页与 Markdown 转 PDF 在沙箱内完成，不联网、不运行脚本；本地 API 具备 Host 白名单、严格同源防跨站与 Electron 会话级 `X-Morpho-Token` 自动注入；桌面窗口启用渲染沙箱与 CSP；支持随时中止进行中的 FFmpeg / Chromium 任务并持久化历史与偏好。

---

## 快速开始

### 环境要求
- Node.js `>= 22`（当前验证环境 `v24.14.0`）
- `pnpm`
- 可选：`ffmpeg` / `ffprobe`（未安装时可在应用「保存与偏好 → 本地转换引擎状态」中一键自动下载独立版）、Chrome 或 Edge（用于高精度中文 PDF 打印，未检测到时自动回退 `pdf-lib`）

### 常用命令

```bash
# 安装依赖（xlsx 来自 SheetJS 官网 cdn.sheetjs.com，npm 上的旧版有已知漏洞且不再更新）
pnpm install

# 开发模式（热重载 Vite + 本地后端 + Electron 桌面窗口）
pnpm run dev

# 静态三端 TypeScript 类型检查（前端 / 后端 / Electron）
pnpm run typecheck

# 生产构建
pnpm run build

# 运行完整自动化回归测试（typecheck + build + tests/ 下的全部测试；没有安装的可选组件会跳过）
pnpm test

# 仅快速运行注册表/嗅探与 API/安全测试（需已 build）
pnpm run test:quick

# 启动生产构建桌面应用
pnpm run desktop

# 打包 Windows 目录版 / 安装程序
pnpm run dist
pnpm run dist:installer
```

---

## 项目文档索引

| 文档 | 内容说明 |
| --- | --- |
| [**`docs/HANDOFF.md`**](docs/HANDOFF.md) | **云端 / 手机端续接开发总指南**（现状、架构约定、安全红线、v1.2/v2.0 详细拆解与续接 Prompt） |
| [**`docs/QA_TEST_REPORT.md`**](docs/QA_TEST_REPORT.md) | 完整 QA 测试报告（全量 17 项缺陷定位、修复状态与验证记录） |
| [**`docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md`**](docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md) | 五大阵营 10+ 款竞品全景对比报告与 v1.1 → v1.2 → v2.0 演进路线图 |

---

## 许可证

Morpho 以 [MIT 许可证](LICENSE) 开源。安装包内含的第三方组件各自遵循其许可证，清单与全文见 [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt)；更新依赖后运行 `pnpm run notices` 重新生成。

FFmpeg、7-Zip、LibreOffice、Tesseract 与 Chrome / Edge 均为独立程序，不随本仓库或安装包分发，由用户自行安装或在应用内按需从官方渠道下载，并适用它们各自的许可证。
