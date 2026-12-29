<div align="center">

<img src="public/app-icon.png" width="104" alt="Mutabo 图标">

# Mutabo

**在自己的电脑上转换文件**

图片、视频、音频、文档、表格、压缩包，90 种格式，1281 条转换路线。<br>
文件不上传，没有账号，没有广告。

[![最新版本](https://img.shields.io/github/v/release/kiobyte/Morpho?label=%E7%89%88%E6%9C%AC&color=2f5bff)](https://github.com/kiobyte/Morpho/releases/latest)
[![平台](https://img.shields.io/badge/Windows-10%20%7C%2011-2f5bff)](#下载)
[![测试](https://github.com/kiobyte/Morpho/actions/workflows/ci-windows.yml/badge.svg?branch=main)](https://github.com/kiobyte/Morpho/actions/workflows/ci-windows.yml)
[![许可证](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-2f5bff)](LICENSE)

**简体中文** | [English](README.en.md)

[下载](#下载) • [功能](#功能) • [支持的格式](#支持的格式) • [常见问题](#常见问题) • [参与开发](#参与开发)

<img src="docs/images/demo.webp" width="100%" alt="把一张照片拖进 Mutabo，用滚轮选 WebP，鳞片翻过去就转好了">

</div>

## 功能

- **拖进来就能转**：滚轮、方向键、拖动或直接打字选格式。转图片时，还没开始就能看到大概会变成多大。
- **转完马上对比**：原图和结果左右对比，也可以只看差别；声音同步盲听，PDF 逐页看，文本和数据双栏对照。
- **快转盘**。先在设置中开启快转盘，然后在资源管理器里选中文件，按 `Alt+Q`，转盘围着它们展开，点一个格式就转好。可以一次选多个，格式不同也行。
- **右键菜单**：在资源管理器里右键点一个或多个文件，选“用 Mutabo 转换”。安装版和商店版才有。装的是安装版的话，Windows 11 上先点“显示更多选项”，一次最多选 100 个文件。
- **流水线**：把几步连起来一次做完，比如“裁成方形，压到 200 KB，打成 ZIP”。
- **监控文件夹**：设定“这个文件夹里出现图片，就变成 WEBP”，新文件写完自动转换，关掉窗口也继续。
- **PDF 工具**：合并、拆分、压缩，扫描件离线认字。
- **视频和音频**：视频可以压到指定大小（比如 25 MB 以内）、旋转和裁剪画面。两种都能调音量、截取一段，也能把几段合成一段。
- **有密码也能转**：PDF 和压缩包设了密码的，输入密码就行。密码只在这一次使用，不会保存。
- **显卡加速**：视频可以用 NVENC、QSV、AMF 编码，也可以只换外壳不重压。
- **命令行**：在脚本里使用同一套引擎，见[命令行说明](docs/CLI.md)。

## 界面预览

| 选格式，旁边写着大概会变成多大 | 转完拖动分界线对比 |
| :---: | :---: |
| ![选格式](docs/images/choose.webp) | ![对比结果](docs/images/compare.webp) |
| **快转盘，围着选中的文件展开** | **流水线，几步连起来一次做完** |
| ![快转盘](docs/images/wheel.webp) | ![流水线](docs/images/pipeline.webp) |
| **把视频压到指定的大小** | **90 种格式，点一个看能变成什么** |
| ![把视频压到 25 MB 以内](docs/images/video.webp) | ![支持的格式](docs/images/formats.webp) |

## 下载

到[发布页](https://github.com/kiobyte/Morpho/releases/latest)下载，支持 Windows 10 和 11（64 位）：

| 文件 | 适合 |
| --- | --- |
| `Mutabo-Setup-…-win-x64.exe` | **推荐**，安装版，带桌面和开始菜单快捷方式 |
| `Mutabo-Portable-…-win-x64.exe` | 单个文件，不用安装，双击就能用 |
| `Mutabo-Portable-…-win-x64.zip` | 解压后使用 |

> [!NOTE]
> 安装包没有数字签名，第一次运行时 Windows 可能提示“Windows 已保护你的电脑”。点“更多信息”，再点“仍要运行”。发布页附有 SHA-256 校验值，可以核对下载的文件。

## 快速上手

1. 把文件拖进窗口，也可以按 `Ctrl+V` 粘贴文件或文字。
2. 要核对原文件，点文件名旁的「预览」。可以放大图片、逐页看 PDF 或读一段原文。按 `Esc` 回到设置。
3. 滚动滚轮选格式，需要的话调整画质、尺寸、裁剪和命名。
4. 按 `Ctrl+Enter` 开始。结果默认放在原文件旁边，原文件不会改动。

| 快捷键 | 作用 |
| --- | --- |
| `Alt+Q` | 在资源管理器里打开快转盘，再按一次或按 `Esc` 关闭 |
| `Ctrl+Enter` | 开始转换 |
| `Ctrl+K` | 搜索格式、页面和操作 |
| `Ctrl+V` | 粘贴文件或文字 |

## 支持的格式

| 种类 | 格式 | 只能读取 |
| --- | --- | --- |
| 图片 | PNG、JPG、WebP、AVIF、GIF、TIFF、BMP、ICO、SVG、TGA、PPM、QOI、JP2 | HEIF、PSD、相机原片（CR2、NEF、ARW、DNG 等） |
| 视频 | MP4、WebM、MKV、MOV、AVI、FLV、APNG、WMV、OGV、M4V、TS、3GP | MPG、VOB、RMVB、MXF |
| 音频 | MP3、WAV、FLAC、AAC、M4A、OGG、OPUS、AIFF、AC3、WMA、MP2、AMR | APE、WV、DSD、CAF、MKA |
| 文档和字幕 | PDF、DOCX、Markdown、HTML、TXT、SRT、WebVTT、ASS | PPTX、DOC、ODT、RTF、EPUB |
| 数据和表格 | JSON、YAML、TOML、XML、CSV、TSV、XLSX、NDJSON、INI、.env | |
| 压缩包 | ZIP、TAR、TAR.GZ、GZ、7Z | RAR、XZ、BZ2、ZST、ISO、CAB |
| 代码和编码 | CSS、Base64、十六进制，还能生成 SQL、TypeScript 类型、Data URI、校验值和字符画 | |

位图转 SVG 会嵌入 PNG，放大仍受像素限制。已有的 SVG 转 SVG 会优化原图。PDF 转 DOCX 提取文字，无法重建原来的版式、图片和表格结构。

在“格式”里选择来源和目标，可以查看该转换需要的程序。命令行的 `info --json` 也能查看。

| 程序 | 用在哪里 | 怎么装 |
| --- | --- | --- |
| FFmpeg | 视频、音频及部分图片格式 | 在 Mutabo 里点一下安装 |
| 7-Zip | 7Z、RAR、XZ、BZ2、ISO、CAB，以及有密码的压缩包 | 在 Mutabo 里点一下安装 |
| LibreOffice | PPTX、DOC、ODT | [自己安装](https://www.libreoffice.org/) |

## 隐私和安全

- 设置中的“仅保存文件信息”会清除历史摘要，“本次不记录”可暂停新增转换记录。分享照片时可用去掉定位的 JPG 预设。
- 所有转换都在本机完成。只有你点击安装 FFmpeg 或 7-Zip 时才会联网，版本固定，并校验 SHA-256。
- 网页和 Markdown 转 PDF 时断开网络，也不运行里面的脚本。
- 本地接口只接受本机、同源并带有本次会话令牌的请求；窗口启用渲染沙箱和内容安全策略。
- 解压时拦截越界路径和压缩炸弹。

完整说明见[隐私政策](PRIVACY.md)。

## 常见问题

<details>
<summary><b>有 macOS 或 Linux 版吗？</b></summary>

目前只有 Windows 版。快转盘和安装包都是为 Windows 做的。

</details>

<details>
<summary><b>会改动我的原文件吗？</b></summary>

不会。结果总是新文件，遇到同名会自动编号，不会覆盖已有的文件。

</details>

<details>
<summary><b>转好的文件在哪里？</b></summary>

默认在原文件旁边。找不到原来的位置时（比如粘贴的文字），放在“文档”里的 `Mutabo Output`。可以在设置里改成别的文件夹。

</details>

<details>
<summary><b>怎么升级？</b></summary>

下载新的安装包直接安装，会替换旧版本，预设、流水线和监控规则都会保留。软件原来叫 Morpho，从旧名字的版本升级也一样。

</details>

<details>
<summary><b>为什么视频和音频要另外安装 FFmpeg？</b></summary>

FFmpeg 体积大，也有自己的许可证，所以不放在安装包里。第一次转视频或音频时点一下就能装好，电脑上已经有的话会直接使用。

</details>

## 从源码运行

需要 Node.js 22 或更新版本，以及 [pnpm](https://pnpm.io/zh/)。

```bash
git clone https://github.com/kiobyte/Morpho.git mutabo
cd mutabo
pnpm install
pnpm run dev
```

| 命令 | 作用 |
| --- | --- |
| `pnpm run dev` | 开发模式，改动即时生效 |
| `pnpm test` | 代码检查、构建和全部测试 |
| `pnpm run dist:installer` | 打包 Windows 安装版和便携版 |

技术栈：Electron、React 19、TypeScript、Vite、Express、WebGL2。

## 参与开发

欢迎一起改进：

- 遇到问题或有想法，到 [Issues](https://github.com/kiobyte/Morpho/issues) 告诉我们，附上文件格式和出错提示会更快解决。
- 想改代码，先看 [CONTRIBUTING.md](CONTRIBUTING.md)，里面有项目结构、测试方法和要守住的几点。
- 觉得好用，点一个 Star，让更多人看到。

## 名字的由来

Mutabo 是拉丁语，意思是“我会改变”。界面取自大蓝闪蝶：它的翅膀没有蓝色素，颜色来自鳞片的结构；同一份内容，换个结构就是另一种样子。所以窗口就是一片放大的翅膀：放进文件，画面印到鳞片上；开始转换，鳞片像波浪一样翻过去，翻到哪里就转换到哪里。

## 致谢

Mutabo 建立在许多开源项目之上，包括 [Electron](https://www.electronjs.org/)、[React](https://react.dev/)、[sharp](https://sharp.pixelplumbing.com/)、[PDFium](https://pdfium.googlesource.com/pdfium/)、[pdf-lib](https://pdf-lib.js.org/)、[SheetJS](https://sheetjs.com/)、[Motion](https://motion.dev/) 和 [Phosphor Icons](https://phosphoricons.com/)，并调用 [FFmpeg](https://ffmpeg.org/)、[7-Zip](https://www.7-zip.org/) 和 [LibreOffice](https://www.libreoffice.org/)。完整清单见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。

## 许可证

[MIT](LICENSE) © kiobyte

安装包里的第三方组件各自遵循自己的许可证。FFmpeg、7-Zip、LibreOffice、Tesseract、Chrome 和 Edge 是独立的程序，不包含在本仓库和安装包里。
