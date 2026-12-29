# 命令行

`mutabo` 命令和桌面应用使用同一套转换引擎，适合放进脚本。它目前随源码提供，安装包里没有。先构建一次：

```bash
pnpm install
```

```bash
pnpm run build
```

之后这样运行：

```bash
node dist-server/cli/mutabo.js convert photo.png -t webp
```

下面把 `node dist-server/cli/mutabo.js` 简写成 `mutabo`。

网页、Markdown 和表格转 PDF 时，命令行会借用电脑上的 Chrome 或 Edge 来排版，没有时只保留文字。桌面应用用自带的内核，不需要它们。

## 命令

| 命令 | 作用 |
| --- | --- |
| `mutabo info <文件>` | 识别文件，列出能转成哪些格式 |
| `mutabo formats [--category <种类>]` | 列出支持的格式 |
| `mutabo convert <文件> -t <格式>` | 转换；也可以只写 `-o 结果.webp`，按扩展名决定格式 |
| `mutabo pdf merge <a.pdf> <b.pdf> … -o <结果.pdf>` | 合并 PDF |
| `mutabo pdf split <文件.pdf> -r <页码>` | 按页码拆分；`-m` 可选 `extract`、`burst`、`ranges` |
| `mutabo pdf compress <文件.pdf>` | 压缩；`-p` 可选 `screen`、`ebook`、`balanced`、`print` |
| `mutabo pdf images <图1> <图2> … -o <结果.pdf>` | 多张图合成一份 PDF |

所有命令都可以加 `--json`，输出便于程序读取的结果。失败时退出码不是 0。

### 查看文件和依赖

从 2.6.1 起，`mutabo info photo.jpg --json` 保留原有字段，并返回以下信息。

| 字段 | 含义 |
| --- | --- |
| `targets` | 按实际识别出的源格式列出的所有目标，包括本机暂缺组件的目标 |
| `tools` | 本机的 `ffmpeg`、`7zip`、`ocr` 和 `libreoffice` 是否可用 |
| `requirements` | 各目标在默认路径下必需的程序。如 `requirements.docx` 对 JPG 输入为 `["ocr"]` |
| `limitations` | 已知的输出限制。位图转 SVG 会嵌入 PNG，PDF 转 DOCX 只保留文字 |

扫描页、密码、可用编码器和语言包仍取决于具体文件和环境。`formats --json` 中的 `canInput` 和 `canOutput` 表示格式读写能力。脚本还应检查实际转换的退出码和返回的 `warnings` 数组，成功的结果也可能缩小尺寸、超过体积目标或丢失音轨。

## 转换选项

| 选项 | 作用 |
| --- | --- |
| `-t, --to <格式>` | 目标格式，例如 `webp`、`mp4`、`pdf` |
| `-o, --out <路径>` | 结果的文件名或文件夹，默认放在原文件旁边 |
| `-q, --quality <1-100>` | 画质，默认 85 |
| `--target-kb <数字>` | 以指定大小（KB）为目标压缩图片或视频，检查结果警告确认是否达标 |
| `--crop <比例>` | 按宽高比裁剪，宽和高都必须大于零，比值范围为 0.1 至 10。例如 `1:1`、`16:9` |
| `--watermark <文字>` | 加文字水印 |
| `--template <模板>` | 命名模板，例如 `"{name}_{width}x{height}"` |
| `--ocr-lang <语言>` | 认字的语言：`auto`、`zh-Hans`、`zh-Hant`、`en`、`ja`、`zh+en` |
| `--remux` | 视频只换外壳，不重新压缩 |
| `--strip-exif` | 去掉照片的拍摄信息 |
| `--csv-block-formulas` | 防止表格软件把单元格当成公式运行 |
| `--force` | 允许覆盖 `-o` 指定的已有文件 |

没写 `-o` 时，同名文件会自动编号。写了 `-o` 且文件已存在时，只有加上 `--force` 才会覆盖指定文件。多张表格等结果如果自动改为 ZIP，已有的同名 ZIP 仍会受到保护。原文件在任何情况下都不会被改动。

只指定 `-o` 且文件名以 `.ts` 结尾时，视频会转为 MPEG-TS，结构化数据会生成 TypeScript 类型。也可以用 `-t mpegts` 或 `-t ts` 明确指定。

## 数据保真

JSON 和 NDJSON 之间转换或重新排版时会保留原始小数和科学计数法的精度。其他格式需要把数字转为浮点数时，请检查结果中的精度提示。

INI 的不同读取程序对换行符的处理不同。Mutabo 把多行值写成一行带双引号的字符串，并在文件首行用注释标明采用 JSON 转义。保留这行注释，转回 JSON 时就能恢复换行。普通 INI 文件中的反斜杠仍按字面读取。

## 例子

压到 200 KB 以内，并裁成方形：

```bash
mutabo convert photo.jpg -t webp --crop 1:1 --target-kb 200
```

取出 PDF 的第 1 到 3 页和第 7 页：

```bash
mutabo pdf split report.pdf -r 1-3,7 -o part.pdf
```
