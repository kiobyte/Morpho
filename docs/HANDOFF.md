# Morpho 云端 / 手机端续接开发交接文档（HANDOFF）

> **更新日期**：`2026-12-23`  
> **当前分支**：`main`（最新稳定里程碑：**v1.2 全部 4 项任务全数交付**，自动化测试 **36 项 / Windows CI 37 项全绿 PASS**）  
> **用途**：供在手机端或无历史对话上下文的新云端会话中无缝接手开发 `v2.0` 功能使用。

---

## 1. 当前项目进展快照

### 已完成里程碑
1. **`d63dfbf`（v1.0 初始版本）**：完成 Electron + React 19 + Express 5 + 6 大本地引擎 + 68 种格式 + Windows 资源管理器 `Alt+Q` 悬浮转盘核心实现。
2. **`195f3b9`（全流程 QA 测试与 17 项缺陷修复 + 自动化测试套件）**：
   - 修复全部 P0–P3 缺陷并沉淀首批 `node:test` 自动化测试套件接入 `pnpm test`。
3. **`59baf50`（v1.1 全部基建能力落地）**：
   - FFmpeg 自包含托管下载、GPU 硬件加速（NVENC/QSV/AMF 真实探针 + 自动回退）、无损 Remux (`-c:v copy`) + AV1、高级参数全释放、任务实时中止与历史/偏好 `localStorage` 持久化。
4. **`2a80e1c` & `3bde215`（Task 1.2-A PDF 实用工具箱 + GitHub Actions Windows CI）**：
   - 落地多 PDF 合并、多图合单份多页 PDF、按页范围拆分（`shared/pdfRange.ts`）与 MuPDF+MozJPEG 压缩；接入 `.github/workflows/ci-windows.yml` 真实 `windows-latest` CI。
5. **`3679087`（Task 1.2-B 图像目标体积压缩 + 自定义裁剪/文字水印 + 批量输出命名模板）**：
   - 落地 4–6 次画质二分搜索 + 极端大图缩尺寸兜底、预设/自定义宽高比与 5 向锚点裁剪、XML 安全转义 6 方位（含错行斜向平铺）SVG 水印，以及 `shared/namingTemplate.ts` 动态输出命名模板引擎。
6. **`a5a5951`（Task 1.2-C 用户自定义预设 + `Alt+Q` 悬浮转盘联动）**：
   - 新增 `shared/presets.ts` 与原子写盘持久化 `server/engines/presetStore.ts`（`userData/presets.json` + `/api/presets` 全套 CRUD/导入），支持防原型链污染校验；`ParameterConsole` 一键存为预设/套用到同类文件、`SettingsView` 管理导入导出，并与 `Alt+Q` 悬浮转盘（`/api/quick-inspect` `matchingPresets`）实时同步。
7. **Task 1.2-D（7-Zip `7z/RAR` 引擎 + Windows 原生离线中文 OCR）**：
   - 新增 `server/engines/sevenZipLocator.ts`（三级探测 + Windows 官方 `7za` 一键托管下载），扩展 `fileSniffer.ts`（`7z` 魔数 `37 7A BC AF 27 1C`、`RAR4/RAR5` 魔数 `Rar!`）与 `archiveEngine.ts`（支持 `7z/rar` 安全解包防符号链接/Zip-Slip 逃逸、`zip/tar/targz/rar -> 7z` 高压重打包）。
   - 新增零体积 Windows 10/11 原生离线 OCR 桥接（`server/engines/win-ocr.ps1` + `server/engines/ocrEngine.ts`，自动回退跨平台本地 Tesseract），全面打通**图片 → TXT / MD / DOCX**与**扫描件图片型 PDF 自动检测 OCR → TXT / MD / DOCX**，注册表扩展至 **70 种格式**。

---

## 2. 目录结构与核心文件地图

