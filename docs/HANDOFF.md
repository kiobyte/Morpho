# Morpho 云端 / 手机端续接开发交接文档（HANDOFF）

> **更新日期**：`2026-12-23`  
> **当前分支**：`main`（最新功能版本：**v1.2-B**，自动化测试 **30+ 项 / Windows CI 31 项全绿 PASS**）  
> **用途**：供在手机端或无历史对话上下文的新云端会话中无缝接手开发 `v1.2` / `v2.0` 功能使用。

---

## 1. 当前项目进展快照

### 已完成里程碑
1. **`d63dfbf`（v1.0 初始版本）**：完成 Electron + React 19 + Express 5 + 6 大本地引擎 + 68 种格式 + Windows 资源管理器 `Alt+Q` 悬浮转盘核心实现。
2. **`195f3b9`（全流程 QA 测试与 17 项缺陷修复 + 自动化测试套件）**：
   - 修复全部 P0–P3 缺陷（含 `.txt` 误判 `ascii`、OPUS 44.1kHz 必败、CORS 任意文件读取、`jobId` 路径遍历、Preview CSP 与 PDF 内联 JS 执行、9 处临时文件并发竞态、`P1 ` 文本误判 `ppm`、纯英文误判 `base64`、窄屏完成态/历史卡片挤压、PDF `pageSize` 失效、旋转+缩放几何误差、CSS `calc()` 破坏、MD 表格转 DOCX 丢失、历史音频只读按钮失效、`AudioContext` 泄漏、空 ZIP 报错、`hash` 孤立格式等）。
   - 沉淀 4 个零新增依赖的 `node:test` 测试文件并接入 `pnpm test`。
3. **`59baf50`（v1.1 全部基建能力落地）**：
   - **FFmpeg 自包含管理**（`server/engines/ffmpegLocator.ts` + `/api/engines/install-ffmpeg` + 设置页一键下载 UI）。
   - **视频 GPU 硬件加速**（NVENC / QSV / AMF 1 帧真实探针 + CPU 自动回退）与 **无损换封装 Remux (`-c:v copy`)**、AV1 编码支持。
   - **高级参数 UI 全面释放**（`ParameterConsole.tsx` 补齐视频 Remux/GPU/编码器/裁剪/抽帧秒数、音频变速/裁剪、JPG 底色、ICO 多尺寸勾选、CSV 分隔符、PDF A4/Letter）。
   - **任务实时中止**（`AbortController` + `POST /api/cancel/:jobId` + 卡片取消按钮，立即 kill FFmpeg / Chromium 子进程）与 **历史/偏好 `localStorage` 持久化**。
4. **`2a80e1c` & `3bde215`（Task 1.2-A PDF 实用工具箱 + GitHub Actions Windows CI）**：
   - 新增共享页码范围解析器（`shared/pdfRange.ts`）与零新增依赖引擎（`server/engines/pdfToolboxEngine.ts`），复用 `pdf-lib` + `mupdf` + `sharp` + `jszip` 实现**多 PDF 按序合并**、**多图合单份多页 PDF**（自适应原图 / A4 / Letter + JPG/PNG 编码）、**按页范围拆分**（单份提取 PDF / 逐页拆分 ZIP / 按逗号分段 ZIP）、**PDF 体积压缩**（MuPDF 重采样 + MozJPEG + 矢量 PDF 无损防膨胀保护）。
   - 新增 `/api/pdf/merge`、`/api/pdf/images-to-pdf`、`/api/pdf/split`、`/api/pdf/compress` 四个受本地安全边界保护的 REST 接口，并打通 `PDF → PDF` 统一路由；接入 `.github/workflows/ci-windows.yml` 实机 `windows-latest` 持续集成（含 FFmpeg 与 Windows Explorer Bridge IPC 验证）。
5. **Task 1.2-B（图像目标体积压缩 + 自定义裁剪/文字水印 + 批量输出命名模板落地）**：
   - 新增前后端共享输出命名模板引擎（`shared/namingTemplate.ts`），支持 `{name}` / `{width}x{height}`（非视觉文件自动折叠不留残留） / `{date}` / `{time}` / `{seq:03}` / `{format}` / `{source}` / `{ext}` 与严格路径遍历/非法字符净化；在转换完成后结合实际最终尺寸渲染输出名（兼容 `/api/convert`、`/api/pdf/split`、`/api/pdf/compress`）。
   - 在 `server/engines/imageEngine.ts` 中新增 **目标体积二分搜索压缩**（4–6 次画质迭代 + 极端大图自动自适应轻度缩尺寸兜底，支持 JPG/WebP/AVIF/PNG）、**预设与自定义宽高比裁剪 + 5 向锚点**（与旋转/缩放严格组合）以及 **矢量 SVG 文字水印叠层**（6 方位含错行斜向平铺 `tile`、XML 安全转义、自适应对比描边）。
   - 在 `ParameterConsole.tsx`、`SettingsView.tsx` 与 `ConvertWorkspace.tsx` 头部栏补齐完整交互与实时命名预览，`localStorage` 持久化模板，并新增 `tests/image-pro-naming.test.mjs` 自动化测试套件。

