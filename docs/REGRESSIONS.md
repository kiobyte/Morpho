# 历史故障与 CI 防护

从初版到 `3aa2701` 的 97 次提交中，按下列口径整理出 **231 项**历史故障。原有检查对应 157 项，第一轮加强 55 项，合计 212 项（91.8%）。第二轮在 2.6.0 的代码上为余下的 **19 项**增加检查。表中全部 231 项现在都有对应的防护证据，统计范围沿用第一轮。

## 怎样读这份清单

- 查阅所有可见提交的说明、相关改动和测试，包括功能、性能、打包和文档提交。初版缺陷编号来自 `git show 5a971b3^:docs/QA_TEST_REPORT.md`。可用 `git log --reverse --format="%h %s%n%b" 3aa2701` 复查。没有可供核对的独立工单清单。
- 按可观察的故障计数。同一症状的多种输入、多个修复提交和多条断言合并为一行。一个提交若修复多个能独立复现的问题，则分行记录。例如 BUG-016 合并了六种不同问题。纯新增能力、单纯的设计调整、临时验证工作流和版本更新不计入。已移除界面的已知故障仍然计入。
- **已有**表示原 CI 有针对该故障的断言。**加强**与**第二轮**分别标出两次补充的测试、必要环境或更严格的断言。有些问题已有部分覆盖。界面替换后以当前对应操作的结果为准。
- 覆盖判断要求能说出恢复旧行为后会失败的检查。常规的编译成功、跑过某个函数或存在同名测试均不单独计分。表中证据链接指向测试文件或 CI 入口，按该行描述的行为核对断言。静态配置、模拟进程和真实环境的检查能力有区别，例如版本化下载地址和本地镜像回退测试不能保证上游一直在线。
- 比例是对这批历史问题的回顾估计。只对下方列出的样本做了旧代码回放。没有逐条在原始环境运行 231 次，也不能据此预测将来的故障率。代码演进后如删除某项检查，应核实替代断言并更新本表。

## 复核办法

[主 CI](../.github/workflows/ci-windows.yml) 在 Windows 运行 `pnpm test`，按顺序执行 lint、类型检查、构建和全部测试。Linux 安装外部工具，运行 `pnpm exec tsc -p tsconfig.server.json` 和 `pnpm run test:integrations`。该组内的失败、跳过和待办都会使任务失败。[商店 CI](../.github/workflows/store-windows.yml) 在相关文件变更时构建、安装并启动应用。

审查补充了[清单归属和菜单设置](../tests/explorer-menu.test.mjs)、[标签页切换](../tests/helpers/explorer-selection.cs)、[列目录、验证与进程退出](../tests/archive-lifecycle.test.mjs)、[密码复用和明文副本](../tests/locked-files.test.mjs)及[安装包和认证结果](../tests/store-package.test.mjs)的失败用例。下表保留历史条目的统计口径。Windows 真实安装、注册表及证书操作仅在一次性托管账户上运行。

[共享编译配置](../tsconfig.base.json) 统一了界面、服务端、CLI 和 Electron 的检查。[格式表](../server/registry/formats.ts) 在编译时推导输入和输出类型，新增输入必须声明默认目标。运行时测试再逐个检查扩展名、别名和转换路径。[lint](../scripts/lint.mjs) 针对无扩展名模块冲突、直接在路径参数中使用时间戳、pnpm 配置和 README 链接。路径规则识别直接调用，跨变量和跨函数的数据流仍需并发测试。

在独立目录中保留现在的检查，替换下列旧版本文件，得到以下结果。

| 历史样本 | 观察到的失败 |
| --- | --- |
| `ec69e85` 的源文件 | 路径规则报告 10 处，含报告中的 9 处和链式转换的 1 处 |
| `9a35095^` 的模块列表 | 报告同目录下的 `Stage.tsx` 和 `stage.ts` |
| `12b8f17^` 的工作区配置和 `ef04c2c^` 的两个 README | 拒绝 pnpm 占位值，分别找出 5 个越出根目录的链接目标 |
| `3aa2701` 的 `router.ts` | 固定时钟同时回投同一结果 6 次，只生成 1 个独立路径 |
| `b17f9be^` 的 `useConverter.ts` | 默认 PDF 拆分为 extract，排队任务仍选 WebP，历史只剩 200 条 |
| `3aa2701^` 的 `watchFolderEngine.ts` | 高频轮询 15 秒后仍没有结果 |
| 调整分包前的生产构建 | 主 JS 文件约 630 kB，调整后约 418 kB |

另在副本中把只写的 ASCII 加入输入表、把只读的 HEIF 设为输出，TypeScript 均报错。向专项测试组注入一次跳过后，进程按预期以 1 退出。

