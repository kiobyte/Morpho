# Morpho 云端 / 手机端续接开发交接文档（HANDOFF）

> **更新日期**：`2026-12-23`  
> **当前分支**：`feat/v2-next-studio`（基于 `main` v1.2 稳定点 `eacf3f2` 演进；**v2.0 自动化中枢与旗舰动效体验全面落地**，自动化测试 **40 项全绿 PASS**）  
> **用途**：记录 `main`（v1.2 全量任务收官）与 `feat/v2-next-studio`（v2.0 Studio 旗舰版）的完整架构与工程红线。

---

## 1. 当前项目进展快照

### 已完成里程碑
1. **`ec69e85`（v1.0 初始版本）**：完成 Electron + React 19 + Express 5 + 6 大本地引擎 + 68 种格式 + Windows 资源管理器 `Alt+Q` 悬浮转盘核心实现。
2. **`d5cc100`（全流程 QA 测试与 17 项缺陷修复 + 自动化测试套件）**：修复全部 P0–P3 缺陷并沉淀首批 `node:test` 自动化测试套件接入 `pnpm test`。
3. **`e1b2f8b`（v1.1 全部基建能力落地）**：FFmpeg 自包含托管下载、GPU 硬件加速（NVENC/QSV/AMF 真实探针 + 自动回退）、无损 Remux (`-c:v copy`) + AV1、高级参数全释放、任务实时中止与历史/偏好 `localStorage` 持久化。
4. **`c3b0136` & `12b8f17`（Task 1.2-A PDF 实用工具箱 + GitHub Actions Windows CI）**：多 PDF 合并、多图合单份多页 PDF、按页范围拆分（`shared/pdfRange.ts`）与 MuPDF+MozJPEG 压缩；接入 `.github/workflows/ci-windows.yml` 真实 `windows-latest` CI。
5. **`7485925`（Task 1.2-B 图像目标体积压缩 + 自定义裁剪/文字水印 + 批量输出命名模板）**：4–6 次画质二分搜索 + 极端大图缩尺寸兜底、预设/自定义宽高比与 5 向锚点裁剪、XML 安全转义 6 方位 SVG 水印、`shared/namingTemplate.ts`。
6. **`0058ca4`（Task 1.2-C 用户自定义预设 + `Alt+Q` 悬浮转盘联动）**：原子写盘持久化 `server/engines/presetStore.ts`（`userData/presets.json` + `/api/presets`）、`ParameterConsole` 一键存为预设/批量套用、与 `Alt+Q` 悬浮转盘实时同步。
7. **`eacf3f2`（Task 1.2-D 7-Zip `7z/RAR` 引擎 + Windows 原生离线中文 OCR）**：`sevenZipLocator.ts` + `ocrEngine.ts` + `win-ocr.ps1`（Tesseract 跨平台回退），支持 `7z/rar` 安全解包与 `7z` 重打包、图片 & 扫描 PDF 自动离线 OCR。
8. **`feat/v2-next-studio`（v2.0 Morpho Studio 旗舰进化）**：
   - **自动监控文件夹（Watch Folder Automation）**：`server/engines/watchFolderEngine.ts` + `/api/watch/rules` + SSE `/api/watch/events` + `src/components/WatchFolderView.tsx`，内置双次写稳检测、输出目录防死循环隔离、预设绑定、`watch-rules.json` 原子持久化与实时事件流。
   - **可视化多步流水线（Visual Pipeline Studio）**：`shared/pipeline.ts` + `server/engines/pipelineEngine.ts` + `/api/pipelines/*` + `src/components/PipelineStudioView.tsx`，支持 10 类可执行步骤（图像裁剪水印、目标 KB 编码、多图合 PDF、PDF 合并/拆分/压缩、离线 OCR、音视频转码、数据转换、ZIP/TAR.GZ/7Z 归档打包）、5 套精选模板、自定义持久化与 SSE 实时节点遥测。
   - **Office 桥接 + 原生 RTF + 74 种格式**：`server/engines/officeLocator.ts`（每任务独立 `-env:UserInstallation` 隔离配置防锁冲突）解锁 `PPTX / DOC / ODT` 无头转换；内置纯 TS `stripRtfToPlainText` 原生解析器，无 LibreOffice 也可直接转换 `.rtf`；注册表扩展至 **74 种格式**。
   - **独立命令行工具（`morpho-cli`）**：`cli/morpho.ts` 编译输出 `dist-server/cli/morpho.js`（已在 `package.json` `bin.morpho` 注册），支持 `formats / info / convert / pdf merge|split|compress|images` 及 `--json` 机器可读输出。
   - **全球顶级触觉动效与桌面光学美学**：`src/utils/motionConfig.tsx`（Spring Physics 物理弹簧、`AnimatedCheckmark` SVG 路径绘制、`StepConnectorBeam` 动态光流连接线）、`DropPortalOverlay.tsx`（全局磁吸跟手拖拽门户）、侧边栏 `layoutId` 共享形变胶囊、Inspector 缩放胶囊与 50% 磁吸刻度、`MotionConfig reducedMotion="user"` 全局无障碍降级，并经无头 Chrome 2x 高清浅色/深色/980px 窄屏全量实机视觉验收。

