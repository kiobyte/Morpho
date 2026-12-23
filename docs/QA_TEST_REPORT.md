# Morpho 全流程软件测试报告（QA Test Report）

> **测试基线**：初测 `d63dfbf` → 修复与验证 `195f3b9` → v1.1 扩充验证 `59baf50`  
> **最终质量状态**：**GO（全部 17 项缺陷已修复并通过 20/20 自动化测试 + 6/6 浏览器 E2E 回归复验）**

---

## 1. 测试概览与回归摘要

| 维度 | 初测结果 (`d63dfbf`) | 最终回归状态 (`59baf50`) |
| --- | --- | --- |
| **静态检查与构建 (`typecheck` + `build`)** | PASS（主包 674.63 kB > 500 kB 告警） | **PASS（0 警告，主包拆分为 432.89 kB）** |
| **注册表、转换矩阵与魔数嗅探** | 6 PASS / 3 FAIL | **PASS（含新增纯英文防误判 Base64 验证）** |
| **六大转换引擎矩阵（100+ 真实转换）** | 20 PASS / 6 FAIL | **PASS（含 v1.1 Remux / GPU 探测 / 变速 / ICO / CSV）** |
| **REST API / 并发竞态 / 安全渗透** | 10 PASS / 7 FAIL | **PASS（含 v1.1 Token 鉴权与任务实时取消 499 验证）** |
| **Electron Windows Explorer Bridge** | 3 PASS / 0 FAIL | **PASS（~540–800ms 冷启，18ms 选区探测）** |
| **真实浏览器 E2E 交互验证** | 7 PASS / 3 FAIL（0 Console Error） | **6/6 回归项全部 PASS（0 Console Error，0 HTTP 500）** |
| **正式自动化测试套件 (`pnpm test`)** | 无 | **4 个测试文件 · 20/20 PASS** |

---

## 2. 缺陷追踪表与修复闭环（共 17 项）