下列各节的每一行算一项。可以在仓库根目录用这条命令重算各类数量。

```sh
awk -F ' *[|] *' '$4 ~ /^(已有|加强|第二轮)$/ {count[$4]++} END {for (k in count) print k, count[k]}' docs/REGRESSIONS.md
```

## 初版 QA 和构建

| 提交 | 故障 | 防护 | 证据或缺口 |
| --- | --- | --- | --- |
| `d5cc100` | 001 文本扩展名被只写格式抢占，TXT 没有输出选项 | 已有 | [registry-sniffer](../tests/registry-sniffer.test.mjs) |
| `d5cc100` | 002 界面选择 Opus 传 44.1 kHz，后端编码失败 | 加强 | [list-settings](../tests/list-settings.test.mjs)、[engines-matrix](../tests/engines-matrix.test.mjs) |
| `d5cc100` | 003 跨站请求可以读本机路径 | 已有 | [api-concurrency-security](../tests/api-concurrency-security.test.mjs) |
| `d5cc100` | 004 非法 jobId 能写出任务目录 | 已有 | [api-concurrency-security](../tests/api-concurrency-security.test.mjs) |
| `d5cc100` | 005 预览未隔离，HTML 打印时执行脚本 | 已有 | [api-concurrency-security](../tests/api-concurrency-security.test.mjs)、[document-printer](../tests/document-printer.test.mjs) |
| `d5cc100` | 006 同毫秒转换共用临时路径（含后续链式回投和下载暂存的同类风险） | 加强 | [lint](../scripts/lint.mjs)、[api-concurrency-security](../tests/api-concurrency-security.test.mjs) |
| `d5cc100` | 007 P1 开头的普通文本被当作位图 | 已有 | [registry-sniffer](../tests/registry-sniffer.test.mjs) |
| `d5cc100` | 008 窄窗口文件名被挤掉，切换目标后按钮未复位 | 第二轮 | [窄窗口](../tests/helpers/interface.cjs)检查完成态和历史文件名宽度，JPG 转完再改选 WEBP 并转换 |
| `d5cc100` | 009 选 A4 实际输出 Letter | 已有 | [engines-matrix](../tests/engines-matrix.test.mjs) |
| `d5cc100` | 010 旋转后百分比缩放仍按原宽高计算 | 已有 | [engines-matrix](../tests/engines-matrix.test.mjs) |
| `d5cc100` | 011 CSS 压缩破坏运算符空格和字符串 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `d5cc100` | 012 Markdown 表格和代码在 Word 中丢失结构 | 已有 | [documents](../tests/documents.test.mjs)、[engines-matrix](../tests/engines-matrix.test.mjs) |
| `d5cc100` | 013 历史预览中的音频调谐按钮无响应 | 第二轮 | [历史音频](../tests/helpers/interface.cjs)点击音量拉平后验证提交参数和新任务的音频输出，再清空队列，确认只读预览隐藏开关且可切换音轨、频谱 |
| `d5cc100` | 014 空 ZIP 无法转成 TAR | 已有 | [engines-matrix](../tests/engines-matrix.test.mjs) |
| `d5cc100` | 015 声明可输出的校验和格式没有可达路径 | 已有 | [registry-sniffer](../tests/registry-sniffer.test.mjs) |
| `d5cc100` | 016 音频组件卸载未释放 AudioContext | 第二轮 | [历史音频](../tests/helpers/interface.cjs)在两次关闭预览后检查所有解码上下文的真实状态 |
| `d5cc100` | 016 临时文件永久残留（另见 c1281bc 的保存后清理） | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `d5cc100` | 016 单个文件的参数意外同步给同类文件 | 加强 | [queue](../tests/queue.test.mjs) |
| `d5cc100` | 016 Web 模式设置页误报 | 第二轮 | [Web 设置](../tests/helpers/interface.cjs)在无预加载脚本的 Chromium 窗口验证停用的开关和缺席的快捷键警告 |
| `d5cc100` | 016 无效转换请求被当作内部错误 | 已有 | [api-concurrency-security](../tests/api-concurrency-security.test.mjs) |
| `d5cc100` | 016 生产 JS 分块超过 Vite 默认 500 kB 警告线 | 加强 | [store-package](../tests/store-package.test.mjs) |
| `d5cc100` | 017 英文短句被误识别成 Base64 | 已有 | [registry-sniffer](../tests/registry-sniffer.test.mjs) |
| `12b8f17` | pnpm 构建许可留有非布尔占位值 | 加强 | [lint](../scripts/lint.mjs) |
| `94ede6d` | Windows 上 libvips 保留句柄，转换后不能移动或删除源文件 | 加强 | [images-media](../tests/images-media.test.mjs) |
| `ade3a28` | 便携版解包过慢或主窗口不显示（检查 ASAR 配置和窗口可见性） | 加强 | [store-package](../tests/store-package.test.mjs)、[desktop](../tests/desktop.test.mjs) |
| `9074af0` | 引入项目许可策略禁止的 AGPL 依赖 | 加强 | [许可证](../scripts/generate-third-party-notices.mjs) |
| `ef04c2c` | README 中指向仓库外的相对链接在其他分支失效 | 加强 | [lint](../scripts/lint.mjs) |
| `9a35095` | Windows 上 Stage.tsx 与 stage.ts 的无扩展名导入冲突 | 加强 | [lint](../scripts/lint.mjs) |

