# Morpho 全景竞品深度对比与产品演进路线图

> **调研基准日期**：`2026-12-23`（数据源自 2025–2026 年官方一手站点、GitHub 仓库、定价页与社区反证检索；严格标注 `[F]` 事实 / `[I]` 推断 / `[O]` 判断 / `[U]` 盲区）

---

## 1. 核心定位与战略结论

`[O]` **Morpho 精准切中了 Windows 桌面端极稀缺的空白生态位**：集成了 **macOS 级现代极简美学（对标 Permute）+ 100% 纯本地零广告（反击格式工厂捆绑与国内商业软件 VIP 套路）+ 毫秒级资源管理器悬浮快转（避开 Win11 右键二级折叠痛点）+ 行业独有的实时视听质检（像素残差热力图 / AudioLab 双轨盲听）+ 开发者结构化数据引擎**。

### 被纠正的 3 个关键认知前提
1. **“纯本地离线已是绝对护城河”** → `[F]` 开源浏览器本地工具 **VERT.sh** 靠 WASM 支持 250+ 格式，**Stirling-PDF** 已推出 Tauri 离线桌面端内置 50+ PDF 工具。但反证显示：`VERT.sh` 公共站点的视频转换因浏览器 WASM 算力限制默认仍传至远端 RTX 4000 服务器（纯本地需自建 Docker `vertd`）。Morpho 的真护城河是 **“零折腾原生大视频高速本地处理 + 深度质检 + 系统快捷触发”**。
2. **“Windows 原生右键菜单比快捷键转盘更顺手”** → `[F]` **File Converter** GitHub Issue 与社区反馈显示：Windows 11 将传统 Shell 扩展折叠进「显示更多选项」二级菜单且偶发消失。Morpho 的 **`Alt+Q` 悬浮径向转盘** 绕过了 Win11 右键顽疾，极具差异化优势。
3. **“全能付费软件没有口碑空间”** → `[F]` **Permute 3/4**（$14.99 买断，仅 macOS）口碑极佳；相反 **Wondershare UniConverter** 与国产 **迅捷/嗨格式** 因“伪免费限前 2-3 页、昂贵订阅、AI 额外收费、捆绑弹窗”口碑崩盘。克制干净的产品品格本身就是增长引擎。

---

## 2. 市面五大阵营 10 款主流竞品全景对比矩阵

