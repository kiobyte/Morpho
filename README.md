# Morpho

在自己的电脑上转换文件：图片、视频、音频、文档、表格、压缩包，74 种格式，1054 条转换路线。文件不上传，没有账号，没有广告。

![开始页：把文件放进来](docs/images/start.webp)

名字来自大蓝闪蝶。它的翅膀没有蓝色素，颜色来自鳞片的结构；同一份内容，换个结构就是另一种样子。所以在 Morpho 里，每个文件都是一个由鳞片组成的形体：**轮廓代表格式，颜色代表种类，转换就是鳞片一片片翻过去，露出结果**。

![转换中：鳞片正在翻面](docs/images/converting.webp)

## 能做什么

- **转换**：拖进来，转动格式转盘（拖动、滚轮、方向键或直接打字都行），按 `Ctrl Enter`。常用设置都在右边，可以存成预设。
- **看结果**：原图和结果左右对比、只看差别、按住空格看原图；声音同步盲听；PDF 逐页看；文本和数据双栏对照。
- **流水线**：把几步连起来一次做完，比如“裁成方形、压到 200 KB、打成 ZIP”。
- **监控文件夹**：用一句话设定“当某个文件夹里出现图片，变成 WEBP，放进 Morpho Output”，新文件写完就自动转换，关掉窗口也继续。
- **快转盘**：在 Windows 资源管理器里选中文件，按 `Alt+Q`，转盘就围着它们展开，朝想要的格式一挥就转好，结果放在原文件旁边。一次选多个、不同格式也行：有共同的格式就一起转，没有就按种类各选一个。按 `Esc`、再按一次 `Alt+Q` 或点别处就关掉。
- **命令行**：`morpho` 可以在脚本里使用同一套引擎。

![对比：同一张图的 PNG 和 WebP](docs/images/compare.webp)

| 流水线 | 深色界面 |
| --- | --- |
| ![流水线](docs/images/pipeline.webp) | ![深色界面](docs/images/dark.webp) |

### 支持的格式

- **图片**：PNG、JPG、WebP、AVIF、GIF、APNG、TIFF、BMP、ICO、SVG、HEIF、TGA、PPM、QOI、JP2。可以限定文件大小、裁剪、缩放、加水印、去掉拍摄信息
- **视频**：MP4、WebM、MKV、MOV、AVI、FLV、WMV、OGV、M4V、TS、3GP。支持只换外壳不重压、显卡编码（NVENC、QSV、AMF）、截取片段、转 GIF
- **音频**：MP3、WAV、FLAC、AAC、M4A、OGG、OPUS、AIFF、AC3、WMA、MP2、AMR。支持响度拉平、变速、截取
- **文档和字幕**：PDF、DOCX、PPTX、DOC、ODT、RTF、Markdown、HTML、TXT、SRT、WebVTT、ASS。PDF 可以合并、拆分、压缩；扫描件可以离线认字
- **数据和表格**：JSON、YAML、TOML、XML、CSV、TSV、XLSX、NDJSON、INI、.ENV、SQL、TypeScript 类型
- **压缩包**：ZIP、TAR、TAR.GZ、GZ、7Z、RAR（只读）

### 安全

- 只在本机处理。网页和 Markdown 转 PDF 时断网、不运行脚本
- 按需下载的 FFmpeg 和 7-Zip 固定版本并校验 SHA-256
- 本地接口只认本机、同源和本次会话的令牌；窗口启用渲染沙箱和内容安全策略

---

## 快速开始

### 环境要求
- Node.js `>= 22`
- `pnpm`
- 可选：`ffmpeg` / `ffprobe`（没有的话，Windows 上可以在应用的“设置”里的“转换用的组件”安装）、Chrome 或 Edge（用于高精度中文 PDF 打印，未检测到时自动回退 `pdf-lib`）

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

## 文档

| 文档 | 内容 |
| --- | --- |
| [`docs/HANDOFF.md`](docs/HANDOFF.md) | 早期（v1.1）的开发交接说明 |
| [`docs/QA_TEST_REPORT.md`](docs/QA_TEST_REPORT.md) | 早期的测试报告 |
| [`docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md`](docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md) | 同类软件对比和路线 |

技术栈：Electron、React 19、TypeScript、Express 本地引擎。界面在 `src/`，引擎在 `server/`，共用的定义在 `shared/`，桌面外壳在 `electron/`。

---

## 许可证

Morpho 以 [MIT 许可证](LICENSE) 开源。安装包内含的第三方组件各自遵循其许可证，清单与全文见 [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt)；更新依赖后运行 `pnpm run notices` 重新生成。

FFmpeg、7-Zip、LibreOffice、Tesseract 与 Chrome / Edge 均为独立程序，不随本仓库或安装包分发，由用户自行安装或在应用内按需从官方渠道下载，并适用它们各自的许可证。