## 平台工具、接口和文件安全

| 提交 | 故障 | 防护 | 证据或缺口 |
| --- | --- | --- | --- |
| `9a6cf8f` | Windows 调用 soffice.exe 无法取得探测结果 | 加强 | [startup-programs](../tests/startup-programs.test.mjs) |
| `9a6cf8f` | 探测缓存了缺失状态，安装后仍不可用 | 已有 | [startup-programs](../tests/startup-programs.test.mjs) |
| `9a6cf8f` | 取消 Office 时只停止启动器，未请求停止整个 Windows 进程树 | 加强 | [startup-programs](../tests/startup-programs.test.mjs) |
| `9a6cf8f` | 已有完整 7-Zip 时仍优先选择不支持 RAR 的 7za | 加强 | [startup-programs](../tests/startup-programs.test.mjs) |
| `9a6cf8f` | CLI 同名文件、输入文件和 PDF 合并输出被静默覆盖 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `da3d054` | 无版本 7zr 镜像随上游更新导致摘要失效 | 加强 | [security](../tests/security.test.mjs) |
| `6c24cd7` | 拼错参数、非法范围和额外输入被忽略 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `ac914a8` | 有安全公告的图像、归档和 HTML 依赖进入发行版 | 第二轮 | [主 CI](../.github/workflows/ci-windows.yml) 和 [发布](../.github/workflows/release-windows.yml) 运行 `pnpm audit --prod`，依赖公告数据库已收录的漏洞可阻止通过 |
| `292b95d` | 打印文档能联网、访问其他文件或执行代码 | 已有 | [security](../tests/security.test.mjs)、[document-printer](../tests/document-printer.test.mjs) |
| `292b95d` | 页面清理误删普通文本 | 已有 | [security](../tests/security.test.mjs) |
| `292b95d` | 从 Markdown 导出的网页允许执行脚本 | 已有 | [security](../tests/security.test.mjs) |
| `292b95d` | 图片路径可以指向网络共享 | 已有 | [security](../tests/security.test.mjs) |
| `82c7640` | 非应用来源或子框架可调用桌面桥 | 已有 | [security](../tests/security.test.mjs) |
| `82c7640` | 渲染进程缺少沙盒或内容策略 | 加强 | [desktop](../tests/desktop.test.mjs)、[security](../tests/security.test.mjs) |
| `82c7640` | 打开文件夹接口能启动程序 | 已有 | [security](../tests/security.test.mjs) |
| `82c7640` | FFmpeg 下载未固定版本或未校验内容，首个镜像失败不能回退 | 加强 | [security](../tests/security.test.mjs) |
| `82c7640` | 错误响应返回堆栈、路径或非 JSON | 已有 | [security](../tests/security.test.mjs) |
| `82c7640` | CSV 公式单元格缺少提醒和安全导出选项 | 已有 | [security](../tests/security.test.mjs) |
| `e7ce642` | SheetJS 读取工作簿时污染内建对象 | 已有 | [security](../tests/security.test.mjs) |
| `c1281bc` | 同时保存的同名结果互相覆盖 | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `c1281bc` | 保存目录不可用时没有报告实际位置 | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `c1281bc` | 损坏或有无法识别条目的设置文件被直接覆盖 | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `c1281bc` | 一次写入失败阻塞后续保存 | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `c1281bc` | 打开的事件流导致服务器无法关闭 | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `4dffe50` | 设置文件被临时占用时保存失败 | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `71d66be` | 大小写不同的 API 路径绕过令牌校验 | 已有 | [api-concurrency-security](../tests/api-concurrency-security.test.mjs) |
| `71d66be` | 损坏的 FFmpeg 没有可操作的错误 | 已有 | [missing-tool](../tests/missing-tool.test.mjs) |
| `71d66be` | 外部媒体探测挂起时添加文件一直等待 | 加强 | [startup-programs](../tests/startup-programs.test.mjs) |
| `71d66be` | 保存失败的流水线或预设看起来已经保存 | 加强 | [queue](../tests/queue.test.mjs)、[files-and-settings](../tests/files-and-settings.test.mjs) |
| `71d66be` | 配置目录无法写入时启动静默失败 | 第二轮 | [启动诊断](../tests/desktop.test.mjs)模拟拿不到实例锁，让真实写入失败，核对错误对话框、路径和退出码 |
| `71d66be` | 中断 CLI 后临时文件或 FFmpeg 子进程残留 | 加强 | [watch-pipeline-cli](../tests/watch-pipeline-cli.test.mjs) |