```text
Morpho/
├── .github/workflows/
│   └── ci-windows.yml               # GitHub Actions 真实 windows-latest CI（Node 22 + pnpm + 缓存 FFmpeg + 全量测试）
├── shared/
│   ├── types.ts                     # 前后端共享类型（ConversionOptions / UserPreset / EngineCapabilities / UploadedFileItem）
│   ├── pdfRange.ts                  # 前后端共享 1-based PDF 页码范围解析与校验器
│   ├── namingTemplate.ts            # 前后端共享批量输出文件名模板解析与安全净化器
│   └── presets.ts                   # 前后端共享预设匹配逻辑、参数摘要与推荐模板
├── server/
│   ├── createApp.ts                 # Express 5 REST API、本地安全中间件、SSE、取消、FFmpeg/7-Zip 安装、/api/presets 与 /api/pdf/* 接口
│   ├── index.ts                     # 独立服务启动入口
│   ├── registry/
│   │   ├── formats.ts               # 70 种格式注册表（含 7z/RAR 与图片 OCR 路由）、CONVERSION_MAP、公共目标交集
│   │   └── fileSniffer.ts           # 三阶段魔数/容器/文本深度嗅探器（含 7z / RAR4 / RAR5）
│   └── engines/
│       ├── router.ts                # ConversionManager 路由调度、命名模板、PDF 工具箱、OCR 路由与 activeJobs 中止管理
│       ├── presetStore.ts           # 原子写盘用户自定义预设持久化存储（userData/presets.json）
│       ├── ffmpegLocator.ts         # FFmpeg 三级路径解析与 Windows 静态包按需流式下载解压
│       ├── sevenZipLocator.ts       # 7-Zip 三级路径解析与 Windows 官方 7za 按需下载安装
│       ├── ocrEngine.ts             # Windows.Media.Ocr 原生离线 OCR（含 win-ocr.ps1）与 Tesseract 回退引擎
│       ├── win-ocr.ps1              # Windows 10/11 WinRT 零体积离线 OCR PowerShell 桥接脚本
│       ├── mediaEngine.ts           # FFmpeg 音视频引擎、GPU 硬件探测、无损 Remux、AbortSignal 支持
│       ├── imageEngine.ts           # Sharp / SVGO / ICO 打包 / ASCII / pdf-lib / 目标体积二分压缩 / 裁剪 / SVG 水印引擎
│       ├── docEngine.ts             # Chromium Headless PDF（含安全清洗）/ MuPDF WASM / 扫描 PDF 自动 OCR / Mammoth / docx 引擎
│       ├── pdfToolboxEngine.ts      # PDF 实用工具箱引擎（多 PDF 合并、多图合 PDF、按页拆分、MuPDF+MozJPEG 压缩）
│       ├── dataEngine.ts            # JSON/YAML/TOML/XML/CSV/XLSX/INI/ENV/SQL/TS 转换引擎
│       ├── archiveEngine.ts         # ZIP/TAR/TAR.GZ/GZ/7Z/RAR 归档解包（防 Zip-Slip & Symlink 逃逸）与批量打包
│       ├── encodeEngine.ts          # Base64/DataURI/Hex/Hash 与词法感知 CSS 压缩美化
│       └── sampleFactory.ts         # 8 种内置跨模态真实测试样本生成器
├── electron/
│   ├── main.ts                      # 主窗口、托盘、Alt+Q 悬浮窗、会话 Token 注入、userData 透传与导航拦截
│   ├── preload.ts                   # contextBridge 安全暴露 window.morphoDesktop
│   ├── explorerBridge.ts            # WindowsExplorerBridge IPC 管理与快捷键 VKey 映射
│   └── explorer-helper.ps1          # 常驻 PowerShell STA + C# Win32/COM/UIA 选区探测脚本
├── src/
│   ├── App.tsx                      # 主布局、全局拖拽/粘贴/快捷键、预设与语言/音效持久化
│   ├── hooks/useConverter.ts        # 队列状态、并发转换、cancelItem、命名模板、应用预设、PDF 工具箱操作
│   ├── hooks/usePresets.ts          # 用户自定义预设状态管理与跨窗口同步
│   └── components/                  # ConvertWorkspace / ParameterConsole / InspectorDrawer / AudioLab / HistoryView / SettingsView / FormatDirectoryView / QuickOverlay / CommandPalette
├── tests/                           # 正式自动化测试套件（pnpm test 运行）
│   ├── registry-sniffer.test.mjs
│   ├── engines-matrix.test.mjs
│   ├── api-concurrency-security.test.mjs
│   ├── pdf-toolbox.test.mjs
│   ├── image-pro-naming.test.mjs
│   ├── presets-overlay.test.mjs
│   ├── archive7z-ocr.test.mjs
│   └── electron-bridge.test.mjs
└── docs/                            # 交接文档、QA 测试报告、竞品分析与路线图
```