---

## 2. 目录结构与核心文件地图

```text
Morpho/
├── .github/workflows/
│   └── ci-windows.yml               # GitHub Actions 真实 windows-latest CI（Node 22 + pnpm + 缓存 FFmpeg + 全量测试）
├── shared/
│   ├── types.ts                     # 前后端共享类型（ConversionOptions / EngineCapabilities / UploadedFileItem）
│   ├── pdfRange.ts                  # 前后端共享 1-based PDF 页码范围解析与校验器
│   └── namingTemplate.ts            # 前后端共享批量输出文件名模板解析与安全净化器
├── server/
│   ├── createApp.ts                 # Express 5 REST API、本地安全中间件、SSE、取消、FFmpeg 安装与 /api/pdf/* 工具箱接口
│   ├── index.ts                     # 独立服务启动入口
│   ├── registry/
│   │   ├── formats.ts               # 68 种格式注册表、CONVERSION_MAP、文本 AST 嗅探、公共目标交集
│   │   └── fileSniffer.ts           # 三阶段魔数/容器/文本深度嗅探器
│   └── engines/
│       ├── router.ts                # ConversionManager 路由调度、命名模板落盘、PDF 工具箱编排、activeJobs 中止管理
│       ├── ffmpegLocator.ts         # FFmpeg 三级路径解析与 Windows 静态包按需流式下载解压
│       ├── mediaEngine.ts           # FFmpeg 音视频引擎、GPU 硬件探测、无损 Remux、AbortSignal 支持
│       ├── imageEngine.ts           # Sharp / SVGO / ICO 打包 / ASCII / pdf-lib / 目标体积二分压缩 / 裁剪 / SVG 水印引擎
│       ├── docEngine.ts             # Chromium Headless PDF（含安全清洗）/ MuPDF WASM / Mammoth / docx 引擎
│       ├── pdfToolboxEngine.ts      # PDF 实用工具箱引擎（多 PDF 合并、多图合 PDF、按页拆分、MuPDF+MozJPEG 压缩）
│       ├── dataEngine.ts            # JSON/YAML/TOML/XML/CSV/XLSX/INI/ENV/SQL/TS 转换引擎
│       ├── archiveEngine.ts         # ZIP/TAR/TAR.GZ/GZ 归档与批量 ZIP 打包
│       ├── encodeEngine.ts          # Base64/DataURI/Hex/Hash 与词法感知 CSS 压缩美化
│       └── sampleFactory.ts         # 8 种内置跨模态真实测试样本生成器
├── electron/
│   ├── main.ts                      # 主窗口、托盘、Alt+Q 悬浮窗、会话 Token 注入与导航拦截
│   ├── preload.ts                   # contextBridge 安全暴露 window.morphoDesktop
│   ├── explorerBridge.ts            # WindowsExplorerBridge IPC 管理与快捷键 VKey 映射
│   └── explorer-helper.ps1          # 常驻 PowerShell STA + C# Win32/COM/UIA 选区探测脚本
├── src/
│   ├── App.tsx                      # 主布局、全局拖拽/粘贴/快捷键、语言与音效持久化
│   ├── hooks/useConverter.ts        # 队列状态、并发转换、cancelItem、命名模板与序号调度、PDF 工具箱操作、localStorage 持久化
│   └── components/                  # ConvertWorkspace / ParameterConsole / InspectorDrawer / AudioLab / HistoryView / SettingsView / FormatDirectoryView / QuickOverlay / CommandPalette
├── tests/                           # 正式自动化测试套件（pnpm test 运行）
│   ├── registry-sniffer.test.mjs
│   ├── engines-matrix.test.mjs
│   ├── api-concurrency-security.test.mjs
│   ├── pdf-toolbox.test.mjs
│   ├── image-pro-naming.test.mjs
│   └── electron-bridge.test.mjs
└── docs/                            # 交接文档、QA 测试报告、竞品分析与路线图
```

---

## 3. 工程红线与避坑备忘（务必遵守，防止回归）

后续无论人或 AI 修改代码，**切勿破坏以下已加固边界**：
1. **安全边界不可回退**：
   - 严禁重新引入无限制 `app.use(cors())`；保留 `createApp.ts` 中的 Host 白名单、跨站 Origin/`Sec-Fetch-Site` 拒绝（403）和 `X-Morpho-Token` 校验（401）。
   - `jobId` 必须通过 `/^[a-zA-Z0-9_-]{4,64}$/` 校验；任何解压/写盘路径必须做 `path.resolve(dest).startsWith(root + path.sep)` 校验。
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

## 4. 下一步精确任务包（v1.2 高频刚需扩展）