## 数据、文本和格式识别

| 提交 | 故障 | 防护 | 证据或缺口 |
| --- | --- | --- | --- |
| `a7e3e41` | CSV、TSV 和 XML 的前导零、长编号或整列类型损坏 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `a7e3e41` | Excel 导出金额的数字类型或显示精度丢失 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `a7e3e41` | GBK、UTF-16、BOM 和西文文本在转换或预览时乱码 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `a7e3e41` | ZIP 中的中文文件名乱码 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `a7e3e41` | RTF 代码页、Unicode 回退和结构丢失 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `54b678f` | 只导出首个工作表或静默遗漏隐藏表 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `54b678f` | Excel 日期、时间导出成数字，排序破坏 YAML 和 TOML 日期 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `54b678f` | 旧 Excel 升级丢失工作表或数字格式 | 加强 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `54b678f` | XML 格式化丢失内容或生成非法标签 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `54b678f` | 混有空值和普通值的记录列表无法导出 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `54b678f` | ENV 非拉丁键或重名键被丢弃 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `54b678f` | SQL 未转义名称或按首行推断整列类型 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `54b678f` | CSV 缺失后续行才出现的列 | 加强 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `e7ce642` | 日期格式列里的文本、空白和无效日期被篡改 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `e7ce642` | Excel 95 中文代码页读取错误 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `651d78f` | 识别 ZIP 和 GZIP 时整包读入内存 | 加强 | [registry-sniffer](../tests/registry-sniffer.test.mjs) |
| `651d78f` | 仅凭扩展名误认内容，老式 Office 复合文件识别错误 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `651d78f` | 不支持的二进制文件被猜成文本或 DOC，混合上传丢失有效文件 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `651d78f` | 命名模板破坏原名、版本号或生成 Windows 保留名 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `2e84149` | 大整数在转换时失去精度 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `2e84149` | 多文档 YAML、重复 INI 段、带引号变量丢失 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `2e84149` | 类型生成只看部分样本或重复命名 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `2e84149` | 错误的十六进制或 Base64 被静默解码 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `4dffe50` | ID3 开头的文本被误报为 MP3 | 已有 | [registry-sniffer](../tests/registry-sniffer.test.mjs) |
| `fa69d68` | 截断的 XML 被接受，解析错误未指出位置 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 名为 constructor 的列使 XML 写入卡住 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 年份列重排、表标题误作表头或无标题列被改名 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | XML 重复记录没有逐条输出 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 磁盘和编码器故障显示底层报错 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |

## 文档、图像和媒体