---

## 3. 工程红线与避坑备忘（务必遵守，防止回归）

后续无论人或 AI 修改代码，**切勿破坏以下已加固边界**：
1. **安全边界不可回退**：
   - 严禁重新引入无限制 `app.use(cors())`；保留 `createApp.ts` 中的 Host 白名单、跨站 Origin/`Sec-Fetch-Site` 拒绝（403）和 `X-Morpho-Token` 校验（401）。
   - `jobId` 必须通过 `/^[a-zA-Z0-9_-]{4,64}$/` 校验；任何解压/写盘路径必须做 `path.resolve(dest).startsWith(root + path.sep)` 与符号链接剥离校验。
   - `/api/preview/*` 必须保留 `X-Content-Type-Options: nosniff` 和 HTML/SVG 的 `Content-Security-Policy: sandbox`；HTML→PDF 必须经过 `sanitizeHtmlForHeadlessPdf`。
2. **并发临时文件严禁仅用 `Date.now()`**：所有中间临时文件/目录必须拼接 `nanoid(6)`。
3. **文件识别陷阱**：
   - `detectFormatFromFilename` 必须只匹配 `canInput === true` 的格式（避免 `ascii` 劫持 `.txt`）。
   - Netpbm (`P1`–`P6`) 必须校验宽高数字头；Base64 内容识别禁止匹配含行内空格的普通英文句子。
4. **编解码约束**：`libopus` 仅接受 `8/12/16/24/48 kHz`（默认 `48000`）；`amr` 强制 `8000 Hz mono`。
5. **前端资源与布局**：
   - `AudioLab` 卸载必须调用 `AudioContext.close()`；只读历史快照不渲染实时重编码条。
   - 卡片头行保持 `flex-wrap` + `min-w-[240px]`，确保在 `980px` 最小窗口宽度下文件名不塌缩。
6. **测试隔离**：任何新增测试绝不能向用户真实 `Documents\Morpho Output` 写文件，统一使用 `os.tmpdir()` + `outputMode: 'custom'`，且所有改动完成后必须跑通 `pnpm test`（全绿退出码 0）。

---

## 4. 任务包进展（v1.2 已全部收官 · v2.0 独立分支推进）

### ✅ Task 1.2-A：PDF 实用工具箱（已完成）
### ✅ Task 1.2-B：图像「目标体积压缩」+ 裁剪/水印 + 批量重命名模板（已完成）
### ✅ Task 1.2-C：用户自定义预设（User Presets）与 `Alt+Q` 悬浮转盘联动（已完成）
### ✅ Task 1.2-D：7-Zip 单二进制解锁 `7z` / `RAR` 解包 & Windows 原生离线中文 OCR（已完成）

### 🚀 Task 2.0（在 `feat/v2-next-studio` 分支推进）
- **Watch Folder（监控文件夹后台静默自动转换）**
- **可视化多步转换流水线（Visual Multi-Step Pipeline Builder & Runner）**
- **可选 LibreOffice 桥接（`PPTX / DOC / ODT / RTF`）+ `morpho-cli` 命令行工具**
- **全球顶级交互动效与桌面美学全面跃升（Spring Physics、`layoutId` 共享形变、磁吸拖拽门户、动效完成反馈、全视口实机视觉验收）**

---

## 5. 给手机端 / 云端 AI 助手的开箱续接 Prompt 模板

```text
请先阅读仓库根目录的 README.md、docs/HANDOFF.md 和 docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md，当前 main 已完成全部 v1.2 任务（Task 1.2-A/B/C/D），v2.0 新架构与高定动效升级在 feat/v2-next-studio 分支推进。
```
