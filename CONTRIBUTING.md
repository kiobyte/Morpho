# 参与开发

## 准备

需要 Node.js 22 或更新版本，以及 pnpm。FFmpeg、7-Zip、LibreOffice 和 Chrome 或 Edge 是可选的，没有时相关功能和测试会受影响。

Windows 构建使用系统自带的 .NET Framework 编译器生成资源管理器和 OCR 辅助程序。商店版的右键菜单还需要 Visual Studio 的 C++ 工具。

```bash
pnpm install
```

`xlsx` 从 SheetJS 官网 `cdn.sheetjs.com` 安装，因为 npm 上的旧版有已知漏洞，也不再更新。

| 命令 | 作用 |
| --- | --- |
| `pnpm run dev` | 开发模式：Vite、本地引擎和桌面窗口，改动即时生效 |
| `pnpm run lint` | 运行 Oxlint，检查模块名冲突、临时路径、pnpm 构建许可、README 链接和生产依赖许可证 |
| `pnpm audit --prod` | 联网检查生产依赖的安全公告，CI 与发布前都会执行 |
| `pnpm run typecheck` | 检查界面、引擎和桌面外壳的类型 |
| `pnpm run build` | 生产构建 |
| `pnpm run desktop` | 构建后启动桌面应用 |
| `pnpm test` | lint、类型检查、构建和全部测试 |
| `pnpm run test:integrations` | Linux 专项测试，先运行 `pnpm exec tsc -p tsconfig.server.json`，有跳过或待办就失败 |
| `bash scripts/test-without-vorbis.sh` | 构建后在 Linux 模拟没有 libvorbis 的 FFmpeg，复测音频转换 |
| `pnpm run test:quick` | 只跑格式识别和接口测试，需要先构建 |
| `pnpm run dist:installer` | 打包 Windows 安装版和便携版，结果在 `release/` |
| `pnpm run dist:store` | 打包微软商店版，只能在 Windows 上运行 |
| `pnpm run notices` | 更新依赖后重新生成第三方许可证清单；遇到不兼容的许可证会报错 |

每项历史故障对应的检查见[回归清单](docs/REGRESSIONS.md)。商店包的可执行文件引用见[逐项排查记录](docs/STORE-CERTIFICATION.md)。桌面测试需要图形会话，Linux 可以用 `xvfb-run -a pnpm test`。CI 的 Windows 安装升级测试会清空测试账户的应用数据并更改登录项，只能在专用的临时环境中运行。

## 结构

技术栈：Electron、React 19、TypeScript、Vite、Express、WebGL2。

| 目录 | 内容 |
| --- | --- |
| `src/` | 界面。`views/` 是各个页面，`inspect/` 是查看和对比结果，`overlay/` 是快转盘等浮层，`ui/` 是通用控件 |
| `src/form/` | 鳞片画面。`stage.ts` 决定什么时候画什么，`field.ts` 让翅膀铺满窗口，`layouts.ts` 排出蝴蝶和各种格式的形体，`looks.ts` 把文字和声音画成图，`swarm.ts` 负责运动，`scaleRenderer.ts` 用 WebGL2 绘制，`flatRenderer.ts` 在没有 WebGL2 时代替它 |
| `server/` | 本地引擎。`registry/` 是格式表和文件识别，`engines/` 是各类转换，`createApp.ts` 和 `routes/` 是接口 |
| `shared/` | 界面和引擎共用的类型、预设、命名模板、流水线步骤 |
| `electron/` | 桌面外壳：窗口、托盘、快转盘，以及读取资源管理器选中项的 C# 程序 |
| `cli/` | [命令行](docs/CLI.md) |
| `tests/` | 用 `node:test` 写的测试 |

## 改代码时要守住的几点

**安全**

- 不要放开跨域。`localOnly.ts` 里的 Host 白名单、来源检查和 `X-Mutabo-Token` 校验要保留。
- 任务、规则和预设的 ID 要先通过白名单校验。写盘和解压前要确认目标路径没有越出允许的文件夹，也不能借符号链接绕出去。
- 预览接口要保留 `nosniff` 和 `Content-Security-Policy: sandbox`。HTML 转 PDF 前必须经过清理，打印它的隐藏页面（`electron/documentPrinter.ts`）不能联网、运行脚本或读取别的文件。

**文件**

- 不改动、不覆盖用户的原文件，同名结果自动编号。
- 临时文件名要带随机部分，只用时间戳会在并发时撞名。
- 编号、长数字、前导零和文本编码要原样保留。

**升级**

- 不要改 `package.json` 里的 `appId`，安装程序靠它找到要替换的旧版本。它还是改名前的 `com.morpho.desktop`，用户看不到。
- 界面的设置和记录跟着本机端口走，`electron/main.ts` 里的 `ENGINE_PORT` 也不要改。

**界面**

- 动画要能随时打断；系统开启“减少动态效果”时直接显示最后的样子。
- 中文和英文、浅色和深色都要能用，也要能只用键盘操作。

**依赖**

- Mutabo 使用 MIT 许可证，打包进应用的依赖不能是 GPL 或 AGPL。

## 测试

修复问题时请附上能重现它的检查。能通过类型或 lint 表达的约束优先放在那里。转换结果、并发顺序和界面操作需要行为断言。测试只能写临时文件夹，不要碰用户的 `Documents`。可在[历史故障清单](docs/REGRESSIONS.md)中按症状找对应的测试。

提交到 `main` 和发起拉取请求时，GitHub Actions 会在 Windows 上跑全部测试。Linux 任务使用 FFmpeg、7-Zip、LibreOffice Writer 和带英语数据的 Tesseract，确保可选工具和进程中断测试确实执行。新增依赖这些程序的测试文件时，记得加入[专项测试组](scripts/test-integrations.mjs)。在无显示器的 Linux 上可用 `xvfb-run -a pnpm test` 运行 Electron 测试。

## 发布

1. 改 `package.json` 里的 `version` 和 `scripts/generate-release-notes.mjs` 里的更新内容。
2. 推送标签，例如 `v2.6.0`。标签必须和 `version` 一致；已经发布过的版本不能再发一次。
3. GitHub Actions 会跑测试、打包、实际启动一次打包好的程序，再装上一个版本、用新安装包升级，确认设置都还在，然后发布安装包和校验值。

### 微软商店版

商店版是一个 `.appx` 包，由微软签名，和安装版用同一份代码。包的身份写在 `package.json` 的 `build.appx` 里，必须和合作伙伴中心“产品标识”页一致，不要改。

- 图标变了以后，运行 `node scripts/make-store-images.mjs` 重新生成 `build/appx/` 里的磁贴。
- 商店版不能用注册表开机启动，用的是 `build/appxmanifest.xml` 里的启动任务，由 `electron/startup-task.cs` 读取和切换。
- GitHub Actions 的 “Microsoft Store Package” 会打包、安装、启动它，再跑一遍微软的认证工具。做好的包在运行结果的 `mutabo-store-package` 里，下载后上传到合作伙伴中心。
- 每次提交商店，版本号都要比上一次高。
- 联网或保存数据的方式有变化时，同时更新隐私政策 `PRIVACY.md` 和它的生效日期。
