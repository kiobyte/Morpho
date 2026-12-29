# 商店包的 Blocked executables 排查

[原始报告所在的运行](https://github.com/kiobyte/Mutabo/actions/runs/52101603510)基于 `1614c07`。Windows App Certification Kit（WACK）给出 `Overall: PASS`，其中 `Blocked executables` 子项为 `FAIL`，列出 3 个 API 导入和 39 个字符串。此结果不代表 Partner Center 已通过审核。

按原报告顺序核对 42 项，结论如下。

- 2 项是商店版实际执行的项目代码，已替换。1 项是普通安装版专用的注册表调用，已从商店包隔离。
- 3 项属于依赖自身的真实能力，包括两处 API 导入和一处 Node 默认命令解释器。保留上游组件，检查项目调用是否启用了命令解释器。
- 14 项可从参数、注释、帮助或术语确认是误报。22 项只找到二进制中的短字节序列，按疑似误报记录，无法据此证明运行过对应程序。

[诊断构建的 WACK 日志](https://github.com/kiobyte/Mutabo/actions/runs/52103395724/job/161109364194)在应用代码变更前记录了相同的 42 项，结束清理时被后续运行取消。下表偏移为[追踪脚本](../scripts/trace-store.mjs)在该构建对应文件中找到的示例位置，单位为字节。WACK 本身没有提供偏移，多个候选位置不等同于多次调用。ASAR 中按内部文件名和内容定位。升级依赖后应重新取证，偏移不作为 CI 条件。

| 序号 | 文件 | 命中 | 判断 | 样本偏移 | 证据及处理 |
| ---: | --- | --- | --- | ---: | --- |
| 1 | `libvips-42.dll` | `kernel32.dll!CreateProcessW` | 依赖 | — | sharp 的 Windows libvips 确实导入该 API。导入表无法指明启动目标。保留图像处理库。 |
| 2 | `explorer-menu.dll` | `kernel32.dll!CreateProcessW` | 已修复 | — | 右键菜单原来直接启动 Mutabo.exe。现由 Windows 根据包系列名和应用 ID 激活，继续传递 UTF-16 多选文件清单。 |
| 3 | `Mutabo.exe` | `kernel32.dll!CreateProcessW` | 依赖 | — | Electron 主程序的真实导入。Chromium 的渲染、GPU 等子进程需要进程创建能力。 |
| 4 | `chrome_100_percent.pak` | `CSi` | 字节 | 538017 | Chromium 100% 缩放资源包中的二进制数据。 |
| 5 | `chrome_200_percent.pak` | `ReG` | 字节 | 180553 | Chromium 200% 缩放资源包中的二进制数据。 |
| 6 | `chrome_200_percent.pak` | `CSi` | 字节 | 885169 | 与第 4 行附近字节相同的缩放资源。 |
| 7 | `d3dcompiler_47.dll` | `reg` | 误报 | 3837762 | 着色器诊断消息中的 reg number，指寄存器编号。 |
| 8 | `d3dcompiler_47.dll` | `cmd` | 误报 | 3984952 | 着色器编译器的 cwd、src、pdb、cmd、obj 数据段名称。 |
| 9 | `dxcompiler.dll` | `BasH` | 字节 | 12446374 | DirectX 编译器机器码中的四个字节。 |
| 10 | `dxcompiler.dll` | `Csi` | 字节 | 14148937 | DirectX 编译器的机器码和表数据。 |
| 11 | `dxcompiler.dll` | `reg` | 误报 | 22325323 | 编译器选项名 pix-alloca-reg、fbranch-count-reg 中的寄存器缩写。 |
| 12 | `dxcompiler.dll` | `dnx` | 字节 | 25582812 | DirectX 编译器中与相邻 nx 结尾的值重复排列。 |
| 13 | `icudtl.dat` | `Reg` | 字节 | 828779 | ICU 国际化数据表。 |
| 14 | `Mutabo.exe` | `rEG` | 字节 | 9385402 | Electron 二进制指令附近的混合大小写片段。 |
| 15 | `Mutabo.exe` | `dnX` | 字节 | 43471996 | Electron 二进制指令附近的混合大小写片段。 |
| 16 | `Mutabo.exe` | `CSI` | 字节 | 63370489 | Electron 二进制指令附近的三个字节。 |
| 17 | `Mutabo.exe` | `cmD` | 字节 | 79442705 | Electron 二进制指令附近的混合大小写片段。 |
| 18 | `Mutabo.exe` | `cmd.exe` | 依赖 | 209149477 | 内置 Node 在要求 shell 时使用的 ComSpec 默认值。应用改用直接传参，lint 拦截显式启用 shell 的调用。 |
| 19 | `Mutabo.exe` | `bash` | 误报 | 214760106 | Node 的 --completion-bash 命令行帮助，描述输出补全脚本。 |
| 20 | `Mutabo.exe` | `CDB` | 字节 | 200424226 | Electron 内嵌二进制表中的重复序列。 |
| 21 | `resources.pak` | `CDB` | 字节 | 1290904 | Chromium 资源数据，邻近内容为非文本字节。 |
| 22 | `resources.pak` | `reG` | 字节 | 1315550 | Chromium 资源数据中的混合大小写片段。 |
| 23 | `resources.pak` | `dnX` | 字节 | 2213409 | Chromium 资源数据中的混合大小写片段。 |
| 24 | `resources.pak` | `CSi` | 字节 | 2645507 | Chromium 资源数据中的混合大小写片段。 |
| 25 | `resources.pak` | `cmd` | 字节 | 3038670 | Chromium 资源数据中的三个字节。 |
| 26 | `resources.pak` | `BASh` | 字节 | 4047623 | Chromium 资源数据中的四个字节。 |
| 27 | `resources.pak` | `\rEg` | 字节 | 8100712 | Chromium 二进制资源中的反斜杠和三字母组合。 |
| 28 | `vk_swiftshader.dll` | `reg` | 误报 | 4764552 | SwiftShader 的 reg-exclude 寄存器选项。 |
| 29 | `zh-CN.pak` | `Cmd` | 误报 | 597289 | Chromium 简体中文本地化中的 Cmd、Win 键名。 |
| 30 | `app.asar` | `REG` | 误报 | — | domino、entities、xmldom 的 HTML 实体 REG 对应 U+00AE（®）。 |
| 31 | `app.asar` | `cmd.exe` | 误报 | — | @pdf-lib/fontkit 的 util.inspect 颜色注释，说明蓝色在终端里不可见。 |
| 32 | `app.asar` | `cmd` | 误报 | — | IPC 请求字段、CLI 子命令、变量和库中参数，例如 archiveEngine 为 7-Zip 使用的程序路径。 |
| 33 | `app.asar` | `PowerShell` | 误报 | — | 旧辅助程序注释和 OCR 语言包安装帮助。保留给用户的可选操作说明，实际调用见第 34 行。 |
| 34 | `app.asar` | `powershell.exe` | 已修复 | — | 原有三处调用。选区和识字改用编译好的 C# 辅助程序，FFmpeg ZIP 回退改用 JSZip。 |
| 35 | `app.asar` | `reg.exe` | 已隔离 | — | 普通安装版通过专用助手读写当前用户的菜单项，并回读核对。商店包排除该助手和普通版模块。普通版仍测试添加和移除菜单。 |
| 36 | `app.asar` | `DnX` | 字节 | — | Noto Sans SC 字体分片 114 的 WOFF2 数据。 |
| 37 | `app.asar` | `cSi` | 字节 | — | Noto Sans SC 字体分片 117 的 WOFF2 数据。 |
| 38 | `explorer-helper.ps1` | `cmd` | 误报 | 12529 | 旧脚本读取请求的 cmd 字段。脚本已随第 34 行移除，通信协议保持兼容。 |
| 39 | `index.cjs` | `cmd` | 误报 | 129893 | @embedpdf/pdfium 的 ioctl(stream, cmd, arg) 参数。 |
| 40 | `pdfium.wasm` | `Reg` | 误报 | 2946658 | PDFium 的 PDF 名称表，邻近 Img、BitsPerFlag、Tag。 |
| 41 | `pdfium.wasm` | `CDB` | 字节 | 3463848 | PDFium 的 WebAssembly 数据中的三个字节。 |
| 42 | `libvips-42.dll` | `reg` | 误报 | 15603927 | libunwind 诊断消息 _Unwind_SetGR 中的 reg=%d 寄存器编号。 |

## 如何复查

1. 运行 `pnpm run lint` 检查应用代码的 `child_process` 调用。构建工具和测试驱动运行在开发机或 CI 中，与安装包内的调用区分检查。
2. 在 Windows CI 中执行 `pnpm test`，用同一个 ZIP 解压函数处理校验过的官方 FFmpeg 包，验证辅助程序、快捷键、OCR、普通版菜单和文件清单。另一个任务安装并升级桌面版。
3. 对同一提交运行 [Microsoft Store Package](../.github/workflows/store-windows.yml)。[安装测试](../scripts/test-store-package.mjs)检查真实包内容、快转盘开关、菜单激活与多选、开机启动、OCR、图片和音频转换、卸载后输出文件。
4. 查看原始 `certification-report.xml` 及日志中输出的文件名、字符串、偏移和上下文。WACK 工具出错、总评未通过、其他子项失败、未识别的进程启动导入或新的可执行文件名会使 CI 失败。已知的 `cmd.exe` 命中也要区分 ASAR 中的注释和 JavaScript 字符串。短词仍逐项打印供复核。

追踪脚本只读应用包。检查不依赖固定的命中总数，也不修改依赖二进制或 WACK 报告。

## 审查修复后的判定

[追踪脚本](../scripts/trace-store.mjs)按实际包内路径、报告中的文件名和区分大小写的字符串核对来源。没有 `.exe` 后缀的记录也须匹配，重复、换目录、缺文件、新增进程导入和无法解析的记录均要求复核。对应用脚本还会分析直接启动命令解释器的调用及常量选项。测试覆盖同名替换、常量及编译后的 CommonJS 调用。

`Blocked executables` 仍可能报告上游 Electron、libvips 和资源数据。只有 WACK 正常退出、总评为 `PASS`、其他子项没有失败，且报告将这一项标为可选时，`trace-store.mjs` 复核通过的已知命中才只产生警告。工作流保留原始 XML、安装清单和子项的实际结果。新增违规、复核失败、子项缺失或重复、失败却没有明确的命中记录都会阻止通过。CI 通过不代表已验证 Windows S 模式兼容性。