| 提交 | 故障 | 防护 | 证据或缺口 |
| --- | --- | --- | --- |
| `9074af0` | 未嵌入字体的中日韩 PDF 显示缺字 | 第二轮 | [PDF](../tests/documents.test.mjs)生成三种不嵌入字体的文本，检查渲染像素和不同字形的差异 |
| `9074af0` | 有权限限制的 PDF 编辑后变成空白页 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `9074af0` | 有密码的 PDF 输出空结果或错误不明 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `9074af0` | PDF 转图片到第八页就终止 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `f4b71fe` | 压缩 PDF 使文字不可选或文件反而变大 | 已有 | [documents](../tests/documents.test.mjs)、[pdf-toolbox](../tests/pdf-toolbox.test.mjs) |
| `f4b71fe` | 合并拆分时丢失表单，多个文件的同名字段相互干扰 | 已有 | [documents](../tests/documents.test.mjs) |
| `f4b71fe` | 复制后链接指向错误页面或把未选择的页一起带入 | 加强 | [documents](../tests/documents.test.mjs) |
| `bec8f5e` | Markdown 中的图片、链接、嵌套列表转 Word 时丢失 | 已有 | [documents](../tests/documents.test.mjs) |
| `bec8f5e` | HTML 表格转 Markdown 和纯文本时列混在一起 | 已有 | [documents](../tests/documents.test.mjs) |
| `bec8f5e` | 纯文本转 Word 时被按 Markdown 解读 | 已有 | [documents](../tests/documents.test.mjs) |
| `bec8f5e` | Office 转换丢失标题和表格，未装 LibreOffice 时 CI 跳过 | 加强 | [documents](../tests/documents.test.mjs)、[data-fidelity](../tests/data-fidelity.test.mjs) |
| `bec8f5e` | 字幕时间省略小时、带说话人或设置时解析失败且不提示 | 已有 | [documents](../tests/documents.test.mjs) |
| `88bbfcf` | 逐页拆分时重复复制整份表单 | 已有 | [pdf-toolbox](../tests/pdf-toolbox.test.mjs) |
| `88bbfcf` | 大型拆分操作无法及时取消 | 已有 | [pdf-toolbox](../tests/pdf-toolbox.test.mjs) |
| `3f1ee61` | 桌面打印反复启动外部浏览器，崩溃后未正确回退 | 已有 | [document-printer](../tests/document-printer.test.mjs) |
| `1478f40` | 超长表格一次排版耗尽内存或分块漏行 | 已有 | [document-layout](../tests/document-layout.test.mjs) |
| `1478f40` | 停止打印后表格或页面仍在运行 | 已有 | [document-layout](../tests/document-layout.test.mjs)、[document-printer](../tests/document-printer.test.mjs) |
| `1478f40` | 宽表、长行或长网址被纸张裁掉 | 已有 | [document-printer](../tests/document-printer.test.mjs) |
| `1478f40` | Word 图片尺寸不对，相邻图片和样式表未带入 | 已有 | [document-layout](../tests/document-layout.test.mjs) |
| `1478f40` | 打印网页丢失原样式或 Markdown 丢正文 | 已有 | [document-layout](../tests/document-layout.test.mjs) |
| `1478f40` | Word 转 PDF 未使用已装的 LibreOffice，缺失时未提示损失 | 加强 | [data-fidelity](../tests/data-fidelity.test.mjs)、[document-layout](../tests/document-layout.test.mjs) |
| `1478f40` | Excel 打印数字格式错误或公式没有计算结果却未提示 | 已有 | [document-layout](../tests/document-layout.test.mjs) |
| `1478f40` | 内存不足仍重复尝试打印 | 已有 | [document-printer](../tests/document-printer.test.mjs) |
| `fa69d68` | 合并 PDF 丢失书签 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `a7e3e41` | PNG 被自动降到 256 色，目标大小已满足时仍丢色 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `39d7d06` | 编辑动画后丢帧、乱序或时长不对 | 已有 | [images-media](../tests/images-media.test.mjs) |
| `39d7d06` | 手机照片先处理后校正方向，几何结果错误 | 已有 | [images-media](../tests/images-media.test.mjs) |
| `39d7d06` | 多页 TIFF 被静默截到第一页 | 已有 | [images-media](../tests/images-media.test.mjs) |
| `39d7d06` | JPEG 嵌入 PDF 时无谓重编码或变成大 PNG | 已有 | [images-media](../tests/images-media.test.mjs) |
| `39d7d06` | 深色水印不可读，透明区域的字符画填色错误 | 已有 | [images-media](../tests/images-media.test.mjs) |
| `39d7d06` | 为达到体积目标降低尺寸却没有提示 | 加强 | [image-pro-naming](../tests/image-pro-naming.test.mjs) |
| `5e7b26d` | 长时间图片编码取消后仍生成结果 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `5e7b26d` | SVG 声明尺寸或打印到 PDF 的物理尺寸错误 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `5e7b26d` | PNG 和 TIFF 的 16 位通道被降为 8 位 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `fa69d68` | 截断的 JPEG 仍能被写入 PDF | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 透明图片转不含透明度的 BMP、PPM 时背景错误 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 很小的图片无法写成 JP2 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `3cda93e` | MOV 和 M4V 提供不支持的编码选项 | 加强 | [list-settings](../tests/list-settings.test.mjs)、[images-media](../tests/images-media.test.mjs) |
| `3cda93e` | 码率和采样率超出编码器限制 | 已有 | [images-media](../tests/images-media.test.mjs) |
| `3cda93e` | 换容器丢音轨或字幕，已有兼容音轨被重复转码 | 已有 | [images-media](../tests/images-media.test.mjs) |
| `3cda93e` | 重新编码后缺失附加音轨或文本字幕 | 加强 | [images-media](../tests/images-media.test.mjs) |
| `3cda93e` | HEVC 缺少 Apple 播放器需要的 hvc1 标识 | 已有 | [images-media](../tests/images-media.test.mjs) |
| `3cda93e` | 5.1 声道转 Opus、WMA 或 MP2 失败 | 加强 | [images-media](../tests/images-media.test.mjs) |
| `e58a139` | 缺少 Vorbis 的 FFmpeg 环境误报测试失败 | 第二轮 | [精简编码器测试](../scripts/test-without-vorbis.sh)过滤能力列表并拒绝 libvorbis，仍要求实际转换 MP3 和 Opus。Windows 要求完整编码器集 |
| `651d78f` | 无损音频位深、封面或曲目信息丢失 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `651d78f` | 截帧不遵守大小设置，裁剪可以超过终点 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `fa69d68` | 低采样率和 7.1 声道无法转 OGG | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 响度均衡改变采样率 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 录音缺段未警告 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `fa69d68` | 竖拍视频转码方向错误 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |

