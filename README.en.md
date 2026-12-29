<div align="center">

<img src="public/app-icon.png" width="104" alt="Mutabo icon">

# Mutabo

**Convert files on your own computer**

Pictures, video, audio, documents, spreadsheets and archives: 90 formats, 1281 ways to convert.<br>
Nothing is uploaded. No account, no ads.

[![Latest release](https://img.shields.io/github/v/release/kiobyte/Morpho?label=release&color=2f5bff)](https://github.com/kiobyte/Morpho/releases/latest)
[![Platform](https://img.shields.io/badge/Windows-10%20%7C%2011-2f5bff)](#download)
[![Tests](https://github.com/kiobyte/Morpho/actions/workflows/ci-windows.yml/badge.svg?branch=main)](https://github.com/kiobyte/Morpho/actions/workflows/ci-windows.yml)
[![License](https://img.shields.io/badge/license-MIT-2f5bff)](LICENSE)

[简体中文](README.md) | **English**

[Download](#download) • [Features](#features) • [Formats](#supported-formats) • [FAQ](#faq) • [Contributing](#contributing)

<img src="docs/images/en/demo.webp" width="100%" alt="A photo is dropped into Mutabo, WebP is picked with the mouse wheel, and the scales turn over">

</div>

## Features

- **Drop it in and convert**: pick a format with the mouse wheel, the arrow keys, by dragging, or just type its name. For pictures you see roughly how large the result will be before you start.
- **Compare right away**: the original and the result side by side, or only what differs. Listen to sounds in sync, leaf through PDFs, read text and data in two columns.
- **Quick wheel**. Enable it in Settings, select files in File Explorer and press `Alt+Q`. A wheel opens around them; click a format and it is done. Several files at once are fine, even of different kinds.
- **Menu of files**: right-click one or more files in File Explorer and choose "Convert with Mutabo". Only the installed version and the one from the Store have it. With the installed version, click "Show more options" first on Windows 11, and select up to 100 files at once.
- **Pipelines**: put several steps in a row, such as "crop to a square, squeeze to 200 KB, pack as ZIP".
- **Watched folders**: "when a picture appears in this folder, make it a WEBP". New files are converted by themselves, even with the window closed.
- **PDF tools**: merge, split and compress, and read the text of scans offline.
- **Video and audio**: squeeze videos to a size you choose, such as 25 MB, turn and crop them. With both, change the volume, cut out a part, or join several into one.
- **Files with a password**: type it in and PDFs and archives convert like any other. The password is used this once and never saved.
- **Graphics card support**: encode video with NVENC, QSV or AMF, or change only the container without compressing again.
- **Command line**: the same engine for your scripts, see the [command line guide](docs/CLI.md) (in Chinese).

## Screenshots

| Pick a format and see how large it will be | Drag the line to compare |
| :---: | :---: |
| ![Picking a format](docs/images/en/choose.webp) | ![Comparing the result](docs/images/en/compare.webp) |
| **The quick wheel opens around the selected files** | **Pipelines do several steps in one go** |
| ![The quick wheel](docs/images/en/wheel.webp) | ![A pipeline](docs/images/en/pipeline.webp) |
| **Squeeze a video to the size you choose** | **90 formats: click one to see what it can become** |
| ![A video of 25 MB at most](docs/images/en/video.webp) | ![The supported formats](docs/images/en/formats.webp) |

## Download

Get it from the [releases page](https://github.com/kiobyte/Morpho/releases/latest). Windows 10 and 11, 64-bit:

| File | For |
| --- | --- |
| `Mutabo-Setup-…-win-x64.exe` | **Recommended.** Installer, with desktop and Start menu shortcuts |
| `Mutabo-Portable-…-win-x64.exe` | A single file that runs without installing |
| `Mutabo-Portable-…-win-x64.zip` | Unpack and run |

> [!NOTE]
> The installer has no digital signature, so Windows may say "Windows protected your PC" the first time. Click "More info", then "Run anyway". SHA-256 checksums are on the releases page.

The app comes in English and Chinese; you can switch in the settings.

## Quick start

1. Drag files into the window, or press `Ctrl+V` to paste files or text.
2. To check the original, click **Preview** next to its name. Zoom in on a picture, turn the pages of a PDF or read the start of a text file. Press `Esc` to return to your settings.
3. Scroll to pick a format. Adjust quality, size, cropping and names if you like.
4. Press `Ctrl+Enter`. Results are saved next to the original by default, and the original is never changed.

| Shortcut | What it does |
| --- | --- |
| `Alt+Q` | Opens the quick wheel in File Explorer; again or `Esc` closes it |
| `Ctrl+Enter` | Starts converting |
| `Ctrl+K` | Searches formats, pages and actions |
| `Ctrl+V` | Pastes files or text |

## Supported formats

| Kind | Formats | Read only |
| --- | --- | --- |
| Pictures | PNG, JPG, WebP, AVIF, GIF, TIFF, BMP, ICO, SVG, TGA, PPM, QOI, JP2 | HEIF, PSD, camera RAW (CR2, NEF, ARW, DNG and others) |
| Video | MP4, WebM, MKV, MOV, AVI, FLV, APNG, WMV, OGV, M4V, TS, 3GP | MPG, VOB, RMVB, MXF |
| Audio | MP3, WAV, FLAC, AAC, M4A, OGG, OPUS, AIFF, AC3, WMA, MP2, AMR | APE, WV, DSD, CAF, MKA |
| Documents and subtitles | PDF, DOCX, Markdown, HTML, TXT, SRT, WebVTT, ASS | PPTX, DOC, ODT, RTF, EPUB |
| Data and spreadsheets | JSON, YAML, TOML, XML, CSV, TSV, XLSX, NDJSON, INI, .env | |
| Archives | ZIP, TAR, TAR.GZ, GZ, 7Z | RAR, XZ, BZ2, ZST, ISO, CAB |
| Code and encodings | CSS, Base64, hex dump; can also make SQL, TypeScript types, data URIs, checksums and ASCII art | |

An SVG made from a bitmap embeds a PNG and retains its pixel limits. Converting an existing SVG to SVG optimizes it. PDF to DOCX extracts text and loses page layout, pictures and table structure.

Choose the input and output in Formats or run `info --json` to see which programs a route requires.

| Program | Used for | How to get it |
| --- | --- | --- |
| FFmpeg | Video, audio and some picture formats | One click in Mutabo |
| 7-Zip | 7Z, RAR, XZ, BZ2, ISO and CAB, and archives with a password | One click in Mutabo |
| LibreOffice | PPTX, DOC, ODT | [Install it yourself](https://www.libreoffice.org/) |

## Privacy and security

- In Settings, “File information only” removes history previews. You can also pause history for this session. The photo sharing preset exports a JPG without location data.
- Everything is converted on your computer. Mutabo only goes online when you click to install FFmpeg or 7-Zip; their versions are fixed and their SHA-256 is checked.
- Web pages and Markdown are turned into PDF without a network connection and without running their scripts.
- The local interface only answers requests from this computer, from the same origin, with the token of the session. The window runs sandboxed, with a content security policy.
- Paths that lead out of the folder and archive bombs are stopped when unpacking.

See the [privacy policy](PRIVACY.md#mutabo-privacy-policy).

## FAQ

<details>
<summary><b>Is there a version for macOS or Linux?</b></summary>

Only Windows for now. The quick wheel and the installers are made for Windows.

</details>

<details>
<summary><b>Does it change my original files?</b></summary>

No. The result is always a new file. If the name is taken, a number is added; nothing is overwritten.

</details>

<details>
<summary><b>Where are the converted files?</b></summary>

Next to the original by default. When there is no original place, as with pasted text, they go to `Mutabo Output` in your Documents. You can choose another folder in the settings.

</details>

<details>
<summary><b>How do I update?</b></summary>

Download the new installer and run it. It replaces the old version and keeps your presets, pipelines and watch rules. The app used to be called Morpho; updating from a version with that name works the same way.

</details>

<details>
<summary><b>Why is FFmpeg installed separately?</b></summary>

FFmpeg is large and has its own license, so it is not in the installer. The first time you convert video or audio, one click installs it. If you already have it, Mutabo uses that.

</details>

## Run from source

You need Node.js 22 or newer and [pnpm](https://pnpm.io/).

```bash
git clone https://github.com/kiobyte/Morpho.git mutabo
cd mutabo
pnpm install
pnpm run dev
```

| Command | What it does |
| --- | --- |
| `pnpm run dev` | Development mode with live reload |
| `pnpm test` | Code checks, build and all tests |
| `pnpm run dist:installer` | Builds the Windows installer and the portable versions |

Made with Electron, React 19, TypeScript, Vite, Express and WebGL2.

## Contributing

Help is welcome:

- Found a problem or have an idea? Open an [issue](https://github.com/kiobyte/Morpho/issues). The file format and the error message help a lot.
- Want to change the code? Start with [CONTRIBUTING.md](CONTRIBUTING.md) (in Chinese): structure, tests and the few rules to keep.
- If you like Mutabo, a star helps others find it.

## The name

Mutabo is Latin for "I will change". The interface comes from the blue morpho butterfly. Its wings hold no blue pigment: the colour comes from the structure of the scales. The same content in another structure looks like something else. So the window is a wing seen up close: drop a file and its picture is printed on the scales; convert it and the scales turn over in a wave, as far as the conversion has come.

## Acknowledgements

Mutabo is built on many open source projects, among them [Electron](https://www.electronjs.org/), [React](https://react.dev/), [sharp](https://sharp.pixelplumbing.com/), [PDFium](https://pdfium.googlesource.com/pdfium/), [pdf-lib](https://pdf-lib.js.org/), [SheetJS](https://sheetjs.com/), [Motion](https://motion.dev/) and [Phosphor Icons](https://phosphoricons.com/), and it calls [FFmpeg](https://ffmpeg.org/), [7-Zip](https://www.7-zip.org/) and [LibreOffice](https://www.libreoffice.org/). The full list is in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

## License

[MIT](LICENSE) © kiobyte

Third-party components in the installer keep their own licenses. FFmpeg, 7-Zip, LibreOffice, Tesseract, Chrome and Edge are separate programs and are not part of this repository or the installer.