| 评测维度 | **Morpho (v1.1)** | **Permute 4 / 3** *(macOS)* | **File Converter** *(Win 开源)* | **Format Factory 格式工厂** | **VERT.sh** *(Web/WASM)* | **Shutter Encoder / HandBrake** | **XnConvert** *(图像专精)* | **Stirling-PDF** *(PDF 专精)* | **CloudConvert / Convertio** *(SaaS)* | **UniConverter / 迅捷·嗨格式** |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **平台** `[F]` | Win (Electron，可扩展跨平台) | 仅 macOS (v4 限 Apple Silicon macOS 26+) | 仅 Windows | 仅 Windows | 浏览器 + Docker `vertd` | Win / macOS / Linux | Win / macOS / Linux | Win / macOS / Linux (Tauri) + Web | 浏览器 + API | Win / macOS |
| **商业模式与口碑** `[F]` | 纯净本地、零广告、零限制 | $14.99 买断 / Setapp，口碑极佳 | GPLv3 免费开源 | 免费，但安装包长期有 PUP 捆绑告警 | AGPL-3.0 开源免费 | 免费开源/捐赠，专业圈口碑极佳 | 个人/教育免费，商用 €15/席 | 开源免费 + 桌面离线 | 免费限 10 次/日，付费 $7~$45/月 | 伪免费限页数/水印，订阅贵差评多 |
| **数据隐私** `[F]` | **100% 本地零上传** | 100% 本地 | 100% 本地 | 100% 本地（注意安装器广告） | 图/音/文 WASM 本地；默认站**视频传远端** | 100% 本地 | 100% 本地 | 100% 本地 | **上传云端** | 本地为主（部分 AI/OCR 云端） |
| **格式覆盖** `[F]` | **68 种** (7 大类，960+ 路径) | 音视频/图像/PDF/SVG | ~40+ 音视频/图/基础文档 | 60+ 音视频/图/文/光盘 | **250+ 格式** | 极全专业音视频编解码 (ProRes/DNxHR) | **500+ 输入 / 70+ 输出** (RAW/PSD/JXL) | 50+ PDF 工具与 Office 互转 | **200~300+ 格式** | 100+ 媒体/文档 + 录屏/AI |
| **运行时自包含** `[F]` | ✅ **v1.1 已支持一键托管下载 FFmpeg** | ✅ 自包含 | ✅ 内置 FFmpeg | ✅ 自包含 | ✅ 浏览器即用（本地视频需 Docker） | ✅ 自包含 | ✅ 自包含 | ✅ 自包含 | ✅ 零安装 | ✅ 自包含 |
| **GPU 硬件加速 & 无损 Remux** `[F]` | ✅ **v1.1 已落地 NVENC/QSV/AMF + Remux + AV1** | ✅ VideoToolbox | ❌ 基础软编 | ✅ 部分 GPU 加速 | ⚠️ 远端 RTX 4000 / WASM 慢 | ✅ **NVENC/QSV/AMF/VT + AV1 + Remux** | N/A | N/A | 云端集群 | ✅ GPU 加速 |
| **PDF 深度操作 & OCR** `[F]` | 基础互转 + 渲染长图；**缺合并/拆分/压缩/OCR** | 图像合 PDF | 图/Office 转 PDF | PDF 合并/拆分/转图 | 仅格式互转 | N/A | 多页图转 PDF | ✅ **合并/拆分/压缩/30+语言 OCR/签名/加密** | ✅ CloudConvert 含 OCR；Convertio 另计费 | ✅ 锁在 VIP 付费墙内 |
| **开发者数据引擎** `[F]` | ✅ **极强** (JSON/YAML/TOML/XML/CSV/XLSX/SQL/TS/CSS/Hash) | ❌ 无 | ❌ 无 | ❌ 无 | ⚠️ 基础有限 | ❌ 无 | ❌ 无 | ❌ 无 | ⚠️ 仅基础表格 | ❌ 无 |
| **系统快捷触发** `[F]` | ✅ **`Alt+Q` 悬浮径向转盘** (绕过 Win11 折叠) | 菜单栏/快捷指令 | ✅ 右键（Win11 二级折叠） | ❌ 仅主窗口 | ❌ 仅网页 | ❌ 仅主窗口 | ❌ 仅主窗口 | ❌ 仅主窗口 | 浏览器插件 | ❌ 主窗口 |
| **实时质检对比** `[F]` | ✅ **行业领先** (像素分割/残差 ×8 MAE + AudioLab 双轨波形/FFT) | 基础预览 | ❌ 无预览 | 简单播放 | ❌ 无对比 | 裁剪预览/波形 | 静态预览 | 缩略图 | ❌ 无对比 | 简单播放 |
| **自动化工作流** `[F]` | ⚠️ 单次队列 + 链式回投 + 历史持久化 | 基础预设 | 自定义预设 XML | 批量队列 | 批量转换 | ✅ 预设 + Watch Folder | ✅ **Watch Folder + 80+ 串联动作 + 批重命名** | ✅ **无代码多步 Pipeline** | ✅ **企业级 API + Webhook** | 批量队列 |

---

## 3. 仍存在的差距清单（v1.2 与 v2.0 重点攻克方向）

1. **PDF 工具箱与离线中文 OCR（最高频刚需）**：
   - 缺失：多 PDF 合并、按页范围拆分、多图合单 PDF、PDF 体积压缩、加解密、离线扫描件 OCR（Windows 10/11 可零体积调用原生 `Windows.Media.Ocr`）。