---

## 2. 目录结构与核心文件地图

```text
Morpho/
├── .github/workflows/
│   └── ci-windows.yml               # GitHub Actions 真实 windows-latest CI（Node 22 + pnpm + 缓存 FFmpeg + 全量测试）
├── cli/
│   └── morpho.ts                    # 独立命令行工具 morpho-cli（formats / info / convert / pdf merge|split|compress|images）
├── shared/
│   ├── types.ts                     # 前后端共享类型（含 WatchRule / PipelineDefinition / EngineCapabilities）
│   ├── pdfRange.ts                  # 前后端共享 1-based PDF 页码范围解析与校验器
│   ├── namingTemplate.ts            # 前后端共享批量输出文件名模板解析与安全净化器
│   ├── presets.ts                   # 前后端共享预设匹配逻辑、参数摘要与推荐模板
│   └── pipeline.ts                  # 10 类流水线步骤目录、5 套精选模板与参数摘要
├── server/
│   ├── createApp.ts                 # Express 5 REST/SSE API（含 /api/watch/*、/api/pipelines/*、/api/presets、/api/pdf/*）
│   ├── index.ts                     # 独立服务启动入口
│   ├── registry/
│   │   ├── formats.ts               # 74 种格式注册表（含 7z/RAR/PPTX/DOC/ODT/RTF 与 OCR 路由）、CONVERSION_MAP
│   │   └── fileSniffer.ts           # 三阶段魔数/容器/文本深度嗅探器（含 7z/RAR/PPTX/ODT/OLE2 DOC/RTF）
│   └── engines/
│       ├── router.ts                # ConversionManager 路由调度、命名模板、PDF 工具箱、OCR 路由与 activeJobs 中止管理
│       ├── watchFolderEngine.ts     # WatchFolderManager（fs.watch + 2.5s 兜底轮询、写稳守卫、防死循环隔离、SSE 广播）
│       ├── pipelineEngine.ts        # PipelineEngine（多步流水线持久化与端到端执行引擎 + SSE 节点遥测）
│       ├── officeLocator.ts         # LibreOffice 无头桥接（独立 Profile 隔离）+ 原生纯 TS RTF 解析器
│       ├── presetStore.ts           # 原子写盘用户自定义预设持久化存储（userData/presets.json）
│       ├── ffmpegLocator.ts         # FFmpeg 三级路径解析与 Windows 静态包按需流式下载解压
│       ├── sevenZipLocator.ts       # 7-Zip 路径解析与 Windows 官方完整版 7-Zip 按需下载安装（固定版本 + SHA-256 校验，支持 RAR）
│       ├── ocrEngine.ts             # Windows.Media.Ocr 原生离线 OCR（含 win-ocr.ps1）与 Tesseract 回退引擎
│       ├── win-ocr.ps1              # Windows 10/11 WinRT 零体积离线 OCR PowerShell 桥接脚本
│       ├── mediaEngine.ts           # FFmpeg 音视频引擎、GPU 硬件探测、无损 Remux、AbortSignal 支持
│       ├── imageEngine.ts           # Sharp / SVGO / ICO / ASCII / pdf-lib / 目标体积二分压缩 / 裁剪 / SVG 水印
│       ├── docEngine.ts             # Chromium PDF / PDFium WASM / 扫描 PDF OCR / Office Bridge / Native RTF / Mammoth / docx
│       ├── pdfiumEngine.ts / pdfiumFonts.ts  # PDFium WASM 封装（渲染、取文本、解密）与系统字体桥
│       ├── textDecoding.ts          # 读取文本统一入口：BOM / UTF-8 / GB18030 / UTF-16 自动识别
│       ├── rtfText.ts               # RTF 纯文本提取（代码页、Unicode、目的地组）
│       ├── pdfToolboxEngine.ts      # PDF 实用工具箱引擎（多 PDF 合并、多图合 PDF、按页拆分、PDFium+MozJPEG 压缩）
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
│   ├── App.tsx                      # 主壳（MotionConfig reducedMotion="user" + 6 大工作区平滑切换 + DropPortalOverlay）
│   ├── utils/motionConfig.tsx       # 物理弹簧常量、AnimatedCheckmark、StepConnectorBeam
│   ├── hooks/useConverter.ts        # 队列状态、并发转换、cancelItem、命名模板、应用预设、PDF 工具箱操作
│   ├── hooks/usePresets.ts          # 用户自定义预设状态管理与跨窗口同步
│   └── components/                  # ConvertWorkspace / PipelineStudioView / WatchFolderView / DropPortalOverlay / ParameterConsole / InspectorDrawer / AudioLab / HistoryView / SettingsView / FormatDirectoryView / QuickOverlay / CommandPalette
├── tests/                           # 正式自动化测试套件（pnpm test 全量运行）
│   ├── registry-sniffer.test.mjs
│   ├── engines-matrix.test.mjs
│   ├── api-concurrency-security.test.mjs
│   ├── pdf-toolbox.test.mjs
│   ├── image-pro-naming.test.mjs
│   ├── presets-overlay.test.mjs
│   ├── archive7z-ocr.test.mjs
│   ├── v2-watch-pipeline-cli.test.mjs
│   ├── data-fidelity.test.mjs       # 数据保真（CSV / 编码 / PDF / CLI 不覆盖）
│   ├── watch-rules.test.mjs         # 监控规则：防循环、断开重连、预设同步
│   ├── pipeline-rules.test.mjs      # 流水线：跳过提示、保存位置
│   ├── documents.test.mjs           # PDF 工具、Markdown / HTML / Word / ODT / 字幕
│   ├── images-media.test.mjs        # 动图、照片方向、多轨音视频
│   ├── tables-archives-ocr.test.mjs # 多工作表、XML / SQL / ENV、压缩包、OCR
│   ├── electron-bridge.test.mjs
│   └── helpers/convert.mjs          # 测试共用：识别 → 登记 → 转换
└── docs/                            # 交接文档、QA 测试报告、竞品分析与路线图
```