## 压缩包和文字识别

| 提交 | 故障 | 防护 | 证据或缺口 |
| --- | --- | --- | --- |
| `d8f8254` | 符号链接导致整包失败，特殊首字符文件夹无法打包 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `d8f8254` | 打包时文件列表超过命令行长度限制 | 第二轮 | [归档](../tests/tables-archives-ocr.test.mjs)把 420 个长文件名重新打包成 7z，逐一比对成员，并用 7-Zip 实读 1,800 个中文文件名 |
| `d8f8254` | 解压量失控耗尽磁盘或内存 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `d8f8254` | 空目录消失或 7Z 目录被标记为文件（含 6da6673） | 加强 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `ac914a8` | TAR 条目经链接越出目标，硬链接未计入解压量 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `ac914a8` | 损坏的 TAR 仍报告成功 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `5e7b26d` | 归档往返丢失修改时间、权限或 GZIP 原文件名 | 已有 | [detection-and-fidelity](../tests/detection-and-fidelity.test.mjs) |
| `5c206be` | 批量 ZIP 在内存中构建，客户端停止读取后仍继续 | 已有 | [batch-zip](../tests/batch-zip.test.mjs) |
| `5c206be` | 中途文件损坏或消失仍返回一个残缺包 | 已有 | [batch-zip](../tests/batch-zip.test.mjs) |
| `5c206be` | 4 GB 以上文件缺少 ZIP64 目录信息 | 已有 | [batch-zip](../tests/batch-zip.test.mjs) |
| `fa69d68` | ZIP 内容损坏或 Windows 重名条目被静默接受 | 已有 | [damaged-and-odd-files](../tests/damaged-and-odd-files.test.mjs) |
| `0dba3e1` | OCR 无法读取需预解码的图片或空白结果没有提醒 | 加强 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs)、[archive7z-ocr](../tests/archive7z-ocr.test.mjs) |
| `0dba3e1` | 缺少语言时自行替换，中文字符中插入多余空格 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `0dba3e1` | 超大图分片切断文字行 | 已有 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |
| `0dba3e1` | TIFF 文字识别只读第一页 | 加强 | [tables-archives-ocr](../tests/tables-archives-ocr.test.mjs) |

## 流水线、监控和并发

| 提交 | 故障 | 防护 | 证据或缺口 |
| --- | --- | --- | --- |
| `5b6acbc` | 窗口拖放未送到流水线，清空后无法重新添加 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `197c58c` | 跳过的输入未报告，未处理文件被当作成果 | 已有 | [pipeline-rules](../tests/pipeline-rules.test.mjs) |
| `197c58c` | 合并步骤丢弃还要交给后续步骤的文件 | 加强 | [pipeline-rules](../tests/pipeline-rules.test.mjs) |
| `197c58c` | 不同目录的输入被保存到同一来源目录 | 已有 | [pipeline-rules](../tests/pipeline-rules.test.mjs) |
| `197c58c` | 数值输入在键入中途被最小值截断 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `6c24cd7` | 超出步骤上限的流水线被静默截断 | 已有 | [pipeline-rules](../tests/pipeline-rules.test.mjs) |
| `6c24cd7` | 流水线不报告进度，取消后仍有临时产物 | 已有 | [pipeline-rules](../tests/pipeline-rules.test.mjs) |
| `6c24cd7` | 永远无法转换的监控规则被接受 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `9a6cf8f` | 未写完的文件或下载临时文件被提前处理 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs) |
| `9a6cf8f` | 文件大小暂时稳定但仍被写入进程锁住时提前处理 | 第二轮 | [写锁](../tests/watch-limits.test.mjs)让 PowerShell 独占文件超过稳定期，解锁后只转换一次 |
| `9a6cf8f` | 继续写入后没有替换旧结果或提前破坏旧文件 | 已有 | [data-fidelity](../tests/data-fidelity.test.mjs)、[watch-rules](../tests/watch-rules.test.mjs) |
| `ef919bd` | 互相触发的规则造成循环 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `ef919bd` | 输出到原目录或父目录后监控自身产物 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `ef919bd` | 缺失的监控目录恢复后没有继续工作 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `ef919bd` | 规则未跟随后续预设修改，改变格式仍绑定原预设 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `ef919bd` | 监控转换并发度超过机器处理能力 | 第二轮 | [并发](../tests/watch-limits.test.mjs)用两条规则实测 1、3、32 核下同时进入转换的数量 |
| `ef919bd` | 关窗导致仍启用的规则停止 | 第二轮 | [托盘](../tests/helpers/desktop.cjs)关闭快转盘，启用规则，关窗后再写入 CSV，等待 JSON 输出 |
| `c1281bc` | 关闭期间新文件未补转，深层目录结构丢失或临时结果未清理 | 已有 | [files-and-settings](../tests/files-and-settings.test.mjs) |
| `870533c` | 其他结果超过 5000 个后重新消费旧产物 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `78750d0` | 无响应目录拖住启动或占满线程 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `78750d0` | 大目录反复全量检查，其他规则被饿死 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `78750d0` | 扫描中修改规则仍使用旧配置 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | 移动文件或改名整个文件夹后重复转换，结果未跟随 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | 依赖不可用、目录丢失或结果保存失败后不重试 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | 同名新文件覆盖旧结果，删除结果后重新投放不再处理 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | 暂停或编辑规则漏掉排队文件，删除后队列仍在运行 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | 更名或暂停时统计错误，历史出现重复行 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | 非正常结束后忘记已处理文件，拷贝完成前就暴露最终文件名 | 已有 | [watch-rules](../tests/watch-rules.test.mjs)、[files-and-settings](../tests/files-and-settings.test.mjs) |
| `4dffe50` | 回收站文件或移出后移回的文件被重复转换 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | 不同规则监控同一目录时转换对方结果 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `4dffe50` | Windows 子目录变化未及时送达 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |
| `3aa2701` | 高频轮询不断重置等待时间，新文件永远不转换 | 已有 | [watch-rules](../tests/watch-rules.test.mjs) |

