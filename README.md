# Morpho

在自己的电脑上转换文件：图片、视频、音频、文档、表格、压缩包，74 种格式，1054 条转换路线。文件不上传，没有账号，没有广告。

![开始页：把文件放进来](docs/images/start.webp)

名字来自大蓝闪蝶。它的翅膀没有蓝色素，颜色来自鳞片的结构；同一份内容，换个结构就是另一种样子。所以在 Morpho 里，窗口就是一片放大的翅膀：放进文件，画面印到鳞片上；开始转换，鳞片像波浪一样翻过去，翻到哪里就转换到哪里。

![转换中：鳞片正在翻面，左边已经是新格式](docs/images/converting.webp)

## 下载

到[发布页](https://github.com/kiobyte/morpho/releases/latest)下载，支持 Windows 10 和 11（64 位）：

| 文件 | 适合 |
| --- | --- |
| `Morpho-Setup-…-win-x64.exe` | 安装版，推荐 |
| `Morpho-Portable-…-win-x64.exe` | 单个文件，不用安装，双击就能用 |
| `Morpho-Portable-…-win-x64.zip` | 解压后使用 |

安装包没有数字签名，第一次运行时 Windows 可能提示“Windows 已保护你的电脑”。点“更多信息”，再点“仍要运行”。发布页附有 SHA-256 校验值，可以核对下载的文件。

## 能做什么

- **转换**：把文件拖进来，用滚轮、方向键、拖动或直接打字选格式，按 `Ctrl+Enter` 开始。转图片时，还没开始就能看到大概会变成多大。画质、尺寸、裁剪、命名都在旁边，可以存成预设。
- **看结果**：原图和结果左右对比，也可以只看差别；声音同步盲听；PDF 逐页看；文本和数据双栏对照。
- **流水线**：把几步连起来一次做完，比如“裁成方形，压到 200 KB，打成 ZIP”。
- **监控文件夹**：用一句话设定“当某个文件夹里出现图片，变成 WEBP”，新文件写完就自动转换，关掉窗口也继续。
- **快转盘**：在资源管理器里选中文件，按 `Alt+Q`，转盘围着它们展开，点一个格式就转好，结果放在原文件旁边。可以一次选多个，格式不同也行。按 `Esc`、再按一次 `Alt+Q` 或点别处关闭。
- **命令行**：在脚本里使用同一套引擎，见[命令行说明](docs/CLI.md)。

![选格式：旁边写着大概会变成多大](docs/images/choose.webp)

| 快转盘 | 对比结果 |
| --- | --- |
| ![快转盘围着选中的文件展开](docs/images/wheel.webp) | ![同一张图的 PNG 和 WebP](docs/images/compare.webp) |

![流水线：几步连起来一次做完](docs/images/pipeline.webp)

## 支持的格式

- **图片**：PNG、JPG、WebP、AVIF、GIF、APNG、TIFF、BMP、ICO、SVG、HEIF、TGA、PPM、QOI、JP2。可以限定文件大小、裁剪、缩放、加水印、去掉拍摄信息。
- **视频**：MP4、WebM、MKV、MOV、AVI、FLV、WMV、OGV、M4V、TS、3GP。可以只换外壳不重压，用显卡编码（NVENC、QSV、AMF），截取片段，转成 GIF。
- **音频**：MP3、WAV、FLAC、AAC、M4A、OGG、OPUS、AIFF、AC3、WMA、MP2、AMR。可以拉平响度、变速、截取。
- **文档和字幕**：PDF、DOCX、PPTX、DOC、ODT、RTF、Markdown、HTML、TXT、SRT、WebVTT、ASS。PDF 可以合并、拆分、压缩，扫描件可以离线认字。
- **数据和表格**：JSON、YAML、TOML、XML、CSV、TSV、XLSX、NDJSON、INI、.env，还可以生成 SQL 和 TypeScript 类型。
- **压缩包**：ZIP、TAR、TAR.GZ、GZ、7Z、RAR（只能解开）。
- **代码和编码**：CSS、Base64、Data URI、十六进制、校验值、字符画。

有些格式要用到单独的程序。电脑上没有时，Morpho 会在用到时提示：

| 程序 | 用在哪里 | 怎么装 |
| --- | --- | --- |
| FFmpeg | 视频和音频 | 在 Morpho 里点一下安装 |
| 7-Zip | 7Z 和 RAR | 在 Morpho 里点一下安装 |
| LibreOffice | PPTX、DOC、ODT | 自己安装 |
| Chrome 或 Edge | 网页和 Markdown 转 PDF 时排版更准 | 自己安装，没有也能转 |

## 隐私和安全

- 所有转换都在本机完成。网页和 Markdown 转 PDF 时断开网络，也不运行里面的脚本。
- 只有在你点击安装时才会联网下载 FFmpeg 和 7-Zip，版本固定，并校验 SHA-256。
- 本地接口只接受本机、同源并带有本次会话令牌的请求；窗口启用渲染沙箱和内容安全策略。
- 解压时拦截越界路径和压缩炸弹。

## 从源码运行

需要 Node.js 22 或更新版本，以及 pnpm。

```bash
pnpm install
```

```bash
pnpm run dev
```

项目结构、测试和打包方法见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 反馈

遇到问题或有想法，请到 [Issues](https://github.com/kiobyte/morpho/issues) 告诉我们。

## 许可证

Morpho 以 [MIT 许可证](LICENSE)开源。安装包里的第三方组件各自遵循自己的许可证，清单和全文见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。

FFmpeg、7-Zip、LibreOffice、Tesseract、Chrome 和 Edge 是独立的程序，不包含在本仓库和安装包里，适用它们各自的许可证。