| 编号 | 级别 | 缺陷描述 | 根因位置 | 修复方案与回归验证状态 |
| --- | :---: | --- | --- | --- |
| **BUG-001** | **P0** | 所有 `.txt` 文件被 `ascii` (`canInput: false, ext: 'txt'`) 劫持，导致 0 个可用目标格式无法转换 | [`server/registry/formats.ts`](../server/registry/formats.ts)、[`server/registry/fileSniffer.ts`](../server/registry/fileSniffer.ts) | `detectFormatFromFilename` 严格过滤 `canInput === true`，双保险校验 `FORMAT_BY_ID[extGuess]?.canInput` — **✅ 已修复并验证** |
| **BUG-002** | **P0** | 界面转 OPUS 默认传 `sampleRate: 44100`，`libopus` 不支持导致 100% HTTP 500 | [`src/hooks/useConverter.ts`](../src/hooks/useConverter.ts)、[`server/engines/mediaEngine.ts`](../server/engines/mediaEngine.ts)、[`src/components/ParameterConsole.tsx`](../src/components/ParameterConsole.tsx) | 前端 OPUS 默认 `48000 Hz` 且限制选项；后端自动规范至 libopus 合法采样率 — **✅ 已修复并验证** |
| **BUG-003** | **P1 安全** | 无限制 `cors()` + `/api/register-paths` 导致外部恶意网站可跨域读取本机任意文件 | [`server/createApp.ts`](../server/createApp.ts)、[`electron/main.ts`](../electron/main.ts) | 移除通配 `cors()`，建立 Host 白名单 + 跨站 Origin/`Sec-Fetch-Site` 拦截 (403) + Electron 随机 `X-Morpho-Token` 自动注入 (401) — **✅ 已修复并验证** |
| **BUG-004** | **P1 安全** | `POST /api/convert` 未校验 `jobId`，传入 `../escaped` 可路径遍历写文件到父目录 | [`server/engines/router.ts`](../server/engines/router.ts)、[`server/createApp.ts`](../server/createApp.ts) | 正则强校验 `/^[a-zA-Z0-9_-]{4,64}$/` + `path.resolve` 前缀边界检查 — **✅ 已修复并验证** |
| **BUG-005** | **P1 安全** | `/api/preview/*` 缺少 CSP 沙盒，且 Headless Chromium HTML→PDF 执行文档内联 `<script>` | [`server/createApp.ts`](../server/createApp.ts)、[`server/engines/docEngine.ts`](../server/engines/docEngine.ts) | 预览头加 `nosniff` 与 `CSP: sandbox`；PDF 渲染前剥离 `<script>`/事件并注入离线 CSP — **✅ 已修复并验证** |
| **BUG-006** | **P1 并发** | 9 处中间临时文件/目录仅以 `Date.now()` 命名，6 路并发 PNG→BMP 实测 50% 失败 | `imageEngine.ts` / `mediaEngine.ts` / `docEngine.ts` / `archiveEngine.ts` | 全部 9 处统一追加 `nanoid(6)` 随机后缀 — **✅ 已修复并验证** |
| **BUG-007** | **P1** | 以 `P1 `~`P6 ` 开头的普通文档/Markdown 被误判为 Netpbm `PPM` 位图 | [`server/registry/fileSniffer.ts`](../server/registry/fileSniffer.ts) | 严格正则校验 Netpbm 宽高数字头并排除已知文本扩展名 — **✅ 已修复并验证** |
| **BUG-008** | **P1 UI** | 980px 中小窗口下完成态/历史卡片文件名被右侧按钮挤压至 0px；改选目标后未切回单转按钮 | [`src/components/ConvertWorkspace.tsx`](../src/components/ConvertWorkspace.tsx)、[`src/components/HistoryView.tsx`](../src/components/HistoryView.tsx) | 头部启用 `flex-wrap` + `min-w-[240px]` 自适应换行；判断 `!item.paramsDirty` 切换按钮 — **✅ 已修复并验证** |
| **BUG-009** | **P2** | PDF `pageSize` (A4/Letter) 参数在 Chromium 渲染下完全失效，恒为 Letter | [`server/engines/docEngine.ts`](../server/engines/docEngine.ts) | 注入显式 `@page { size: A4/Letter; }`，MuPDF 实测 842pt vs 792pt — **✅ 已修复并验证** |
| **BUG-010** | **P2** | 图像旋转 90°/270° + 百分比缩放误用旋转前宽度（1200×800→50% 误算为 600×900） | [`server/engines/imageEngine.ts`](../server/engines/imageEngine.ts) | 旋转 90°/270° 时交换基准宽高，精确输出 400×600 — **✅ 已修复并验证** |
| **BUG-011** | **P2** | CSS 正则压缩破坏 `calc(100% - 20px + 4px)` 运算符空格并篡改引号内字符串 | [`server/engines/encodeEngine.ts`](../server/engines/encodeEngine.ts) | 重写词法状态机感知 CSS 压缩与美化器，完整保留字符串与 `calc()` 空白 — **✅ 已修复并验证** |
| **BUG-012** | **P2** | Markdown 表格与代码块转 DOCX 退化为原始管道符纯文本段落 | [`server/engines/docEngine.ts`](../server/engines/docEngine.ts) | 改用 `marked.lexer` AST 映射为原生 `docx` Table/Row/Cell 与等宽代码段 — **✅ 已修复并验证** |
| **BUG-013** | **P2 UI** | 历史记录打开音频预览时「实时重编码调谐」按钮可点击但静默无响应 | [`src/components/InspectorDrawer.tsx`](../src/components/InspectorDrawer.tsx)、[`src/components/AudioLab.tsx`](../src/components/AudioLab.tsx) | 透传 `canLiveTune={Boolean(onLiveReconvert)}`，只读历史模式隐藏重编码条 — **✅ 已修复并验证** |
| **BUG-014** | **P3** | 空 ZIP 压缩包转 TAR / TAR.GZ 抛出 `no paths specified to add to archive` | [`server/engines/archiveEngine.ts`](../server/engines/archiveEngine.ts) | 输出合规空 POSIX TAR（1024B 零块，可选 gzip），同时加固绝对路径 Zip Slip — **✅ 已修复并验证** |
| **BUG-015** | **P3** | `hash (CHECKSUM)` 声明 `canOutput: true` 但在 `CONVERSION_MAP` 中不可达 | [`server/registry/formats.ts`](../server/registry/formats.ts)、[`src/components/ConvertWorkspace.tsx`](../src/components/ConvertWorkspace.tsx) | 将 `hash` 正式接入图像开发者编码、归档与编码类别，并修正 `FormatDirectoryView` 引擎文案 — **✅ 已修复并验证** |
| **BUG-016** | **P3** | `AudioContext` 卸载泄漏、临时文件永不清理、隐式同类同步、Web 模式设置页误报警、业务错返回 500、Vite 大包告警 | 多文件（`AudioLab.tsx` / `router.ts` / `useConverter.ts` / `SettingsView.tsx` / `vite.config.ts` / `electron/main.ts`） | 卸载关闭 `AudioContext`、启动清 24h 过期临时文件、`syncSameCategory` 默认 `false`、Web 模式显示“仅桌面客户端可用”、业务错误返回 400、Vite vendor 分包、Electron 拦截外部导航 — **✅ 已修复并验证** |
| **BUG-017** | **P1（回归新发现）** | 无标点且去空格长度为 4 倍数的纯英文 `.txt`（如 `BM25 ranking algorithm overview`）被误判为 `base64` | [`server/registry/formats.ts`](../server/registry/formats.ts) | Base64 内容识别禁止行内空格，要求仅换行折行 + 合法 padding/混合字符集特征 — **✅ 已修复并验证** |

---

## 3. 自动化回归套件清单（`pnpm test`）

| 测试文件 | 覆盖范围 | 当前状态 |
| --- | --- | :---: |
| [`tests/registry-sniffer.test.mjs`](../tests/registry-sniffer.test.mjs) | 68 种格式注册表一致性、全可达性、22 种二进制魔数、伪装扩展名、`.txt`/`P1`/Base64 防误判、文本 AST、Win32 VKey 映射 | **PASS (5/5)** |
| [`tests/engines-matrix.test.mjs`](../tests/engines-matrix.test.mjs) | 8 个内置样本、17 图像+6 反解+旋转缩放、13 视频+APNG+VP9+Remux+GPU 探测回退、12 音频+OPUS 44.1kHz+变速、16 数据+XSS/SQL、MD 表格→DOCX+PDF A4/Letter+字幕、空 ZIP+CSS `calc()` | **PASS (8/8)** |
| [`tests/api-concurrency-security.test.mjs`](../tests/api-concurrency-security.test.mjs) | Token 401 / CORS 403 / 跨站 403、`jobId` 路径遍历 400、Preview CSP + PDF 防脚本、SSE/自动编号/批量 ZIP/链式回投、6 路并发竞态、FFmpeg 信息与实时任务取消 499 | **PASS (6/6)** |
| [`tests/electron-bridge.test.mjs`](../tests/electron-bridge.test.mjs) | WindowsExplorerBridge PowerShell+C# 常驻进程启动、Win32 按键轮询、前景选区探测 | **PASS (1/1)** |