---

## 3. 工程红线与避坑备忘（务必遵守，防止回归）

后续无论人或 AI 修改代码，**切勿破坏以下已加固边界**：
1. **安全边界不可回退**：
   - 严禁重新引入无限制 `app.use(cors())`；保留 `createApp.ts` 中的 Host 白名单、跨站 Origin/`Sec-Fetch-Site` 拒绝（403）和 `X-Morpho-Token` 校验（401）。
   - `jobId` / `runId` / 规则与预设 ID 必须通过正则白名单校验；任何解压/写盘路径必须做 `path.resolve(dest).startsWith(root + path.sep)` 与符号链接剥离校验。
   - `/api/preview/*` 必须保留 `X-Content-Type-Options: nosniff` 和 HTML/SVG 的 `Content-Security-Policy: sandbox`；HTML→PDF 必须经过 `sanitizeHtmlForHeadlessPdf`。
2. **资源优雅关闭**：`handle.close()` 必须调用 `watchManager.dispose()` 关闭所有 `fs.watch` 与轮询定时器，确保 Electron 退出与 `node --test` 零句柄残留。
3. **并发临时文件严禁仅用 `Date.now()`**：所有中间临时文件/目录（含 LibreOffice Profile 目录）必须拼接 `nanoid(6)`。
4. **文件识别陷阱**：
   - `detectFormatFromFilename` 必须只匹配 `canInput === true` 的格式（避免 `ascii` 劫持 `.txt`）。
   - Netpbm (`P1`–`P6`) 必须校验宽高数字头；Base64 内容识别禁止匹配含行内空格的普通英文句子。
5. **编解码约束**：`libopus` 仅接受 `8/12/16/24/48 kHz`（默认 `48000`）；`amr` 强制 `8000 Hz mono`。
6. **前端资源与布局**：
   - `AudioLab` 卸载必须调用 `AudioContext.close()`；只读历史快照不渲染实时重编码条。
   - 卡片头行保持 `flex-wrap` + `min-w-[240px]`，确保在 `980px` 最小窗口宽度下文件名不塌缩。
7. **测试隔离**：任何新增测试绝不能向用户真实 `Documents\Morpho Output` 写文件，统一使用 `os.tmpdir()` + `outputMode: 'custom'`，且所有改动完成后必须跑通 `pnpm test`（全绿退出码 0）。

---

## 4. 任务包进展（v1.2 & v2.0 核心全部达成）

- **✅ Task 1.2-A**：PDF 实用工具箱（合在 `main`）
- **✅ Task 1.2-B**：图像目标体积压缩 + 裁剪/水印 + 批量输出命名模板（合在 `main`）
- **✅ Task 1.2-C**：用户自定义预设与 `Alt+Q` 悬浮转盘联动（合在 `main`）
- **✅ Task 1.2-D**：7-Zip `7z/RAR` 引擎 & Windows 原生离线中文 OCR（合在 `main`）
- **✅ v2.0 Studio（`feat/v2-next-studio`）**：
  - Watch Folder 自动监控文件夹引擎 + 实时 SSE 面板
  - 可视化多步流水线（Visual Pipeline Studio）+ 10 类节点 + 5 套精选模板
  - LibreOffice 无头桥接（`PPTX / DOC / ODT`）+ 零依赖原生 RTF 解析器（共 74 种格式）
  - 独立命令行工具 `morpho-cli`（支持 `--json` 自动化集成）
  - 全球顶级触觉动效系统（Spring Physics / `layoutId` 共享形变 / 磁吸拖拽门户 / SVG 路径打勾 / 动态光流节点线）

---

## 5. 给手机端 / 云端 AI 助手的开箱续接 Prompt 模板

```text
请先阅读仓库根目录的 README.md、docs/HANDOFF.md 和 docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md，当前 main 已完成全部 v1.2 任务（Task 1.2-A/B/C/D），v2.0 新架构与高定动效升级在 feat/v2-next-studio 分支推进。
```