## 桌面、交互和打包

| 提交 | 故障 | 防护 | 证据或缺口 |
| --- | --- | --- | --- |
| `651d78f` | 移除文件后仍继续排队或转换 | 加强 | [queue](../tests/queue.test.mjs) |
| `c87af5d` | 退出时异步收尾太快，第二次退出被忽略 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `93c4dbe` | 图片或 PDF 预览缺失，无法分辨已移动的结果 | 已有 | [pictures](../tests/pictures.test.mjs) |
| `93c4dbe` | 消息遗漏英文翻译（含 d5c804a） | 已有 | [messages](../tests/messages.test.mjs) |
| `9ec0a77` | 缺少 FFmpeg 被误判为没有声音，安装后未恢复失败项 | 加强 | [missing-tool](../tests/missing-tool.test.mjs)、[queue](../tests/queue.test.mjs) |
| `9ec0a77` | 通知遮住操作按钮，文件名下空间不足（含 02ef8f3） | 第二轮 | [通知](../tests/helpers/interface.cjs)实测文件名行高、通知和操作区的矩形位置 |
| `3cd4f8a` | 转盘在列表、多选、多屏或边角挡住所选文件或超出屏幕 | 已有 | [wheel-placement](../tests/wheel-placement.test.mjs) |
| `3cd4f8a` | 只取前 24 个文件或没有为混合选择提供共同目标 | 已有 | [presets-overlay](../tests/presets-overlay.test.mjs) |
| `3cd4f8a` | 快转盘重复编码已经是目标格式的文件 | 第二轮 | [混合选择](../tests/helpers/desktop.cjs)把 PNG 放在两个 JPG 前面，核对发往转换接口的文件 ID |
| `3cd4f8a` | 转盘无法在闲置时退出，按 Esc 未停止任务 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `d7f4c89` | 转盘在指针下打开时直接显示关闭 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `192f8a4` | 转换仍在进行，退场菜单的计时器提前关闭进度 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `3682aa8` | 启动时联网下载拼写词典（含 fd81f4c 对语言列表的修复） | 加强 | [desktop](../tests/desktop.test.mjs) |
| `3682aa8` | 调整大小时深色窗口边缘闪白 | 第二轮 | [窗口颜色](../tests/helpers/interface.cjs)切换浅色与深色，调整尺寸时采样合成画面，再核对原生窗口背景与页面主题色 |
| `fd81f4c` | 更名后旧设置和监控输出目录丢失 | 加强 | [desktop](../tests/desktop.test.mjs)、[watch-rules](../tests/watch-rules.test.mjs) |
| `fd81f4c` | 改名后安装程序无法识别旧版本的应用标识 | 加强 | [store-package](../tests/store-package.test.mjs) |
| `fd81f4c` | 更名后开机启动仍指向旧可执行文件 | 第二轮 | [安装升级](../scripts/test-upgrade.mjs)在独立 Windows 环境从 Morpho 2.2.0 升级，检查登录项指向和唯一性 |
| `fd81f4c` | 端口变化导致页面存储丢失，端口占用时无法稳定打开（含 71d66be） | 加强 | [desktop](../tests/desktop.test.mjs)、[files-and-settings](../tests/files-and-settings.test.mjs) |
| `a8ec61a` | 长列表每步重绘全部行，重复设置语言触发全页样式计算 | 已有 | [file-list](../tests/file-list.test.mjs) |
| `9e161dd` | 快速进入再返回时面板空白 | 已有 | [panel-swap](../tests/panel-swap.test.mjs) |
| `a054cc0` | 长任务和事件流占满连接，其他操作一直等待 | 已有 | [live-events](../tests/live-events.test.mjs) |
| `a054cc0` | 消息早到、丢失或断流后取不到任务结果 | 已有 | [live-events](../tests/live-events.test.mjs) |
| `a054cc0` | 慢消费者拖累其他连接或任务结束后仍保留无界状态 | 已有 | [live-events](../tests/live-events.test.mjs) |
| `41c7a6b` | 批量注册串行阻塞，读取过程中一个文件消失导致整批失败 | 已有 | [add-files](../tests/add-files.test.mjs) |
| `41c7a6b` | 长列表迟迟不显示，清空后后台批次又把文件加回来 | 已有 | [add-files](../tests/add-files.test.mjs) |
| `41c7a6b` | 大批次还在添加时选择跳转或批量转换漏掉最后一批 | 加强 | [queue](../tests/queue.test.mjs) |
| `786decd` | 工具探测阻塞启动、重复执行，尚未返回就标为缺失 | 已有 | [startup-programs](../tests/startup-programs.test.mjs) |
| `e48b1f1` | 软渲染时重复绘制，转换期间持续消耗处理器 | 已有 | [stage](../tests/stage.test.mjs) |
| `7bc0e5f` | 文件写入固定文档目录，忽略系统重定向 | 已有 | [store-package](../tests/store-package.test.mjs) |
| `7bc0e5f` | 使用旧 SDK 无法打包，认证命令不可用 | 已有 | [商店 CI](../.github/workflows/store-windows.yml) |
| `7bc0e5f` | 商店应用无法读取包内开机启动任务 | 已有 | [store-package](../tests/store-package.test.mjs)、[商店 CI](../.github/workflows/store-windows.yml) |
| `b17f9be` | 转换中重载或关闭窗口没有警告 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `b17f9be` | 打包后误按 Ctrl+R 或 Ctrl+W 中断任务 | 第二轮 | [桌面菜单](../tests/helpers/desktop.cjs)启用打包模式分支，递归核对 Electron 菜单角色、加速键和缩放键 |
| `b17f9be` | 目标不一致时未识别可批量统一格式的文件 | 已有 | [list-settings](../tests/list-settings.test.mjs) |
| `b17f9be` | 切换目标丢失尺寸、水印或之前的格式参数 | 已有 | [list-settings](../tests/list-settings.test.mjs) |
| `b17f9be` | 排队中的项目沿用过时设置，运行时修改的参数被标为已应用 | 加强 | [queue](../tests/queue.test.mjs) |
| `b17f9be` | 拖入文件夹时没有取出其中的文件 | 已有 | [add-files](../tests/add-files.test.mjs) |
| `b17f9be` | 弹出菜单被窗口截断 | 第二轮 | [弹出菜单](../tests/helpers/interface.cjs)在 980 × 640 窗口检查四条边和横向溢出，再选择目标 |
| `b17f9be` | 移走的结果打开失败没有反馈 | 加强 | [queue](../tests/queue.test.mjs) |
| `b17f9be` | 继续转换时丢失原来的保存位置 | 加强 | [queue](../tests/queue.test.mjs) |
| `b17f9be` | 切换流水线丢失未保存修改 | 加强 | [queue](../tests/queue.test.mjs) |
| `b17f9be` | 删除流水线没有确认 | 加强 | [desktop](../tests/desktop.test.mjs) |
| `b17f9be` | 默认拆分 PDF 只产生一个副本 | 加强 | [list-settings](../tests/list-settings.test.mjs) |
| `b17f9be` | 亮图上操作按钮和右上角图标难以辨识（含 095f3d6） | 第二轮 | [亮图](../tests/helpers/interface.cjs)把实际 CSS 颜色在白底合成，检查图标至少 3∶1、文字按钮至少 4.5∶1 |
| `b17f9be` | 历史记录过早截断，未保留最近 1000 项 | 加强 | [queue](../tests/queue.test.mjs) |
| `b17f9be` | 放大后窗口按钮被推到屏幕之外 | 加强 | [desktop](../tests/helpers/desktop.cjs)检查三个按钮是否在视口内、可用且中心能接收点击 |
