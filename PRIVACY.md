# Mutabo 隐私政策

[English version](#mutabo-privacy-policy)

生效日期：2026 年 12 月 29 日

发布者：kiobyte

Mutabo 是由个人开发者 kiobyte 制作的软件，用来在你自己的电脑上转换文件。本政策说明它会接触哪些信息、存在哪里，以及什么时候会联网。文中的“我”指 kiobyte。

## 简单来说

- 你的文件只在你的电脑上处理，不会上传给我。
- 不需要注册账号，没有广告，也没有统计或跟踪。
- 只有你点击安装或更新 FFmpeg、7-Zip 时，Mutabo 才会从互联网下载内容。

## Windows 权限和后台运行

商店版以 Windows 完整信任桌面应用（`runFullTrust`）运行，可以在当前用户的权限范围内访问文件、启动转换程序。这不会自动授予管理员权限。商店版为所有文件类型声明右键菜单，再按选中文件的格式决定是否显示。普通安装版使用当前用户的注册表项 `HKCU\Software\Classes\*\shell\Mutabo`。两版的右键菜单默认开启，可在设置中关闭。

全新安装的登录启动和快转盘默认关闭。升级会保留之前的选择。启用监控文件夹或快转盘时，如果允许后台运行，关窗后会继续驻留托盘。从托盘选择退出可以停止后台运行。

## Mutabo 会读取什么

- **你选择的文件：** 你添加、拖入或粘贴的内容，以及你设定监控的文件夹里的文件。读取它们是为了识别格式、显示预览和完成转换。
- **右键菜单**。普通安装版在当前用户的注册表中添加菜单。商店版通过 Windows 的菜单扩展打开应用，短暂把支持的文件路径写到用户配置目录的 ExplorerInbox。应用读取后删除清单，意外中断留下的有效清单会在超过五分钟后于下次启动时清理。你可以在设置中关闭菜单。
- **文件的密码：** 你为带密码的 PDF 或压缩包输入的密码默认只用来打开当前文件。只有你勾选批量尝试，才会将它用于勾选时队列中其他锁定文件。它只留在内存里，不会保存，退出 Mutabo 就没有了。PDF 用密码打开后，会有一份不带密码的临时文件，和其他临时文件一样清理；如果 Mutabo 意外退出，它会在下次启动时删除。
- **资源管理器里选中的文件：** 快转盘在新安装时默认关闭。开启后会常驻辅助程序并注册全局快捷键。你按下快捷键时，Mutabo 会读取当前选中的文件和它们在屏幕上的位置，以及最前面的窗口属于哪个程序。如果那是 Word 这样的 Office 程序，快捷键会交还给它。从按下到松开快捷键，以及快转盘打开的时候，Mutabo 还会检查快捷键和 Esc 键是否按着。它不会记录你输入的内容。
- **电脑上的相关程序：** Mutabo 会检查有没有 FFmpeg、7-Zip、LibreOffice 和文字识别功能，用来判断哪些转换可用。

文字识别由电脑上的 Windows 自带功能或已安装的识别程序在本机完成。

## 保存在你电脑上的内容

下面这些内容只保存在你的电脑上，我看不到：

- **设置：** 语言、外观、窗口的大小和位置、保存位置、快捷键、预设、流水线和监控规则。
- **转换记录**最多保留最近 1000 条，包括文件名、保存位置、格式和大小。仅最近 100 条记录可能在本机保存原文件和转换结果的文本预览，每段最多 3000 个字符。记录还可能包含转换警告。用密码解锁的文件及其在应用内继续转换、合并或经流水线生成的结果默认只保留文件信息和警告数量。
- 从 2.6.1 起，记录保存到单独的存储项。旧版看不到新记录，也不支持新版隐私设置。返回新版时，旧版新增的记录也会遵循已开启的“仅保存文件信息”。
- 在“设置 → 保存和命名”中打开“仅保存文件信息”，会从已有和后续记录中移除文字摘要、压缩包清单和警告详情。关闭后不会恢复已移除的内容。“本次不记录”暂停新增记录，适用于开启期间完成的普通转换、合并、快转和流水线，重启后恢复记录。两个选项都不影响当前预览、实际保存的文件、临时文件或独立的监控记录。
- **监控记录**包括源文件和转换结果的名称、位置、大小、文件标识和时间信息，用于识别改名或替换的文件，避免重复转换或覆盖你修改过的结果。
- **启动日志：** 启动时间、软件版本、安装位置和出错信息。安装位置里可能带有你的 Windows 用户名。
- **临时文件：** 包括粘贴的内容、预览生成的图片和转换过程中的文件。正常退出时会清理本次生成的临时文件。意外退出留下的临时文件超过 24 小时后，Mutabo 会在运行时清理。
- **转换结果：** 保存在原文件旁边、“文档”里的 Mutabo Output 文件夹，或你指定的位置。

这些内容没有另外加密，由你的 Windows 账户权限保护。

## 什么时候会联网

- **安装或更新 FFmpeg：** 你点击以后，从 gyan.dev 或 github.com 下载；用来解压它的 7-Zip 小工具从 github.com 或 sourceforge.net 下载。
- **安装或更新 7-Zip：** 你点击以后，从 github.com、sourceforge.net 或 7-zip.org 下载。
- **“关于”页里的反馈、新版本和隐私政策：** 你点击以后，用你的浏览器打开 GitHub 的网页。

下载时，这些网站会像你平常访问网页一样看到你的 IP 地址等连接信息，并按各自的隐私政策处理。Mutabo 不会把你的文件、文件名或转换记录发给它们。Mutabo 不保存这些网站的 Cookie。不想联网下载，不点安装和更新就可以，不依赖它们的功能照常使用。

Mutabo 的窗口和转换功能之间通过电脑内部的地址（127.0.0.1）通信，这些数据不会离开你的电脑。

## 其他公司的程序和服务

- FFmpeg、7-Zip 和 LibreOffice 是独立的程序，由 Mutabo 在你的电脑上调用，适用它们各自的条款。
- 如果你从微软商店安装，微软会按[微软隐私声明](https://privacy.microsoft.com/privacystatement)处理下载、更新等信息，并可能向我提供安装量、评价和崩溃情况等报告。我只用这些报告来改进软件。

我不出售你的信息，也不会通过 Mutabo 把你的信息分享给别人。

## 你可以怎么控制

- 在“记录”页可以清空转换记录，不会删除已经保存的文件。
- 可以随时删除预设、流水线和监控规则，或关闭快转盘。
- 可以随时卸载 Mutabo。如果卸载后还有残留的设置，删除 `%APPDATA%\Mutabo` 文件夹即可。转换好的文件会保留，由你自己决定是否删除。

## 儿童隐私

Mutabo 不会向我发送任何人的个人信息，包括儿童的个人信息。

## 政策变更

如果 Mutabo 处理信息的方式有变化，我会更新本页和生效日期。

## 联系我

对隐私有疑问，请在 [GitHub Issues](https://github.com/kiobyte/Morpho/issues) 提出。那里的内容所有人都能看到，请不要写个人信息，也不要上传私密文件。

---

# Mutabo Privacy Policy

[中文版](#mutabo-隐私政策)

Effective date: December 29, 2026

Publisher: kiobyte

Mutabo is made by kiobyte, an individual developer, and converts files on your own computer. This policy explains what information it handles, where that information is kept, and when the app goes online. "I" and "me" refer to kiobyte.

## In short

- Your files are processed on your computer and are never uploaded to me.
- There is no account, no advertising, and no analytics or tracking.
- Mutabo downloads something from the internet only when you choose to install or update FFmpeg or 7-Zip.

## Windows permissions and background activity

The Store version runs as a full-trust Windows desktop application (`runFullTrust`). It can access files and start conversion tools with your account's permissions. This does not grant administrator rights. The Store version declares a menu for all file types and checks the selection before showing it. The desktop installer uses `HKCU\Software\Classes\*\shell\Mutabo` in your account. The menu is on by default in both versions. You can turn it off in Settings.

Opening at login and the quick wheel are off on a new installation. Upgrades keep your previous choices. When folder watching or the quick wheel is enabled and background activity is allowed, closing the window leaves Mutabo running in the system tray. Choose Quit in the tray to stop it.

## What Mutabo reads

- **Files you choose:** anything you add, drop or paste, and the files in folders you ask it to watch. It reads them to recognise their format, show previews and convert them.
- **File menu**. The installer adds a menu under your Windows user account. The Store version uses a Windows menu extension and briefly stores supported paths in ExplorerInbox in the user profile. It removes each list on receipt and cleans up valid lists older than five minutes at the next start. You can turn off the menu in Settings.
- **Passwords of files:** a password you type for a PDF or an archive is used only for that file by default. If you opt in, it is also tried on the other locked files in the queue at the time of selection. It is kept in memory, never saved, and gone once you quit Mutabo. After a PDF has been opened with its password, there is a temporary copy without one, which is removed like other temporary files; if Mutabo ends unexpectedly, it is removed at the next start.
- **Files selected in File Explorer:** the quick wheel is off on a new installation. Enabling it starts a resident helper and registers a global shortcut. When you press the shortcut, Mutabo reads which files are selected, where they are on the screen, and which program the window in front belongs to. If that is an Office program such as Word, the shortcut is handed back to it. From the moment you press the shortcut until you let go, and while the wheel is open, Mutabo also checks whether the shortcut keys and Esc are held down. It does not record what you type.
- **Related programs on your computer:** Mutabo checks for FFmpeg, 7-Zip, LibreOffice and text recognition to find out which conversions are available.

Text recognition runs on your computer, using the feature built into Windows or a recognition program you have installed.

## What is kept on your computer

The following stays on your computer. I cannot see it.

- **Settings:** language, appearance, window size and position, save location, shortcut, presets, pipelines and watch rules.
- **Conversion history** keeps up to 1000 recent entries, including file names, save locations, formats and sizes. Only the latest 100 entries may store text previews of the original file and the result locally, with up to 3000 characters per preview. Entries may also contain conversion warnings. History keeps only file information and a warning count for files unlocked with a password and for results derived from them in the app, including merges and pipelines.
- From 2.6.1, history uses a separate storage key. Earlier versions cannot see the new history or enforce these privacy settings. On returning to this version, “File information only”, if enabled, also applies to entries created in an earlier version.
- In Settings → Saving and naming, turning on “File information only” removes text previews, archive listings and warning details from existing and future entries. Turning it off does not restore removed content. “Pause history for this session” skips conversions, merges, quick actions and pipelines completed while paused. Recording resumes on restart. Neither setting affects current previews, saved files, temporary files or separate watch records.
- **Watch records** include names, locations, sizes, file identifiers and timestamps for source files and results. Mutabo uses these details to recognize renamed or replaced files, avoid duplicate conversions and protect results you have edited.
- **Startup log:** start times, app version, installation location and error details. The installation location may contain your Windows user name.
- **Temporary files:** pasted content, images generated for previews and files used during conversion. Files from this session are removed when you quit normally. Any left behind by an unexpected exit are removed while Mutabo is running, once they are more than 24 hours old.
- **Converted files:** saved next to the original, in the Mutabo Output folder in Documents, or wherever you choose.

This information is not separately encrypted. It is protected by the permissions of your Windows account.

## When Mutabo goes online

- **Installing or updating FFmpeg:** after you choose to do so, it is downloaded from gyan.dev or github.com. The small 7-Zip tool that unpacks it is downloaded from github.com or sourceforge.net.
- **Installing or updating 7-Zip:** after you choose to do so, it is downloaded from github.com, sourceforge.net or 7-zip.org.
- **Feedback, new versions and the privacy policy on the About page:** after you choose one, it opens on GitHub in your browser.

As with any website you visit, these sites can see connection details such as your IP address, and handle them under their own privacy policies. Mutabo does not send them your files, file names or conversion history. Mutabo does not keep cookies from these sites. If you do not want these downloads, do not choose to install or update them. Features that do not depend on them keep working.

Mutabo's window and its conversion engine talk to each other through an address inside your computer (127.0.0.1). That data does not leave your computer.

## Programs and services from others

- FFmpeg, 7-Zip and LibreOffice are separate programs that Mutabo runs on your computer. Their own terms apply to them.
- If you install Mutabo from the Microsoft Store, Microsoft handles information about downloads and updates under the [Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement). It may give me reports on installs, reviews and crashes. I use these reports only to improve the app.

I do not sell your information, and I do not share it with others through Mutabo.

## Your choices

- You can clear the conversion history on the History page. This does not delete files you have saved.
- You can delete presets, pipelines and watch rules, or turn off the quick wheel, at any time.
- You can uninstall Mutabo at any time. If any settings remain afterwards, delete the `%APPDATA%\Mutabo` folder. Converted files are kept, and it is up to you whether to delete them.

## Children's privacy

Mutabo does not send me personal information about anyone, including children.

## Changes to this policy

If the way Mutabo handles information changes, I will update this page and its effective date.

## Contact

For questions about privacy, open an issue on [GitHub Issues](https://github.com/kiobyte/Morpho/issues). Everything there is public, so please do not include personal information or upload private files.