> 竞品依据详见 [`docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md`](COMPETITIVE_ANALYSIS_AND_ROADMAP.md)。以下任务**高度解耦、可按顺序逐个提交 PR/Commit**，非常适合在手机端/云端分步推进：

### ✅ Task 1.2-A：PDF 实用工具箱（已完成，零新重依赖，直接复用 `pdf-lib` + `mupdf`）
- **已落地能力**：
  1. **多 PDF 合并**（按队列顺序或勾选子集调用 `/api/pdf/merge` 合并多个 PDF 为单个 PDF）；
  2. **多图合并为单份多页 PDF**（调用 `/api/pdf/images-to-pdf`，支持原图尺寸 / A4 / Letter 及高清 JPG / 轻量 JPG / 无损 PNG）；
  3. **PDF 拆分 / 按页码范围提取**（调用 `/api/pdf/split`，支持 `1-3, 5, 8-10` / `odd` / `even` / 中文标点，导出为单份 PDF、逐页独立 PDF ZIP 或按分段独立 PDF ZIP）；
  4. **PDF 体积压缩**（调用 `/api/pdf/compress`，通过 MuPDF 重采样 + Sharp MozJPEG 控制 DPI/质量/灰度，并对纯矢量 PDF 自动对比 MuPDF 结构无损压缩避免膨胀）。

### ✅ Task 1.2-B：图像「目标体积压缩」+ 裁剪/水印 + 批量重命名模板（已完成）
- **已落地能力**：
  1. **图像压缩至目标体积（如 `≤ 100 KB` / `≤ 200 KB` / `≤ 500 KB` / `≤ 1 MB` 或自定义 KB）**：在 `imageEngine.ts` 中通过 4–6 次画质二分搜索精准逼近目标字节数，并在极端高熵大图场景下自动轻度自适应缩尺寸兜底；
  2. **自定义宽高比裁剪与矢量文字水印**：支持 `1:1 / 4:3 / 3:2 / 16:9 / 9:16 / 4:5 / 自定义比例` + 5 向锚点裁剪（旋转→裁剪→缩放几何严格一致），以及 XML 安全转义的 6 方位（含错行斜向平铺）SVG 文字水印；
  3. **批量输出文件命名模板**：`shared/namingTemplate.ts` 支持 `{name}` / `{width}x{height}` / `{date}` / `{time}` / `{seq:03}` / `{format}` / `{source}` / `{ext}`，在转换后用真实输出尺寸渲染并在设置页与队列头栏提供实时预览与预设切换。

### Task 1.2-C：用户自定义预设（User Presets）与 `Alt+Q` 悬浮转盘联动
- **目标能力**：
  - 允许用户在 `ParameterConsole` 保存当前格式+参数组合为个人预设（持久化至 `localStorage` / Electron `userData/presets.json`），支持一键应用到同类文件，并在 `QuickOverlay` 悬浮转盘中直接唤起常用预设。

### Task 1.2-D：7-Zip 单二进制解锁 `7z` / `RAR` 解包 & Windows 原生离线中文 OCR
- **目标能力**：
  1. **7z / RAR 解压互转**：参照 `ffmpegLocator.ts` 实现 `7za.exe` 托管检测/按需拉取，扩展 `fileSniffer.ts`（`7z` 魔数 `37 7A BC AF 27 1C`、`RAR` 魔数 `Rar!`）与 `archiveEngine.ts` 支持 `7z/rar -> zip/tar.gz/json`；
  2. **Windows 10/11 原生离线 OCR**（仅 Windows）：通过 PowerShell 调用系统自带 `Windows.Media.Ocr.OcrEngine`（零额外模型体积，支持中英识别），实现图片/扫描 PDF 转 `.txt` / `.md` / `.docx`。

### Task 2.0（后续远期）
- **Watch Folder（监控文件夹自动转换）**（`chokidar` / `fs.watch` + 规则绑定自定义预设）
- **可视化多步转换流水线（Pipeline）**（如 `多图 → 缩放去EXIF → 合并PDF → 压缩`）
- **可选扩展引擎**：自动检测本机 LibreOffice (`soffice --headless`) 解锁 `PPTX / DOC / ODT`，以及 `morpho-cli` 命令行和 macOS/Linux 跨平台适配。

---

## 5. 给手机端 / 云端 AI 助手的开箱续接 Prompt 模板

在手机端开启新会话继续开发时，可直接发送以下指令：

```text
请先阅读仓库根目录的 README.md、docs/HANDOFF.md 和 docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md，了解当前 Morpho v1.2-B 的代码现状与工程安全红线。
现在请按 docs/HANDOFF.md 中的 Task 1.2-C（用户自定义预设 User Presets 与 Alt+Q 悬浮转盘联动）进行完整实现，包含预设持久化、ParameterConsole 保存/应用、QuickOverlay 联动与自动化测试，完成后运行 `pnpm test` 确保全部测试通过并推送验证 GitHub Windows CI。
```