2. **高频办公/电子书/摄影/归档格式盲区**：
   - 缺失：`7z` / `RAR` 解包（单二进制 `7za.exe` 即可解锁）、`PPTX` / `DOC` / `ODT` / `EPUB`、`JPEG XL (JXL)`、`PSD`、相机 RAW（`DNG/CR3/NEF/ARW`）、HEIC 编码输出。
3. **图像与批处理实用增强**：
   - 缺失：图像「压缩至指定目标大小（如 ≤ 500 KB）」、裁剪/文字水印、批量输出文件名模板（如 `{name}_{width}x{height}_{seq}`）。
4. **自动化留存壁垒**：
   - 缺失：用户自定义预设（同步至 `Alt+Q` 转盘）、Watch Folder 监控文件夹自动转换、多步骤可视化转换流水线、`morpho-cli` 命令行、Win11 现代右键（MSIX）及 macOS/Linux 跨平台支持。

---

## 4. 分阶段演进路线图与当前状态

- **✅ Phase 1（v1.1 · 已完成，Commit `59baf50`）**
  - [x] FFmpeg 自包含三级定位与按需一键自动下载安装
  - [x] GPU 硬件加速（NVENC/QSV/AMF 探测 + CPU 自动回退）与无损直转 Remux (`-c:v copy`) + AV1
  - [x] `ParameterConsole` 全面释放隐藏/新增高级参数 UI（裁剪/抽帧/变速/编码器/底色/ICO 尺寸/CSV 分隔符/PDF 纸张尺寸）
  - [x] 任务实时取消（Abort + Kill 子进程）与历史记录/偏好 `localStorage` 持久化
- **✅ Phase 2（v1.2 · 已全部完成，Task 1.2-A/B/C/D 全量通过 Windows CI）**
  - [x] PDF 实用工具箱（多 PDF 合并 / 按页范围拆分 / 多图合 PDF / PDFium+MozJPEG 压缩，复用 `pdf-lib` + `@embedpdf/pdfium`）
  - [x] 图像目标体积压缩、文字水印/裁剪、批量重命名模板（Task 1.2-B）
  - [x] 用户自定义预设与 `Alt+Q` 悬浮转盘实时联动（Task 1.2-C）
  - [x] `7z` / `RAR` 解包打包（7-Zip 托管）+ Windows 原生离线中文 OCR 与扫描 PDF 自动 OCR（Task 1.2-D）
- **✅ Phase 3（v2.0 Studio · 已在 `feat/v2-next-studio` 分支落地）**
  - [x] Watch Folder 监控文件夹后台静默转换（双次写稳检测、输出隔离防死循环、预设绑定、SSE 实时事件流）
  - [x] 可视化多步流水线（Visual Pipeline Studio：10 类节点、5 套精选模板、动态光流连接线、SSE 实时遥测）
  - [x] 可选 LibreOffice 无头桥接（`PPTX/DOC/ODT`）+ 零依赖原生 RTF 解析器（共 74 种格式）
  - [x] `morpho-cli` 独立命令行工具（支持 `formats / info / convert / pdf` 及 `--json` 机器可读输出）
  - [x] 全球旗舰级触觉交互动效与桌面光学系统（Spring Physics、`layoutId` 共享形变、磁吸拖拽门户、SVG 路径打勾、4×2 对称引擎诊断）
  - [ ] 后续可选扩展：`JXL / RAW / PSD` 解码、Win11 MSIX 现代右键与 macOS/Linux 打包签名

---

## 5. 未覆盖盲区声明
- `[U]` 尚未在同一实机上对 Morpho 与 Shutter Encoder / HandBrake / Format Factory 进行 4GB 4K 视频与 500 张 RAW 图的横向性能与峰值内存基准测试。
- `[U]` 国内商业软件（迅捷/嗨格式等）内购会员实时促销价位于客户端登录后付费墙内，未逐一登录采样。
- `[U]` macOS / Linux 实机兼容性与 Finder 快捷选区桥接尚未实机验证。
