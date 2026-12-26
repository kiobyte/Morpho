/**
 * The engine writes its messages in Chinese. This is what the interface shows in English; {} stands for whatever is filled in,
 * in the same order. A test makes sure that no message is missing.
 */
const ENGLISH: Record<string, string> = {
  // Reading, saving and requests
  '无法读取（{}）': 'cannot be read ({})',
  '{}（另有 {} 个文件也无法使用）': '{} ({} more files cannot be used either)',
  '没有写入权限': 'no permission to write there',
  '该位置是只读的': 'the place is read-only',
  '没有权限读写，或者文件正被别的程序打开': 'Not allowed to read or write here, or another program has the file open',
  '文件或文件夹不在了，可能被移走、改名或删除了': 'The file or folder is gone. It may have been moved, renamed or deleted',
  '读写出错，存放文件的磁盘可能断开了': 'Reading or writing failed. The drive with the files may be disconnected',
  '磁盘空间不足': 'the disk is full',
  '磁盘配额已用完': 'the disk quota is used up',
  '文件夹不存在或无法创建': 'the folder does not exist and cannot be made',
  文件夹里没有文件: 'There are no files in this folder',
  文件夹打不开: 'could not be opened',
  '文件太多，只加了前 {} 个': 'has too many files, only the first {} were added',
  '文件名或路径过长': 'the name or path is too long',
  '文件超过 1 GB，请直接选择本地文件，不要用上传': 'The file is larger than 1 GB. Choose it on this computer instead of uploading it',
  '一次上传的文件过多，请分批添加': 'Too many files at once. Add them in smaller groups',
  '提交的内容过大': 'The content is too large',
  '请求内容不是有效的 JSON': 'The request is not valid JSON',
  '内容不存在': 'There is nothing here',
  '请求无效': 'Invalid request',
  '本地引擎内部错误': 'Something went wrong in the engine',
  '未选择任何本地文件路径': 'No files were chosen',
  '所选路径中不包含可读取的文件': 'There are no readable files in there',
  '本地路径装载失败': 'Could not add the files',
  '未选中任何有效文件': 'No usable files were chosen',
  '快速识别失败': 'Could not tell what the files are',
  '未接收到任何文件': 'No files arrived',
  '上传处理失败': 'Could not read the uploaded files',
  '请输入或粘贴有效文本内容': 'Type or paste some text first',
  '文本装载失败': 'Could not add the text',
  '样本不存在': 'There is no such sample',
  '样本生成失败': 'Could not make the sample',
  '没能继续转换': 'Could not pick up the result',
  '无法保存到 {}（{}）': 'Could not save to {} ({})',
  '{}，请用「另存为」保存到其他位置': '{}. Use “Save as” to put it somewhere else',
  '{}，已改存到 {}': '{}. Saved to {} instead',
  '{}，默认输出目录也无法写入（{}），请用「另存为」保存到其他位置': '{}. The default folder cannot be written to either ({}). Use “Save as” to put it somewhere else',
  '缺少 uploadId 或 targetFormat': 'uploadId or targetFormat is missing',
  '非法 jobId 参数': 'Invalid jobId',
  '非法任务标识符 (jobId)': 'Invalid jobId',
  '非法输出目录路径': 'The output folder is not a valid path',
  '非法的输出路径': 'The output path is not valid',
  '非法的目标写入路径': 'The target path is not valid',
  '转换失败': 'Conversion failed',
  '处理失败': 'That did not work',
  '缺少 results': 'results is missing',
  '输出文件不存在': 'The result no longer exists',
  '文件已过期或不存在': 'The file is no longer there',
  '未选择任何已转换文件': 'No converted files were chosen',
  '没有可打包的有效文件': 'There are no files to put in the ZIP',
  '批量打包失败': 'Could not make the ZIP',
  '文件在打包时发生了变化，请重试': 'A file changed while it was being packed. Try again',
  '接口不存在': 'No such address',
  '找不到对应的转换产物': 'The result can no longer be found',
  '源文件已失效，请重新添加': 'The original file is no longer there. Add it again',
  '未知目标格式: {}': 'Unknown target format: {}',
  '{} 格式不支持转换为 {}': '{} cannot be converted to {}',
  '转换任务已由用户取消': 'Cancelled',
  已取消: 'Cancelled',

  // Settings files
  内容损坏: 'are damaged',
  无法读取: 'cannot be read',
  '里有 {} 条无法识别': 'contain {} entries that make no sense',
  '{}{}，原文件已备份为 {}': '{} {}. The original file was kept as {}',
  '{}{}，而且无法备份；为避免丢失原有内容，暂时不能保存新的更改（{}）': '{} {} and could not be backed up. To keep what is in there, changes are not saved for now ({})',
  预设文件: 'The saved presets',
  流水线文件: 'The saved pipelines',
  监控规则文件: 'The saved watch rules',

  // Presets
  读取自定义预设失败: 'Could not read the presets',
  创建预设失败: 'Could not save the preset',
  更新预设失败: 'Could not change the preset',
  删除预设失败: 'Could not delete the preset',
  导入预设失败: 'Could not import the presets',
  '缺少 presets 数组': 'There are no presets in this file',
  预设不存在: 'There is no such preset',
  找不到指定的预设: 'There is no such preset',
  '预设数量已达上限 ({})': 'There is no room for more than {} presets',
  请填写预设名称: 'Give the preset a name',
  预设名称不能为空: 'Give the preset a name',
  '无效或不支援输出的目标格式: {}': 'Nothing can be converted to {}',
  '无效的目标格式: {}': 'Nothing can be converted to {}',
  '无效的目标输出格式: {}': 'Nothing can be converted to {}',
  '(空)': '(nothing)',
  '预设 ID 格式不合法': 'Invalid preset ID',
  '非法预设 ID': 'Invalid preset ID',

  // Pipelines
  读取流水线失败: 'Could not read the pipelines',
  保存流水线失败: 'Could not save the pipeline',
  更新流水线失败: 'Could not change the pipeline',
  删除流水线失败: 'Could not delete the pipeline',
  流水线不存在: 'There is no such pipeline',
  找不到指定的流水线: 'There is no such pipeline',
  '请至少选择 1 个输入文件': 'Choose at least one file',
  '请先添加至少 1 个输入文件再运行流水线': 'Add at least one file first',
  '请至少配置 1 个流水线步骤': 'Add at least one step',
  '流水线至少需要包含 1 个有效步骤': 'A pipeline needs at least one step',
  流水线未包含有效步骤: 'A pipeline needs at least one step',
  流水线没有启用任何步骤: 'All steps are switched off',
  '流水线最多 {} 个步骤，现在有 {} 个': 'A pipeline can have {} steps, this one has {}',
  '不支持的流水线步骤类型: {}': 'Unknown step: {}',
  '自定义流水线数量已达上限 ({})': 'There is no room for more than {} pipelines',
  请填写流水线名称: 'Give the pipeline a name',
  流水线名称不能为空: 'Give the pipeline a name',
  '非法流水线 ID': 'Invalid pipeline ID',
  '非法 runId 参数': 'Invalid runId',
  非法流水线输出路径: 'The output path is not valid',
  这次运行已经在进行中: 'This run is already under way',
  流水线执行失败: 'The pipeline did not finish',
  流水线步骤失败: 'The step did not finish',
  '找不到上传文件 ({})': 'A file is no longer there ({})',
  '正在执行第 {}/{} 步：{}': 'Step {} of {}: {}',
  '「多图合 PDF」步骤未接收到任何图像输入': 'No pictures reached the step that makes a PDF of them',
  '「合并 PDF」步骤未接收到任何 PDF 输入': 'No PDFs reached the step that merges them',
  '{} 已跳过：没有适用的文件': '{} was skipped: no file fits',
  '{} 完成 ({} 个产物 · {} ms)': '{} is done ({} files, {} ms)',
  '{}，跳过不适用的 {}': '{}, left out {}',
  '{} 失败：{}': '{} did not work: {}',
  '流水线的步骤都不适用于这些文件：{}': 'No step fits these files: {}',
  '{} 等 {} 个': '{} and others, {} in all',

  // Watched folders
  读取监控规则失败: 'Could not read the watch rules',
  创建监控规则失败: 'Could not start watching',
  更新监控规则失败: 'Could not change the rule',
  删除监控规则失败: 'Could not delete the rule',
  手动扫描监控目录失败: 'Could not look through the folder',
  监控规则不存在: 'There is no such rule',
  找不到指定的监控规则: 'There is no such rule',
  '「{}」类的文件': 'Files of the kind {}',
  '{} 文件': '{} files',
  '{}不能转换成 {}，这条规则不会有任何结果。请换一个目标格式或筛选条件': '{} cannot be converted to {}, so this would never do anything. Choose another format or other files',
  '这条规则会和已启用的规则互相触发，无限循环转换：{}。请更换输出目录或目标格式': 'This rule and others would keep setting each other off: {}. Choose another folder for the results or another format',
  '监控目录不可用（被移走或磁盘未连接），恢复后会自动继续': 'The folder is gone or its disk is not connected. Watching goes on once it is back',
  '监控目录不可用（被移走或磁盘未连接）': 'The folder is gone or its disk is not connected',
  'Mutabo 关闭期间有 {} 个新文件，开始处理': '{} new files came while Mutabo was closed and are converted now',
  '监控目录已恢复，继续监控': 'The folder is back and is watched again',
  '文件为空、仍在写入或已被移走': 'The file is empty, still being written or gone',
  监控转换失败: 'Could not be converted',
  '用到的预设已经删掉了，重新选一个要变成的格式': 'Its preset was deleted. Choose again what files should turn into',
  '磁盘满了。腾出空间以后会自动再试': 'The disk is full. It is tried again by itself once there is room',
  '没有权限，或者文件正被别的程序打开。处理好以后会自动再试': 'No permission, or the file is open in another program. It is tried again by itself once that is settled',
  '读不到文件，或者打不开放结果的文件夹。恢复以后会自动再试': 'The file or the folder for the results cannot be reached. It is tried again by itself once they are back',
  '没有权限打开监控的文件夹。恢复后会自动继续': 'There is no permission to open the watched folder. Watching goes on once there is',
  绑定的自定义预设不存在: 'There is no such preset',
  '类型 {} 不在规则过滤范围': 'Files of the kind {} are not wanted here',
  '扩展名 .{} 未匹配过滤条件': '.{} files are not wanted here',
  '{} 不支持转为 {}': '{} cannot be converted to {}',
  找不到转换产物: 'The result can no longer be found',
  '只是改了名或移动了，不用重新转换，结果也跟着改好了': 'Only renamed or moved, so there is nothing to convert. Its result was renamed or moved as well',
  '这个文件转换过，结果还在': 'converted before, and the result is still there',
  '转换到一半，文件被移走或删除了': 'the file was moved or deleted while it was converted',
  '只是改了名或移动了，不用重新转换': 'Only renamed or moved, so there is nothing to convert',
  '转换期间源文件仍在写入，本次结果已丢弃，写完后会重新处理': 'The file was still being written. It is converted again once it is complete',
  '监控规则已达上限 ({})': 'There is no room for more than {} rules',
  请填写监控规则名称: 'Give the rule a name',
  规则名称不能为空: 'Give the rule a name',
  请提供有效的监控文件夹路径: 'Choose a folder to watch',
  指定的监控文件夹不存在或不是目录: 'There is no such folder',
  监控文件夹不存在: 'There is no such folder',
  '非法规则 ID': 'Invalid rule ID',
  非法监控路径: 'The folder is not a valid path',
  图片: 'images',
  视频: 'video',
  音频: 'audio',
  文档: 'documents',
  数据: 'data',
  压缩包: 'archives',
  代码: 'code',

  // What files are
  无法识别这个文件的类型: 'it is not clear what kind of file this is',
  '内容不是有效的 .{} 文件，可能已损坏或改过扩展名': 'this is not a valid .{} file. It may be damaged or renamed',
  '暂不支持 .{} 文件': '.{} files are not supported yet',
  '文件是空的（0 字节），无法转换': 'the file is empty',
  '这个 Office 文件设置了打开密码，请先用 Office 或 WPS 去掉密码再转换': 'This Office file has a password. Remove it in Office first',
  'ZIP 目录缺失，压缩包可能不完整': 'The ZIP has no list of contents and may be incomplete',
  'ZIP 目录无法读取': 'The list of contents of this ZIP cannot be read',
  'ZIP 目录已损坏': 'The list of contents of this ZIP is damaged',
  'OLE2 文件头已损坏': 'The start of this Office file is damaged',

  // Archives
  '该压缩包已设置密码加密，暂不支持无密码直接解包': 'This archive has a password and cannot be opened without it',
  '7-Zip 执行失败 (exit {})': '7-Zip did not finish (exit {})',
  '文件已损坏或不完整，读不出内容。可能是没有下载完': 'The file is damaged or incomplete. Perhaps the download did not finish',
  '这台电脑上的 FFmpeg 做不出这种格式。到“设置”里的“转换用的组件”重新装一次就能用': 'The FFmpeg on this computer cannot make this format. Install it again in Settings under Components',
  '这个文件转换不了：它的内容不符合这种格式，或者用了少见的编码': 'This file cannot be converted: what is in it does not fit its format, or is stored in an unusual way',
  '这是竖着拍的视频，直接放进 {} 会躺倒，已重新编码，不是无损换封装': 'This was filmed upright and would lie on its side in {}, so it was encoded anew instead of only repacked',
  '「{}」已损坏或不完整，打不开': '{} is damaged or incomplete',
  '结果只有 {} 秒，原文件标明有 {} 秒：它可能没有下载完整，或者中间有损坏': 'The result has {} seconds, but the file should have {}. Perhaps the download did not finish, or a part is damaged',
  文件是空的: 'The file is empty',
  '{} 写法有误': 'This is not valid {}',
  '{} 写法有误，请看第 {} 行': 'This is not valid {}. Look at line {}',
  '{} 内容不完整，可能是没有下载完': 'The {} file is incomplete. Perhaps the download did not finish',
  '表头上面的 {} 行说明文字没有放进结果：{}': '{} lines above the heading are not in the result: {}',
  '压缩包已损坏或不完整，无法完整解压': 'The archive is damaged or incomplete',
  '图片已损坏或不完整，打不开': 'The picture is damaged or incomplete',
  '解压后有 {} MB，太大，无法作为文本处理': 'It holds {} MB, too much to treat as text',
  '压缩包里有 {} 个符号链接（快捷方式），未保留': '{} links in the archive were left out',
  '压缩包里有 {} 个条目的路径不安全或无法写入，已跳过': '{} entries of the archive have unsafe or impossible paths and were left out',
  '共有 {} 个条目，超过 ZIP 的上限 {}，请改用 7Z 或 TAR.GZ': '{} entries are more than the {} a ZIP can hold. Use 7Z or TAR.GZ',
  '压缩包内的文件超过 {} 个，已停止解压': 'The archive holds more than {} files, so unpacking was stopped',
  '压缩包解压后超过 {}，已停止解压': 'The archive unpacks to more than {}, so unpacking was stopped',
  '压缩包只有 {}，解压后却超过 {}，疑似压缩炸弹，已停止解压': 'The archive is only {} but unpacks to more than {}. That looks like a trap, so unpacking was stopped',

  // Tables and data
  '有 {} 个变量重名，已加编号：{}': '{} variables had the same name and were numbered: {}',
  '部分变量名含中文等非英文字符，有些程序可能读不了': 'Some variable names have letters outside A to Z, which not every program can read',
  '已在 {} 个单元格前加上单引号，防止 Excel 当成公式运行': '{} cells were given a leading quote, so that Excel does not run them as formulas',
  '有 {} 个单元格以 =、+、- 或 @ 开头，用 Excel 打开时会当成公式运行；内容来自他人时，建议开启“防止公式运行”':
    '{} cells start with =, +, - or @, and Excel runs those as formulas. If the content is not yours, switch on “Keep formulas from running”',
  '工作簿里有隐藏的工作表，未导出：{}': 'Hidden sheets were left out: {}',
  '有 {} 个数字超过 17 位有效数字，已四舍五入': '{} numbers had more than 17 digits and were rounded',
  '文件里有 {} 个 YAML 文档，已合并成一个列表': 'The {} YAML documents in this file became one list',
  '表格只包含列表里的记录，这些内容未导出：{}': 'The table holds the records of the list. Left out: {}',
  '共有 {} 个表，每个表导出为一个 {}，已打包成 ZIP': 'Each of the {} tables became one {}, together in a ZIP',
  'TOML 没有空值，已略去 {} 处空值': 'TOML has no empty values, so {} were left out',
  '有 {} 个名称不能直接用作 XML 标签，已调整：{}': '{} names cannot be XML tags and were changed: {}',

  // Documents
  '源 PDF 不包含任何有效页面': 'The PDF has no pages',
  '共 {} 页，拼接后的长图 ({}×{}) 超出 {} 的尺寸上限，请改选“每页一张”': '{} pages make a picture of {}×{}, more than a {} can hold. Choose “One each”',
  '没有识别到任何字幕，请确认文件内容完整': 'There are no subtitles in this file. Check that it is complete',
  '有 {} 条字幕的时间码无法识别，已跳过': '{} subtitles had times that make no sense and were left out',
  '这份 PDF 没有可提取的文字，可能是扫描件；{}': 'This PDF has no text in it and may be a scan. {}',
  '本机还没有离线 OCR 引擎或语言包，装好后可自动识别': 'Its text can be read once text recognition or its language pack is installed',
  '请把“文字从哪来”改为“自动判断”': 'Set “Where the text comes from” to “Automatic”',
  '转成 TXT、MD 或 DOCX 时可自动识别文字': 'Its text can be read when it is converted to TXT, MD or DOCX',
  '文档里嵌入的网页脚本（<script>）已停用，打开导出的网页时不会运行': 'Scripts in the document were switched off and do not run in the web page',
  '有 {} 张图片没有放进去：网络图片不会自动下载，本地图片需与文档保持原来的相对位置':
    '{} pictures are missing: nothing is downloaded from the web, and pictures on this computer have to stay where the document expects them',
  '有 {} 个公式没有保存结果，那些格子是空的。用 Excel 打开再保存一次就有了':
    '{} formulas have no saved result, so their cells are empty. Open the file in Excel and save it once',
  '只保留了文字、标题、列表、表格和图片。安装 LibreOffice 以后，页眉页脚、颜色和分页也会和 Word 里一样':
    'Only text, headings, lists, tables and pictures were kept. With LibreOffice installed, headers, colours and page breaks stay as they are in Word',
  '没有找到能排版的浏览器（Chrome 或 Edge），PDF 里只有文字，没有版式和图片': 'Neither Chrome nor Edge was found, so the PDF has only the text, without layout and pictures',
  '这份文件太大或太复杂，内存不够，没法排成 PDF。可以把它分成几份再转': 'This file is too large or too complex to lay out as PDF: there is not enough memory. Split it and try again',
  '已排好 {}/{} 部分': 'Laid out part {} of {}',
  '有 {} 张图片未放入 Word：网络图片不会自动下载，本地图片需与文档保持原来的相对位置':
    '{} pictures are missing in the Word file. Pictures from the web are not downloaded, others have to stay where the document expects them',
  '有 {} 处内容（如视频、内嵌网页）Word 无法显示，已略去': '{} things Word cannot show, such as videos, were left out',
  '该办公文档格式（PPTX / DOC / ODT）需要本机安装 LibreOffice。装好后重新打开 Mutabo 就能用。':
    'PPTX, DOC and ODT need LibreOffice on this computer. Open Mutabo again after installing it.',
  'LibreOffice 转换失败 (exit {})': 'LibreOffice did not finish (exit {})',
  'LibreOffice 未产出预期的 .{} 文件': 'LibreOffice did not make a .{} file',
  '找不到这份 PDF': 'The PDF is no longer there',
  '无法读取这份 PDF': 'The PDF cannot be read',
  '{}设置了打开密码，无法读取内容。请先用阅读器解除密码后再转换。': '{} has a password. Remove it in a PDF reader first.',
  '该 PDF ': 'The PDF',
  'PDF 文件过大，内存不足': 'The PDF is too large for the memory',
  '该 PDF 使用了不受支持的加密方式': 'The PDF is encrypted in a way that is not supported',
  'PDF 文件已损坏或不是有效的 PDF': 'The PDF is damaged or not a PDF at all',
  'PDF 第 {} 页无法读取': 'Page {} of the PDF cannot be read',
  'PDF 第 {} 页尺寸过大，无法渲染 ({}×{})': 'Page {} of the PDF is too large to be drawn ({}×{})',
  'PDF 重新封装失败': 'Could not write the PDF',
  'PDF 引擎处理该文件时内存不足或内部出错': 'The PDF engine ran out of memory or failed on this file',

  // PDF toolbox
  'PDF 合并失败': 'Could not merge the PDFs',
  '多图合 PDF 失败': 'Could not make a PDF of the pictures',
  'PDF 拆分失败': 'Could not split the PDF',
  'PDF 压缩失败': 'Could not compress the PDF',
  '缺少 uploadId 参数': 'uploadId is missing',
  '合并 PDF 至少需要提供 2 个 PDF 文件的 uploadIds': 'Merging takes at least 2 PDFs',
  '合并 PDF 至少需要 2 份 PDF 文件': 'Merging takes at least 2 PDFs',
  '合并 PDF 至少需要选择 2 份 PDF 文件': 'Merging takes at least 2 PDFs',
  '请至少提供 1 张图片的 uploadIds': 'Choose at least one picture',
  '请至少选择 1 张图片以生成 PDF': 'Choose at least one picture',
  '请至少选择 1 张图片以生成多页 PDF': 'Choose at least one picture',
  '找不到待合并的文件 ({})，请重新添加': 'A file is no longer there ({}). Add it again',
  '找不到待合成的图片 ({})，请重新添加': 'A picture is no longer there ({}). Add it again',
  '源 PDF 文件已失效，请重新添加': 'The PDF is no longer there. Add it again',
  '文件 {} 不是 PDF 格式，无法参与 PDF 合并': '{} is not a PDF and cannot be merged',
  '文件 {} 不是图像格式，无法合成 PDF': '{} is not a picture',
  '文件 {} 不是 PDF 格式，无法执行拆分': '{} is not a PDF and cannot be split',
  '文件 {} 不是 PDF 格式，无法执行压缩': '{} is not a PDF and cannot be compressed',
  '不支持的拆分模式: {}': 'Unknown way to split: {}',
  '{} 是动图，PDF 中只放入了第 1 帧': '{} is animated, the PDF shows its first frame',
  '压缩后的 PDF 校验失败，源文件未改动': 'The compressed PDF turned out damaged. The original is untouched',
  '这份 PDF 已经足够紧凑，没有可压缩的空间，输出与源文件相同': 'This PDF is as small as it gets, so the result is the same as the original',
  '无效的 PDF 总页数': 'Invalid number of pages',
  '请输入有效的页码范围（例如 1-3, 5, 8-10）': 'Type pages like 1-3, 5, 8-10',
  当前文档不存在匹配的奇数页: 'There are no odd pages',
  '文档仅 1 页，不存在偶数页': 'With a single page there are no even ones',
  '页码范围格式错误: "{}"': 'This is not a range of pages: "{}"',
  '页码必须为正整数: "{}"': 'This is not a page number: "{}"',
  '页码不能小于 1: "{}"': 'Pages start at 1: "{}"',
  '页码 "{}" 超出文档总页数 ({})': 'There is no page "{}", the last one is {}',
  '页码 {} 超出文档总页数 ({})': 'There is no page {}, the last one is {}',
  '起始页 {} 不能大于结束页 {}': 'The first page, {}, comes after the last, {}',
  '无法识别的页码表达式: "{}"': 'This is not a range of pages: "{}"',
  未选中任何有效页码: 'No pages are chosen',

  // Text and codes
  '内容不是十六进制：无法识别「{}」': 'This is not hexadecimal: “{}”',
  '十六进制的位数是奇数，内容可能不完整': 'There is an odd number of digits, so something may be missing',
  '内容不是 Base64：无法识别「{}」': 'This is not Base64: “{}”',
  'Base64 内容不完整，末尾缺少字符': 'The Base64 is incomplete, its end is missing',
  '解码后是二进制数据（例如图片或压缩包），不是文本': 'What is in there is not text but, say, a picture or an archive',
  'CSS 里的大括号不成对，请检查结果': 'The braces in this CSS do not match. Check the result',

  // Pictures
  '照片带有拍摄地点（GPS），结果中同样保留；分享前如需去掉，请打开“去掉拍摄信息”':
    'The photo says where it was taken, and so does the result. Switch on “Remove photo details” before sharing it, if you like',
  '这是 {} 帧的动图，{} 只保存了第 1 帧；要保留动画请选 GIF 或 WEBP': 'Of {} frames, {} keeps the first. GIF and WEBP keep the animation',
  '源文件共 {} 页，{} 只保存了第 1 页；要保留全部页请选 PDF 或 TIFF': 'Of {} pages, {} keeps the first. PDF and TIFF keep all',
  '已尽力压缩到 {} KB，仍大于目标 {} KB；请放宽目标，或先缩小尺寸': '{} KB is as small as it gets, not the {} KB you wanted. Allow more or make the picture smaller',
  '只降画质达不到目标体积，尺寸已从 {}×{} 缩小为 {}×{}': 'Less quality was not enough, so the picture went from {}×{} to {}×{}',
  '图片转换进程意外退出（{}），可能是图片过大、内存不足': 'The conversion stopped unexpectedly ({}). The picture may be too large for the memory',

  // Sound and film
  'FFmpeg 启动失败: {}': 'FFmpeg did not start: {}',
  'FFmpeg 退出码 {}: {}': 'FFmpeg stopped with code {}: {}',
  裁剪起始时间必须小于结束时间: 'The start has to come before the end',
  '裁剪从第 {} 秒开始，但片长只有 {} 秒': 'The start is at {} s, but it only lasts {} s',
  视频里没有可以截取的画面: 'There is no picture in this video',
  '第 {} 秒没有画面{}，已改为截取最后一帧': 'There is no picture at {} s{}, so the last one was taken',
  '（片长 {} 秒）': ' (it lasts {} s)',
  '这个文件里没有声音，无法提取音频': 'There is no sound in this file',
  '{} 不支持 {} kHz，已改用 {} kHz': '{} cannot do {} kHz, {} kHz was used instead',
  '这组采样率和声道下 {} 最高只支持 {}，已按 {} 输出': 'With these settings {} goes up to {}, so {} was used',
  '源文件有 {} 条音轨，只提取了 1 条': 'Of {} sound tracks one was taken',
  '{} 不能内嵌封面，封面图片未保留': '{} cannot hold a cover, so it was left out',
  '封面图片无法写入，已只保留声音': 'The cover could not be written, only the sound was kept',
  '{}不能直接放进 {}，已重新编码，不是无损换封装': '{} does not fit into {} as it is and was encoded anew, with a small loss',
  '{} 视频': '{} video',
  源视频: 'The video',
  '{} 不支持 {} 编码，已改用默认编码': '{} cannot hold {}, the usual codec was used',
  '部分音轨或字幕无法转换，只保留了主要的视频和音频': 'Some sound tracks or subtitles could not be converted, only the main ones were kept',
  '源文件有 {} 条视频轨，只保留了 1 条': 'Of {} video tracks one was kept',
  '{} 不能直接存放这些音轨，已转为 AAC：{}': '{} cannot hold these sound tracks, they became AAC: {}',
  '{} 只能放 1 条音轨，未保留：{}': '{} holds one sound track. Left out: {}',
  '{} 无法存放这些字幕，未保留：{}；要全部保留请选 MKV': '{} cannot hold these subtitles: {}. MKV keeps them all',

  // Text recognition
  'Windows 原生 OCR 未返回有效结果': 'Windows text recognition gave no answer',
  '当前 Windows 系统未安装离线 OCR 语言包（可在 Windows 设置 → 时间和语言 → 语言和区域 中添加中文/英文语言包），也未检测到 Tesseract':
    'Windows has no language pack for text recognition. Add one in Windows Settings, Time & language, Language & region. Tesseract was not found either',
  '当前系统未检测到离线 OCR 引擎（Linux/macOS 请安装 tesseract-ocr；Windows 10/11 可直接使用原生 Windows.Media.Ocr）':
    'There is no text recognition on this computer. Install tesseract-ocr on Linux or macOS; Windows 10 and 11 have it built in',
  'Windows 原生 OCR 识别失败：{}': 'Windows text recognition did not work: {}',
  未知错误: 'unknown error',
  'Tesseract OCR 执行失败 (exit {})': 'Tesseract did not finish (exit {})',
  '没有识别到任何文字，请确认图片清晰、方向正确，并选对了识别语言': 'No text was found. Is the picture sharp, the right way up and the language correct?',
  '只识别了前 {} 页，共有 {} 页；其余页请拆分后再识别': 'Only the first {} of {} pages were read. Split the file to read the rest',
  '请打开 Windows 设置 → 时间和语言 → 语言和区域，添加{}，并在它的“语言选项”里下载“光学字符识别”':
    'Open Windows Settings, Time & language, Language & region, add {} and download “Optical character recognition” in its language options',
  '或用管理员身份在 PowerShell 运行：Add-WindowsCapability -Online -Name "Language.OCR~~~{}~0.0.1.0"':
    'or run in PowerShell as administrator: Add-WindowsCapability -Online -Name "Language.OCR~~~{}~0.0.1.0"',
  '请在终端运行：brew install tesseract-lang': 'Run in the terminal: brew install tesseract-lang',
  '请重新运行 Tesseract 安装程序，勾选{}语言数据（{}）': 'Run the Tesseract installer again and tick {} ({})',
  '请安装语言包 tesseract-ocr-{}（Ubuntu / Debian：sudo apt install tesseract-ocr-{}）': 'Install tesseract-ocr-{} (Ubuntu and Debian: sudo apt install tesseract-ocr-{})',
  '没有安装英文 OCR 识别包，已改用{}识别包（也能识别英文）': 'The English language pack is missing, the one for {} was used and can read English too',
  '没有安装{} OCR 识别包，无法识别。{}': 'The language pack for {} is missing. {}',
  '没有安装中文 OCR 识别包，图片里的中文不会被识别。{}': 'The Chinese language pack is missing, so Chinese in the picture is not read. {}',
  简体中文: 'Simplified Chinese',
  繁体中文: 'Traditional Chinese',
  日文: 'Japanese',
  英文: 'English',

  // Components
  'FFmpeg 自动安装失败': 'Could not install FFmpeg',
  'FFmpeg 自动配置失败': 'Could not install FFmpeg',
  '7-Zip 自动安装失败': 'Could not install 7-Zip',
  '7-Zip 安装失败': 'Could not install 7-Zip',
  'ZIP 解压失败 (exit {})': 'Could not unpack the download (exit {})',
  '7zr 解压失败 (exit {})': 'Could not unpack the download (exit {})',
  '自动下载目前仅支持 Windows 静态包，macOS/Linux 请通过 Homebrew 或包管理器安装 ffmpeg': 'This works on Windows only. On macOS and Linux install ffmpeg with Homebrew or your package manager',
  '自动下载目前仅支持 Windows，macOS/Linux 请通过 brew install sevenzip 或 apt install 7zip 安装': 'This works on Windows only. Elsewhere run brew install sevenzip or apt install 7zip',
  '压缩包内未找到 ffmpeg.exe 或 ffprobe.exe': 'The download does not contain ffmpeg.exe and ffprobe.exe',
  '解压结果中未找到 {}': 'The download does not contain {}',
  '这一步要用 {}，这台电脑上还没有。到“设置”里的“转换用的组件”装上就能用': 'This needs {}, which is not on this computer yet. Install it in Settings under Components',
  '已下载 7z.exe，但运行校验失败': '7-Zip was downloaded but does not run',
  下载长时间没有响应: 'the download does not answer',
  'SHA-256 校验不匹配': 'the download does not match its checksum',
  '无法下载 {}（{}）': 'Could not download {} ({})',
};

const HAN = /[\u4e00-\u9fff]/;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Pattern {
  test: RegExp;
  english: string;
  /** Fits nearly everything, such as "{} files". */
  loose: boolean;
}

let patterns: Pattern[] | undefined;
/** Messages with the most fixed text come first. */
const allPatterns = () =>
  (patterns ??= Object.entries(ENGLISH)
    .filter(([zh]) => zh.includes('{}'))
    .sort(([a], [b]) => b.length - a.length)
    .map(([zh, english]) => ({
      test: new RegExp(`^${zh.split('{}').map(escaped).join('([\\s\\S]*?)')}$`),
      english,
      loose: zh.replace(/\{\}/g, '').length < 5,
    })));

/** Sentences and lists that were put together from several. */
const JOINTS = [['；', '; '], ['。', '. '], ['：', ': '], ['、', ', ']];

/** The English wording of a message of the engine. What is unknown, such as a file name, stays as it is. */
export function toEnglish(message: string): string {
  if (message in ENGLISH) return ENGLISH[message];
  if (!HAN.test(message) && !message.includes('、')) return message;
  const fill = (loose: boolean): string | null => {
    for (const pattern of allPatterns()) {
      const parts = pattern.loose === loose && pattern.test.exec(message)?.slice(1);
      if (parts) return pattern.english.replace(/\{\}/g, () => toEnglish(parts.shift()!));
    }
    return null;
  };
  const joint = () => {
    const found = JOINTS.find(([zh]) => message.includes(zh));
    return found ? message.split(found[0]).map(toEnglish).join(found[1]).trim() : null;
  };
  return fill(false) ?? joint() ?? fill(true) ?? message;
}
