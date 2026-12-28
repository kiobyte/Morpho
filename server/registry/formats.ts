import type {
  FormatCategory,
  FormatDefinition,
  SamplePreset,
} from '../../shared/types.js';

const definitions = [
  // ==================== IMAGE ====================
  {
    id: 'png',
    label: 'PNG',
    ext: 'png',
    category: 'image',
    mimeTypes: ['image/png'],
    descriptionZh: '不损失画质，能透明，适合截图和图标',
    descriptionEn: 'Keeps every pixel and transparency, good for screenshots and icons',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
    lossless: true,
  },
  {
    id: 'jpg',
    label: 'JPG',
    ext: 'jpg',
    aliases: ['jpeg', 'jpe', 'jfif'],
    category: 'image',
    mimeTypes: ['image/jpeg'],
    descriptionZh: '哪里都能打开，适合照片',
    descriptionEn: 'Opens everywhere, good for photos',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
  },
  {
    id: 'webp',
    label: 'WEBP',
    ext: 'webp',
    category: 'image',
    mimeTypes: ['image/webp'],
    descriptionZh: '比 JPG 小，能透明，网页都支持',
    descriptionEn: 'Smaller than JPG, can be transparent, works on every website',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
  },
  {
    id: 'avif',
    label: 'AVIF',
    ext: 'avif',
    category: 'image',
    mimeTypes: ['image/avif'],
    descriptionZh: '同样清楚，体积最小，压缩要多等一会儿',
    descriptionEn: 'The smallest at the same quality, takes longer to make',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
  },
  {
    id: 'gif',
    label: 'GIF',
    ext: 'gif',
    category: 'image',
    mimeTypes: ['image/gif'],
    descriptionZh: '会动的小图，最多 256 色',
    descriptionEn: 'Small moving pictures, up to 256 colours',
    canInput: true,
    canOutput: true,
    engine: 'Sharp / FFmpeg',
    animated: true,
  },
  {
    id: 'tiff',
    label: 'TIFF',
    ext: 'tiff',
    aliases: ['tif'],
    category: 'image',
    mimeTypes: ['image/tiff'],
    descriptionZh: '不损失画质，印刷和扫描常用',
    descriptionEn: 'Keeps every pixel, common in print and scanning',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    lossless: true,
  },
  {
    id: 'bmp',
    label: 'BMP',
    ext: 'bmp',
    category: 'image',
    mimeTypes: ['image/bmp', 'image/x-ms-bmp'],
    descriptionZh: '不压缩的老格式，文件很大',
    descriptionEn: 'An old format without compression, so files are large',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg / Mutabo BMP',
    lossless: true,
  },
  {
    id: 'ico',
    label: 'ICO',
    ext: 'ico',
    category: 'image',
    mimeTypes: ['image/x-icon', 'image/vnd.microsoft.icon'],
    descriptionZh: '网站和 Windows 程序的图标，一份里有多种尺寸',
    descriptionEn: 'Icons for websites and Windows programs, several sizes in one',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo ICO Packer',
    recommended: true,
  },
  {
    id: 'svg',
    label: 'SVG',
    ext: 'svg',
    category: 'image',
    mimeTypes: ['image/svg+xml'],
    descriptionZh: '可包含矢量路径和位图。SVG 转 SVG 会精简原文件的代码',
    descriptionEn: 'Can contain vector paths and bitmaps. Choose SVG again to optimize the markup.',
    canInput: true,
    canOutput: true,
    engine: 'SVGO / Sharp',
  },
  {
    id: 'heif',
    label: 'HEIF',
    ext: 'heif',
    aliases: ['heic', 'hif'],
    category: 'image',
    mimeTypes: ['image/heif', 'image/heic'],
    descriptionZh: 'iPhone 拍的照片，很多软件打不开',
    descriptionEn: 'Photos from an iPhone, which many programs cannot open',
    canInput: true,
    canOutput: false,
    engine: 'Sharp / FFmpeg',
  },
  {
    id: 'tga',
    label: 'TGA',
    ext: 'tga',
    category: 'image',
    mimeTypes: ['image/x-tga'],
    descriptionZh: '游戏贴图和影视后期用的图',
    descriptionEn: 'Textures for games and film work',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'ppm',
    label: 'PPM',
    ext: 'ppm',
    category: 'image',
    mimeTypes: ['image/x-portable-pixmap'],
    descriptionZh: '最简单的像素图，程序处理时用',
    descriptionEn: 'The simplest pixel image, for programs',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'qoi',
    label: 'QOI',
    ext: 'qoi',
    category: 'image',
    mimeTypes: ['image/qoi'],
    descriptionZh: '不损失画质，读写特别快',
    descriptionEn: 'Keeps every pixel, very fast to read and write',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    lossless: true,
  },
  {
    id: 'jp2',
    label: 'JP2',
    ext: 'jp2',
    aliases: ['j2k'],
    category: 'image',
    mimeTypes: ['image/jp2'],
    descriptionZh: 'JPEG 2000，电影放映和医学影像常用',
    descriptionEn: 'JPEG 2000, used in cinemas and medical imaging',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (OpenJPEG)',
  },
  {
    id: 'psd',
    label: 'PSD',
    ext: 'psd',
    aliases: ['psb'],
    category: 'image',
    mimeTypes: ['image/vnd.adobe.photoshop'],
    descriptionZh: 'Photoshop 设计稿，转出来的是合并后的画面',
    descriptionEn: 'Photoshop files, converted the way they look with all layers',
    canInput: true,
    canOutput: false,
    engine: 'Mutabo + Sharp',
  },
  {
    id: 'raw',
    label: 'RAW',
    ext: 'dng',
    aliases: ['cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'orf', 'rw2', 'raf', 'pef', 'srw', '3fr', 'erf', 'kdc', 'dcr', 'mrw', 'x3f', 'raw'],
    category: 'image',
    mimeTypes: ['image/x-adobe-dng', 'image/x-canon-cr2', 'image/x-canon-cr3', 'image/x-nikon-nef', 'image/x-sony-arw'],
    descriptionZh: '相机原片，取出相机自己存在里面的照片',
    descriptionEn: 'Camera originals, converted through the photo that the camera put into them',
    canInput: true,
    canOutput: false,
    engine: 'Mutabo + Sharp',
  },
  {
    id: 'ascii',
    label: 'ASCII ART',
    ext: 'txt',
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '用字符拼出来的画，可以贴进聊天和代码',
    descriptionEn: 'A picture made of characters, to paste into chats and code',
    canInput: false,
    canOutput: true,
    engine: 'Mutabo Luminance Map',
  },

  // ==================== VIDEO ====================
  {
    id: 'mp4',
    label: 'MP4',
    ext: 'mp4',
    aliases: ['f4v'],
    category: 'video',
    mimeTypes: ['video/mp4'],
    descriptionZh: '哪里都能播，发给别人首选',
    descriptionEn: 'Plays everywhere, the one to send to others',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    recommended: true,
  },
  {
    id: 'webm',
    label: 'WEBM',
    ext: 'webm',
    category: 'video',
    mimeTypes: ['video/webm'],
    descriptionZh: '适合放在网页里，不用付专利费',
    descriptionEn: 'Made for web pages, free of patent fees',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    recommended: true,
  },
  {
    id: 'mkv',
    label: 'MKV',
    ext: 'mkv',
    category: 'video',
    mimeTypes: ['video/x-matroska'],
    descriptionZh: '能装多条音轨和字幕',
    descriptionEn: 'Holds several sound tracks and subtitles',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'mov',
    label: 'MOV',
    ext: 'mov',
    aliases: ['qt'],
    category: 'video',
    mimeTypes: ['video/quicktime'],
    descriptionZh: '苹果电脑剪辑常用',
    descriptionEn: 'Common for editing on a Mac',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'avi',
    label: 'AVI',
    ext: 'avi',
    category: 'video',
    mimeTypes: ['video/x-msvideo'],
    descriptionZh: '老式 Windows 视频，旧设备能放',
    descriptionEn: 'Old Windows video, for old devices',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'flv',
    label: 'FLV',
    ext: 'flv',
    category: 'video',
    mimeTypes: ['video/x-flv'],
    descriptionZh: 'Flash 时代的网络视频',
    descriptionEn: 'Web video from the days of Flash',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'apng',
    label: 'APNG',
    ext: 'apng',
    category: 'video',
    mimeTypes: ['image/apng'],
    descriptionZh: '全彩、能透明的动图，比 GIF 清楚',
    descriptionEn: 'Moving pictures in full colour with transparency, clearer than GIF',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    animated: true,
  },
  {
    id: 'wmv',
    label: 'WMV',
    ext: 'wmv',
    aliases: ['asf'],
    category: 'video',
    mimeTypes: ['video/x-ms-wmv'],
    descriptionZh: 'Windows 自带播放器用的视频',
    descriptionEn: 'Video for the player that comes with Windows',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (wmv2)',
  },
  {
    id: 'ogv',
    label: 'OGV',
    ext: 'ogv',
    category: 'video',
    mimeTypes: ['video/ogg'],
    descriptionZh: '开源的老网页视频',
    descriptionEn: 'Older open web video',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libtheora)',
  },
  {
    id: 'm4v',
    label: 'M4V',
    ext: 'm4v',
    category: 'video',
    mimeTypes: ['video/x-m4v'],
    descriptionZh: 'iTunes 和苹果设备用的视频',
    descriptionEn: 'Video for iTunes and Apple devices',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'mpegts',
    label: 'TS',
    ext: 'ts',
    aliases: ['m2ts', 'mts'],
    category: 'video',
    mimeTypes: ['video/mp2t'],
    descriptionZh: '电视录像和直播切片',
    descriptionEn: 'TV recordings and pieces of live streams',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (mpegts)',
  },
  {
    id: '3gp',
    label: '3GP',
    ext: '3gp',
    aliases: ['3g2'],
    category: 'video',
    mimeTypes: ['video/3gpp'],
    descriptionZh: '老式手机的视频，很小',
    descriptionEn: 'Video for old phones, very small',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'mpg',
    label: 'MPG',
    ext: 'mpg',
    aliases: ['mpeg', 'mpe', 'm1v', 'm2v', 'vob', 'mod'],
    category: 'video',
    mimeTypes: ['video/mpeg'],
    descriptionZh: 'DVD、VCD 和老摄像机的视频',
    descriptionEn: 'Video from DVDs, VCDs and old camcorders',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
  },
  {
    id: 'rmvb',
    label: 'RMVB',
    ext: 'rmvb',
    aliases: ['rm'],
    category: 'video',
    mimeTypes: ['application/vnd.rn-realmedia-vbr', 'application/vnd.rn-realmedia'],
    descriptionZh: '早年下载的影视文件',
    descriptionEn: 'Films and series downloaded long ago',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
  },
  {
    id: 'mxf',
    label: 'MXF',
    ext: 'mxf',
    category: 'video',
    mimeTypes: ['application/mxf'],
    descriptionZh: '专业摄像机和电视台用的视频',
    descriptionEn: 'Video from professional cameras and TV stations',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
  },

  // ==================== AUDIO ====================
  {
    id: 'mp3',
    label: 'MP3',
    ext: 'mp3',
    category: 'audio',
    mimeTypes: ['audio/mpeg'],
    descriptionZh: '哪里都能放，听歌和录音都行',
    descriptionEn: 'Plays everywhere, for music and recordings',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libmp3lame)',
    recommended: true,
  },
  {
    id: 'wav',
    label: 'WAV',
    ext: 'wav',
    category: 'audio',
    mimeTypes: ['audio/wav', 'audio/x-wav'],
    descriptionZh: '不压缩的原始声音，适合剪辑',
    descriptionEn: 'Uncompressed sound, good for editing',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (PCM)',
    recommended: true,
    lossless: true,
  },
  {
    id: 'flac',
    label: 'FLAC',
    ext: 'flac',
    category: 'audio',
    mimeTypes: ['audio/flac', 'audio/x-flac'],
    descriptionZh: '不损失音质，大约是 WAV 的一半大',
    descriptionEn: 'Keeps the full sound at about half the size of WAV',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (FLAC)',
    recommended: true,
    lossless: true,
  },
  {
    id: 'aac',
    label: 'AAC',
    ext: 'aac',
    category: 'audio',
    mimeTypes: ['audio/aac'],
    descriptionZh: '比 MP3 小一点，手机都支持',
    descriptionEn: 'A little smaller than MP3, works on every phone',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (AAC)',
  },
  {
    id: 'm4a',
    label: 'M4A',
    ext: 'm4a',
    aliases: ['m4b', 'm4r'],
    category: 'audio',
    mimeTypes: ['audio/mp4', 'audio/x-m4a'],
    descriptionZh: '苹果设备常用的音频',
    descriptionEn: 'Common on Apple devices',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (AAC)',
  },
  {
    id: 'ogg',
    label: 'OGG',
    ext: 'ogg',
    aliases: ['oga', 'spx'],
    category: 'audio',
    mimeTypes: ['audio/ogg'],
    descriptionZh: '开源音频，游戏里常用',
    descriptionEn: 'Open audio, common in games',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libvorbis)',
  },
  {
    id: 'opus',
    label: 'OPUS',
    ext: 'opus',
    category: 'audio',
    mimeTypes: ['audio/opus'],
    descriptionZh: '体积最小，声音最清楚，适合语音',
    descriptionEn: 'The clearest sound at the smallest size, good for speech',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libopus)',
    recommended: true,
  },
  {
    id: 'aiff',
    label: 'AIFF',
    ext: 'aiff',
    aliases: ['aif', 'aifc'],
    category: 'audio',
    mimeTypes: ['audio/aiff', 'audio/x-aiff'],
    descriptionZh: '不压缩，苹果音乐软件常用',
    descriptionEn: 'Uncompressed, common in music software on a Mac',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    lossless: true,
  },
  {
    id: 'ac3',
    label: 'AC3',
    ext: 'ac3',
    aliases: ['eac3', 'ec3'],
    category: 'audio',
    mimeTypes: ['audio/ac3'],
    descriptionZh: '影碟和家庭影院的多声道声音',
    descriptionEn: 'Surround sound for discs and home cinemas',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'wma',
    label: 'WMA',
    ext: 'wma',
    category: 'audio',
    mimeTypes: ['audio/x-ms-wma'],
    descriptionZh: '老式 Windows 音频',
    descriptionEn: 'Old Windows audio',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (wmav2)',
  },
  {
    id: 'mp2',
    label: 'MP2',
    ext: 'mp2',
    category: 'audio',
    mimeTypes: ['audio/mpeg'],
    descriptionZh: '广播电台和电视台用的音频',
    descriptionEn: 'Audio for radio and TV stations',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (mp2)',
  },
  {
    id: 'amr',
    label: 'AMR',
    ext: 'amr',
    category: 'audio',
    mimeTypes: ['audio/amr'],
    descriptionZh: '老式手机的通话录音，非常小',
    descriptionEn: 'Call recordings from old phones, very small',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (AMR-NB)',
  },
  {
    id: 'ape',
    label: 'APE',
    ext: 'ape',
    category: 'audio',
    mimeTypes: ['audio/x-ape'],
    descriptionZh: '无损音乐，不少播放器放不了',
    descriptionEn: 'Lossless music that many players cannot play',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
    lossless: true,
  },
  {
    id: 'wv',
    label: 'WV',
    ext: 'wv',
    category: 'audio',
    mimeTypes: ['audio/x-wavpack'],
    descriptionZh: 'WavPack 无损音乐',
    descriptionEn: 'Lossless music in WavPack',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
    lossless: true,
  },
  {
    id: 'dsf',
    label: 'DSD',
    ext: 'dsf',
    aliases: ['dff'],
    category: 'audio',
    mimeTypes: ['audio/x-dsf', 'audio/x-dff'],
    descriptionZh: 'SACD 唱片那种高规格音乐',
    descriptionEn: 'Music as on SACDs',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
    lossless: true,
  },
  {
    id: 'caf',
    label: 'CAF',
    ext: 'caf',
    category: 'audio',
    mimeTypes: ['audio/x-caf'],
    descriptionZh: '苹果电脑录音和铃声用的声音',
    descriptionEn: 'Recordings and ringtones from Apple computers',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
  },
  {
    id: 'mka',
    label: 'MKA',
    ext: 'mka',
    category: 'audio',
    mimeTypes: ['audio/x-matroska'],
    descriptionZh: '只有声音的 MKV',
    descriptionEn: 'An MKV with nothing but sound',
    canInput: true,
    canOutput: false,
    engine: 'FFmpeg',
  },

  // ==================== DATA & SPREADSHEET ====================
  {
    id: 'json',
    label: 'JSON',
    ext: 'json',
    aliases: ['json5', 'jsonc', 'geojson'],
    category: 'data',
    mimeTypes: ['application/json'],
    descriptionZh: '程序之间传数据最常用',
    descriptionEn: 'The usual way programs exchange data',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Data AST',
    recommended: true,
  },
  {
    id: 'yaml',
    label: 'YAML',
    ext: 'yaml',
    aliases: ['yml'],
    category: 'data',
    mimeTypes: ['application/x-yaml', 'text/yaml'],
    descriptionZh: '配置文件，人看着最舒服',
    descriptionEn: 'Settings files that are easy to read',
    canInput: true,
    canOutput: true,
    engine: 'js-yaml',
    recommended: true,
  },
  {
    id: 'toml',
    label: 'TOML',
    ext: 'toml',
    category: 'data',
    mimeTypes: ['application/toml'],
    descriptionZh: '写起来简单、不会有歧义的配置文件',
    descriptionEn: 'Settings files that are simple and unambiguous',
    canInput: true,
    canOutput: true,
    engine: 'smol-toml',
    recommended: true,
  },
  {
    id: 'xml',
    label: 'XML',
    ext: 'xml',
    category: 'data',
    mimeTypes: ['application/xml', 'text/xml'],
    descriptionZh: '带标签的数据，企业系统常用',
    descriptionEn: 'Data in tags, common in business systems',
    canInput: true,
    canOutput: true,
    engine: 'fast-xml-parser',
  },
  {
    id: 'csv',
    label: 'CSV',
    ext: 'csv',
    category: 'data',
    mimeTypes: ['text/csv'],
    descriptionZh: '表格，Excel 和数据库都能导入',
    descriptionEn: 'Tables that Excel and databases can import',
    canInput: true,
    canOutput: true,
    engine: 'PapaParse',
    recommended: true,
  },
  {
    id: 'tsv',
    label: 'TSV',
    ext: 'tsv',
    category: 'data',
    mimeTypes: ['text/tab-separated-values'],
    descriptionZh: '用制表符分开的表格，内容里有逗号也不乱',
    descriptionEn: 'Tables split by tabs, safe when the text has commas',
    canInput: true,
    canOutput: true,
    engine: 'PapaParse',
  },
  {
    id: 'xlsx',
    label: 'XLSX',
    ext: 'xlsx',
    aliases: ['xls', 'ods', 'xlsm', 'xlsb', 'xltx', 'et'],
    category: 'data',
    mimeTypes: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
    ],
    descriptionZh: 'Excel 表格',
    descriptionEn: 'Excel workbook',
    canInput: true,
    canOutput: true,
    engine: 'SheetJS (xlsx)',
    recommended: true,
  },
  {
    id: 'ndjson',
    label: 'NDJSON',
    ext: 'ndjson',
    aliases: ['jsonl'],
    category: 'data',
    mimeTypes: ['application/x-ndjson'],
    descriptionZh: '一行一条的 JSON，日志和数据集常用',
    descriptionEn: 'One JSON record per line, common for logs and data sets',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Data AST',
  },
  {
    id: 'ini',
    label: 'INI',
    ext: 'ini',
    aliases: ['cfg', 'conf'],
    category: 'data',
    mimeTypes: ['text/plain'],
    descriptionZh: '分成小节的老式配置文件',
    descriptionEn: 'Older settings files split into sections',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo INI Parser',
  },
  {
    id: 'env',
    label: '.ENV',
    ext: 'env',
    category: 'data',
    mimeTypes: ['text/plain'],
    descriptionZh: '环境变量文件',
    descriptionEn: 'Environment variables',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo ENV Engine',
  },
  {
    id: 'sql',
    label: 'SQL',
    ext: 'sql',
    category: 'code',
    mimeTypes: ['application/sql', 'text/plain'],
    descriptionZh: '建表和插入数据的语句，可以直接执行',
    descriptionEn: 'Statements that create a table and fill it, ready to run',
    canInput: false,
    canOutput: true,
    engine: 'Mutabo SQL Builder',
  },
  {
    id: 'ts',
    label: 'TS TYPES',
    ext: 'ts',
    category: 'code',
    mimeTypes: ['text/typescript', 'text/plain'],
    descriptionZh: '按数据写好的 TypeScript 类型',
    descriptionEn: 'TypeScript types written from your data',
    canInput: false,
    canOutput: true,
    engine: 'Mutabo Type Infer',
  },

  // ==================== DOCUMENT & SUBTITLES ====================
  {
    id: 'md',
    label: 'MARKDOWN',
    ext: 'md',
    aliases: ['markdown', 'mdx'],
    category: 'document',
    mimeTypes: ['text/markdown'],
    descriptionZh: '简单标记的文档，写笔记和说明用',
    descriptionEn: 'Text with light markup, for notes and instructions',
    canInput: true,
    canOutput: true,
    engine: 'Marked / Turndown',
    recommended: true,
  },
  {
    id: 'html',
    label: 'HTML',
    ext: 'html',
    aliases: ['htm'],
    category: 'document',
    mimeTypes: ['text/html'],
    descriptionZh: '网页，浏览器直接打开',
    descriptionEn: 'A web page that opens in any browser',
    canInput: true,
    canOutput: true,
    engine: 'Marked / Mutabo HTML',
    recommended: true,
  },
  {
    id: 'pdf',
    label: 'PDF',
    ext: 'pdf',
    category: 'document',
    mimeTypes: ['application/pdf'],
    descriptionZh: '版面不会乱，适合发送和打印',
    descriptionEn: 'The layout stays put, good for sending and printing',
    canInput: true,
    canOutput: true,
    engine: 'Chromium Print / pdf-lib',
    recommended: true,
  },
  {
    id: 'docx',
    label: 'DOCX',
    ext: 'docx',
    aliases: ['docm', 'dotx'],
    category: 'document',
    mimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    descriptionZh: 'Word 文档，可以接着改',
    descriptionEn: 'A Word document you can keep editing',
    canInput: true,
    canOutput: true,
    engine: 'docx / Mammoth',
    recommended: true,
  },
  {
    id: 'pptx',
    label: 'PPTX',
    ext: 'pptx',
    aliases: ['ppt', 'pps', 'ppsx', 'pptm', 'potx', 'dps', 'odp'],
    category: 'document',
    mimeTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    descriptionZh: 'PowerPoint 幻灯片，读取要装 LibreOffice',
    descriptionEn: 'PowerPoint slides, needs LibreOffice to be read',
    canInput: true,
    canOutput: false,
    engine: 'LibreOffice Bridge',
  },
  {
    id: 'doc',
    label: 'DOC',
    ext: 'doc',
    aliases: ['wps'],
    category: 'document',
    mimeTypes: ['application/msword'],
    descriptionZh: '老版 Word 文档，读取要装 LibreOffice',
    descriptionEn: 'Old Word documents, needs LibreOffice to be read',
    canInput: true,
    canOutput: false,
    engine: 'LibreOffice Bridge',
  },
  {
    id: 'odt',
    label: 'ODT',
    ext: 'odt',
    category: 'document',
    mimeTypes: ['application/vnd.oasis.opendocument.text'],
    descriptionZh: 'OpenOffice 和 LibreOffice 的文档',
    descriptionEn: 'Documents from OpenOffice and LibreOffice',
    canInput: true,
    canOutput: false,
    engine: 'LibreOffice Bridge',
  },
  {
    id: 'rtf',
    label: 'RTF',
    ext: 'rtf',
    category: 'document',
    mimeTypes: ['application/rtf', 'text/rtf'],
    descriptionZh: '各种写字软件都能打开的文档',
    descriptionEn: 'Documents that every word processor opens',
    canInput: true,
    canOutput: false,
    engine: 'Mutabo Native RTF / LibreOffice',
  },
  {
    id: 'epub',
    label: 'EPUB',
    ext: 'epub',
    category: 'document',
    mimeTypes: ['application/epub+zip'],
    descriptionZh: '电子书，可以变成 PDF 或 Word',
    descriptionEn: 'E-books, can become PDF or Word',
    canInput: true,
    canOutput: false,
    engine: 'Mutabo Text Engine',
  },
  {
    id: 'txt',
    label: 'TXT',
    ext: 'txt',
    aliases: ['log', 'text'],
    category: 'document',
    mimeTypes: ['text/plain'],
    descriptionZh: '只有文字，没有格式',
    descriptionEn: 'Just the words, no formatting',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Text Engine',
  },
  {
    id: 'srt',
    label: 'SRT',
    ext: 'srt',
    category: 'document',
    mimeTypes: ['application/x-subrip', 'text/plain'],
    descriptionZh: '最通用的字幕，播放器都认',
    descriptionEn: 'The most common subtitles, read by every player',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Subtitle AST',
  },
  {
    id: 'vtt',
    label: 'WEBVTT',
    ext: 'vtt',
    category: 'document',
    mimeTypes: ['text/vtt'],
    descriptionZh: '网页视频用的字幕',
    descriptionEn: 'Subtitles for video on web pages',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Subtitle AST',
  },
  {
    id: 'ass',
    label: 'ASS',
    ext: 'ass',
    aliases: ['ssa'],
    category: 'document',
    mimeTypes: ['text/x-ssa', 'text/plain'],
    descriptionZh: '能带颜色和特效的字幕',
    descriptionEn: 'Subtitles with colours and effects',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Subtitle AST',
  },

  // ==================== ARCHIVE ====================
  {
    id: 'zip',
    label: 'ZIP',
    ext: 'zip',
    aliases: ['cbz'],
    category: 'archive',
    mimeTypes: ['application/zip'],
    descriptionZh: '哪里都能解开的压缩包',
    descriptionEn: 'An archive that opens everywhere',
    canInput: true,
    canOutput: true,
    engine: 'JSZip',
    recommended: true,
  },
  {
    id: 'tar',
    label: 'TAR',
    ext: 'tar',
    category: 'archive',
    mimeTypes: ['application/x-tar'],
    descriptionZh: '只打包不压缩，Linux 常用',
    descriptionEn: 'Bundles files without compressing, common on Linux',
    canInput: true,
    canOutput: true,
    engine: 'node-tar',
  },
  {
    id: 'targz',
    label: 'TAR.GZ',
    ext: 'tar.gz',
    aliases: ['tgz'],
    category: 'archive',
    mimeTypes: ['application/gzip', 'application/x-gzip'],
    descriptionZh: 'Linux 上最常见的压缩包',
    descriptionEn: 'The usual archive on Linux',
    canInput: true,
    canOutput: true,
    engine: 'node-tar + zlib',
    recommended: true,
  },
  {
    id: 'gz',
    label: 'GZIP',
    ext: 'gz',
    category: 'archive',
    mimeTypes: ['application/gzip'],
    descriptionZh: '只压缩一个文件',
    descriptionEn: 'Compresses a single file',
    canInput: true,
    canOutput: true,
    engine: 'Node zlib',
  },
  {
    id: '7z',
    label: '7Z',
    ext: '7z',
    aliases: ['cb7'],
    category: 'archive',
    mimeTypes: ['application/x-7z-compressed'],
    descriptionZh: '压得比 ZIP 更小',
    descriptionEn: 'Smaller than ZIP',
    canInput: true,
    canOutput: true,
    engine: '7-Zip',
    recommended: true,
  },
  {
    id: 'rar',
    label: 'RAR',
    ext: 'rar',
    aliases: ['cbr'],
    category: 'archive',
    mimeTypes: ['application/vnd.rar', 'application/x-rar-compressed'],
    descriptionZh: 'WinRAR 压缩包，可以解开换成别的',
    descriptionEn: 'WinRAR archives, can be unpacked into other kinds',
    canInput: true,
    canOutput: false,
    engine: '7-Zip',
  },
  {
    id: 'xz',
    label: 'XZ',
    ext: 'xz',
    aliases: ['txz'],
    category: 'archive',
    mimeTypes: ['application/x-xz'],
    descriptionZh: 'Linux 软件常用的压缩包，压得很小',
    descriptionEn: 'Common for Linux software, packed very small',
    canInput: true,
    canOutput: false,
    engine: '7-Zip',
  },
  {
    id: 'bz2',
    label: 'BZIP2',
    ext: 'bz2',
    aliases: ['tbz2', 'tbz'],
    category: 'archive',
    mimeTypes: ['application/x-bzip2'],
    descriptionZh: '老一些的 Linux 压缩包',
    descriptionEn: 'Older archives from Linux',
    canInput: true,
    canOutput: false,
    engine: '7-Zip',
  },
  {
    id: 'zst',
    label: 'ZSTD',
    ext: 'zst',
    aliases: ['tzst'],
    category: 'archive',
    mimeTypes: ['application/zstd'],
    descriptionZh: '解得很快的新式压缩包',
    descriptionEn: 'Newer archives that unpack very quickly',
    canInput: true,
    canOutput: false,
    engine: 'Node zlib',
  },
  {
    id: 'iso',
    label: 'ISO',
    ext: 'iso',
    category: 'archive',
    mimeTypes: ['application/x-iso9660-image'],
    descriptionZh: '光盘镜像，可以取出里面的文件',
    descriptionEn: 'Disc images, to get the files out of',
    canInput: true,
    canOutput: false,
    engine: '7-Zip',
  },
  {
    id: 'cab',
    label: 'CAB',
    ext: 'cab',
    category: 'archive',
    mimeTypes: ['application/vnd.ms-cab-compressed'],
    descriptionZh: 'Windows 安装文件里的压缩包',
    descriptionEn: 'Archives that Windows installers use',
    canInput: true,
    canOutput: false,
    engine: '7-Zip',
  },

  // ==================== CODE & ENCODING ====================
  {
    id: 'base64',
    label: 'BASE64',
    ext: 'b64.txt',
    aliases: ['b64'],
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '把文件写成一串文字，也能还原',
    descriptionEn: 'Writes a file as text, and back again',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Codec',
  },
  {
    id: 'datauri',
    label: 'DATA URI',
    ext: 'uri.txt',
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '把文件直接写进网页或样式里',
    descriptionEn: 'Puts a file right into a page or stylesheet',
    canInput: false,
    canOutput: true,
    engine: 'Mutabo Codec',
  },
  {
    id: 'hex',
    label: 'HEX DUMP',
    ext: 'hex.txt',
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '把每个字节写成十六进制',
    descriptionEn: 'Writes every byte in hexadecimal',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo Codec',
  },
  {
    id: 'hash',
    label: 'CHECKSUM',
    ext: 'checksum.json',
    category: 'code',
    mimeTypes: ['application/json'],
    descriptionZh: '核对文件有没有变过的指纹',
    descriptionEn: 'Fingerprints to check that a file has not changed',
    canInput: false,
    canOutput: true,
    engine: 'Node Crypto',
  },
  {
    id: 'css',
    label: 'CSS',
    ext: 'css',
    category: 'code',
    mimeTypes: ['text/css'],
    descriptionZh: '网页样式表，可以压缩或排整齐',
    descriptionEn: 'Stylesheets, made compact or tidy',
    canInput: true,
    canOutput: true,
    engine: 'Mutabo CSS Formatter',
  },
] as const satisfies readonly FormatDefinition[];

// Keep literal IDs and direction flags for checking the matrix, but let callers look up arbitrary user input.
type Entry = (typeof definitions)[number];
type InputId = Extract<Entry, { canInput: true }>['id'];
type OutputId = Extract<Entry, { canOutput: true }>['id'];
type BidirectionalId = InputId & OutputId;
export const FORMAT_REGISTRY: FormatDefinition[] = [...definitions];

const IMAGE_INPUTS: InputId[] = ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico', 'svg', 'heif', 'tga', 'ppm', 'qoi', 'jp2', 'psd', 'raw'];
const OPTIMIZABLE_IMAGES: BidirectionalId[] = ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'svg'];
const IMAGE_OUTPUTS: OutputId[] = ['webp', 'avif', 'png', 'jpg', 'gif', 'ico', 'tiff', 'bmp', 'tga', 'ppm', 'qoi', 'jp2', 'pdf', 'svg', 'txt', 'md', 'docx', 'ascii', 'base64', 'datauri', 'hash'];
const OLD_VIDEO_INPUTS: InputId[] = ['mpg', 'rmvb', 'mxf'];
const RARE_AUDIO_INPUTS: InputId[] = ['ape', 'wv', 'dsf', 'caf', 'mka'];

const VIDEO_INPUTS: BidirectionalId[] = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp'];
const VIDEO_ONLY_OUTPUTS: OutputId[] = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp', 'gif', 'webp', 'apng'];
const AUDIO_ALL: BidirectionalId[] = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr'];
const VIDEO_FRAME_OUTPUTS: OutputId[] = ['png', 'jpg', 'bmp', 'tiff'];

const DATA_INPUTS: BidirectionalId[] = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'xlsx', 'ndjson', 'ini', 'env'];
const DATA_OUTPUTS: OutputId[] = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'xlsx', 'ndjson', 'ini', 'env', 'html', 'md', 'pdf', 'txt', 'sql', 'ts'];

/**
 * Exhaustive, 100% domain-pure conversion matrix:
 * Every listed target is genuinely convertible by our local engines;
 * impossible cross-domain paths (e.g. PDF -> audio, audio -> image, image -> audio) NEVER appear.
 */
function buildConversionMap(): Record<string, string[]> {
  const map: Partial<Record<InputId, OutputId[]>> = {};

  // 1. Images -> All raster formats + PDF/SVG/OCR(TXT/MD/DOCX)/ASCII/Base64/DataURI (+ Video/APNG for animated GIF)
  for (const src of IMAGE_INPUTS) {
    const extra: OutputId[] = src === 'gif' ? ['mp4', 'webm', 'mov', 'mkv', 'apng'] : [];
    const ordered = [...IMAGE_OUTPUTS.filter((t) => t !== src), ...extra];
    // Allow same-format re-encoding/optimization at the end of core formats for optimizable formats
    const same = OPTIMIZABLE_IMAGES.find((id) => id === src);
    if (same) ordered.push(same);
    map[src] = Array.from(new Set(ordered));
  }

  // 2. Video (with audio track) -> All Video + Animated + Extract Audio + Extract Frame
  for (const src of VIDEO_INPUTS) {
    const ordered = [
      ...VIDEO_ONLY_OUTPUTS.filter((t) => t !== src),
      ...AUDIO_ALL,
      ...VIDEO_FRAME_OUTPUTS,
      src, // same-format transcode / compress / resize
    ];
    map[src] = Array.from(new Set(ordered));
  }
  for (const src of OLD_VIDEO_INPUTS) map[src] = [...VIDEO_ONLY_OUTPUTS, ...AUDIO_ALL, ...VIDEO_FRAME_OUTPUTS];

  // Animated PNG (silent image animation) -> Video / Animated / Static image frames (NO audio extraction!)
  map['apng'] = [
    'gif',
    'webp',
    'mp4',
    'webm',
    'mkv',
    'mov',
    'avi',
    'flv',
    'png',
    'jpg',
    'avif',
    'tiff',
    'bmp',
    'ico',
  ];

  // 3. Audio -> Strictly Audio formats ONLY
  for (const src of AUDIO_ALL) {
    map[src] = [...AUDIO_ALL.filter((t) => t !== src), src];
  }
  for (const src of RARE_AUDIO_INPUTS) map[src] = [...AUDIO_ALL];

  // 4. Structured Data & Spreadsheets -> All Data/Table formats + HTML/MD/PDF/TXT/SQL/TS
  for (const src of DATA_INPUTS) {
    map[src] = [...DATA_OUTPUTS.filter((t) => t !== src), src];
  }

  // 5. Documents -> Strictly Document + Rendered Page Images (PDF/HTML) + Structured Text JSON (+ PDF self-route for Compress/Split)
  map['pdf'] = ['docx', 'md', 'html', 'txt', 'json', 'png', 'jpg', 'webp', 'avif', 'tiff', 'bmp', 'pdf'];
  map['docx'] = ['pdf', 'md', 'html', 'txt', 'json'];
  map['pptx'] = ['pdf', 'png', 'jpg', 'webp', 'txt', 'md'];
  map['doc'] = ['pdf', 'docx', 'md', 'html', 'txt'];
  map['odt'] = ['pdf', 'docx', 'md', 'html', 'txt'];
  map['rtf'] = ['txt', 'md', 'html', 'pdf', 'docx'];
  map['epub'] = ['pdf', 'docx', 'md', 'html', 'txt'];
  map['md'] = ['pdf', 'docx', 'html', 'txt', 'json'];
  map['html'] = ['pdf', 'docx', 'md', 'txt', 'png', 'jpg', 'webp'];
  map['txt'] = ['pdf', 'docx', 'md', 'html', 'json'];

  // 6. Subtitles -> All subtitle formats + Transcript/Table exports
  map['srt'] = ['vtt', 'ass', 'txt', 'csv', 'json', 'html'];
  map['vtt'] = ['srt', 'ass', 'txt', 'csv', 'json', 'html'];
  map['ass'] = ['srt', 'vtt', 'txt', 'csv', 'json', 'html'];

  // 7. Archives -> Strictly Archive formats + Directory Manifest JSON + Checksum
  map['zip'] = ['targz', 'tar', '7z', 'json', 'hash'];
  map['tar'] = ['zip', 'targz', '7z', 'gz', 'json', 'hash'];
  map['targz'] = ['zip', 'tar', '7z', 'json', 'hash'];
  map['gz'] = ['zip', 'txt', 'hash'];
  map['7z'] = ['zip', 'targz', 'tar', 'json', 'hash'];
  for (const src of ['rar', 'xz', 'bz2', 'zst', 'iso', 'cab'] as const) map[src] = ['zip', 'targz', 'tar', '7z', 'json', 'hash'];

  // 8. Code & Encodings
  map['css'] = ['css', 'txt', 'hash'];
  map['base64'] = ['txt', 'json', 'hex', 'hash'];
  map['hex'] = ['txt', 'base64', 'hash'];

  return map;
}

export const CONVERSION_MAP = buildConversionMap();

export const FORMAT_BY_ID: Record<string, FormatDefinition> = Object.fromEntries(
  FORMAT_REGISTRY.map((f) => [f.id, f])
);

export const SAMPLE_PRESETS: SamplePreset[] = [
  {
    id: 'sample-poster-png',
    labelZh: '蝴蝶图片.PNG',
    labelEn: 'Butterfly.PNG',
    format: 'png',
    category: 'image',
    descZh: '1200×800 的彩色图片，试试变小和对比',
    descEn: 'A colourful picture to shrink and compare',
    suggestedTarget: 'webp',
  },
  {
    id: 'sample-synth-wav',
    labelZh: '和弦.WAV',
    labelEn: 'Chord.WAV',
    format: 'wav',
    category: 'audio',
    descZh: '4 秒立体声，试试换着听',
    descEn: 'Four seconds of stereo to listen to side by side',
    suggestedTarget: 'mp3',
  },
  {
    id: 'sample-motion-mp4',
    labelZh: '蝴蝶短片.MP4',
    labelEn: 'Butterfly clip.MP4',
    format: 'mp4',
    category: 'video',
    descZh: '3 秒带声音的视频，试试变成 GIF',
    descEn: 'Three seconds with sound, to turn into a GIF',
    suggestedTarget: 'gif',
  },
  {
    id: 'sample-config-json',
    labelZh: '行程.JSON',
    labelEn: 'Trip.JSON',
    format: 'json',
    category: 'data',
    descZh: '有列表和嵌套的数据',
    descEn: 'Data with lists and nesting',
    suggestedTarget: 'yaml',
  },
  {
    id: 'sample-report-md',
    labelZh: '观察笔记.MD',
    labelEn: 'Field notes.MD',
    format: 'md',
    category: 'document',
    descZh: '有表格和代码的文档，试试变成 PDF',
    descEn: 'Text with a table and code, to turn into PDF',
    suggestedTarget: 'pdf',
  },
  {
    id: 'sample-icon-svg',
    labelZh: '徽章.SVG',
    labelEn: 'Badge.SVG',
    format: 'svg',
    category: 'image',
    descZh: '矢量图，试试变成图标',
    descEn: 'A vector drawing, to turn into an icon',
    suggestedTarget: 'png',
  },
  {
    id: 'sample-sales-csv',
    labelZh: '销量.CSV',
    labelEn: 'Sales.CSV',
    format: 'csv',
    category: 'data',
    descZh: '一张小表格，试试变成 Excel',
    descEn: 'A small table, to turn into Excel',
    suggestedTarget: 'xlsx',
  },
  {
    id: 'sample-subtitles-srt',
    labelZh: '字幕.SRT',
    labelEn: 'Subtitles.SRT',
    format: 'srt',
    category: 'document',
    descZh: '三句双语字幕',
    descEn: 'Three lines in two languages',
    suggestedTarget: 'vtt',
  },
];

export function detectFormatFromFilename(filename: string, mimeType?: string): string {
  return findFormatByFilename(filename, mimeType) ?? 'txt';
}

export function findFormatByFilename(filename: string, mimeType?: string): string | undefined {
  const lower = filename.toLowerCase().trim();
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'targz';
  if (lower.endsWith('.b64.txt')) return 'base64';
  if (lower.endsWith('.hex.txt')) return 'hex';
  if (lower === '.env' || lower.endsWith('.env') || lower.startsWith('.env.')) return 'env';

  const parts = lower.split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1] : '';

  // Strictly match input-capable formats first so output-only formats sharing an extension (e.g. ascii -> .txt) never hijack .txt files!
  if (ext) {
    for (const fmt of FORMAT_REGISTRY) {
      if (fmt.canInput && fmt.id === ext) return fmt.id;
    }
    for (const fmt of FORMAT_REGISTRY) {
      if (fmt.canInput && (fmt.ext === ext || fmt.aliases?.includes(ext))) {
        return fmt.id;
      }
    }
  }

  if (mimeType) {
    const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
    for (const fmt of FORMAT_REGISTRY) {
      if (fmt.canInput && fmt.mimeTypes.includes(cleanMime)) return fmt.id;
    }
  }

  return undefined;
}

/** For the first part of a text that is too long to be parsed. */
export function startsLikeJson(text: string): boolean {
  return /^\s*(\{\s*"(?:[^"\\]|\\.)*"\s*:|\[\s*(?:[[{"\d-]|true\b|false\b|null\b))/.test(text);
}

const TOML_VALUE = /^("|'|\[|\{|true\b|false\b|[+-]?(\d|inf\b|nan\b))/;

/** Every line has to fit; one "Note: something" does not make a text YAML. */
function looksLikeYaml(lines: string[]): boolean {
  const content = lines.filter((l) => !/^\s*#/.test(l) && !/^(---|\.\.\.)\s*$/.test(l));
  let inBlock = false; // after "key: |" indented lines may hold anything
  let keys = 0;
  for (const line of content) {
    if (inBlock && /^\s/.test(line)) continue;
    inBlock = false;
    if (!/^\s*(- |-$|(- )*("[^"]*"|'[^']*'|[\w.$/@-]+)\s*:(\s|$))/.test(line)) return false;
    if (/^("[^"]*"|'[^']*'|[\w.$/@-]+)\s*:(\s|$)/.test(line)) keys++;
    inBlock = /:\s*[|>][+-]?\s*$/.test(line);
  }
  return keys > 0 && content.length >= 2;
}

function looksLikeCss(text: string): boolean {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (/^[[{]/.test(code) || /=>|=\s*\{|\b(const|let|var|function|return|import .* from|def|class)\s/.test(code)) return false;
  return /(^|[{}\s])[^{}=;()]+(\([^{};]*\)[^{}=;]*)?\{\s*(--)?[a-zA-Z-]+\s*:[^{};]+[;}]/.test(code);
}

export function detectFormatFromTextContent(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return 'txt';

  if (trimmed.startsWith('WEBVTT')) return 'vtt';
  if (/^\[Script Info\]/im.test(trimmed) && /^Dialogue:/im.test(trimmed)) return 'ass';
  if (/^\d+\r?\n\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/.test(trimmed)) return 'srt';
  const root = trimmed.replace(/^(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!doctype[^[>]*(?:\[[\s\S]*?\])?\s*>|\s+)+/i, '');
  if (/^<(?:svg:)?svg[\s>]/i.test(root)) return 'svg';
  if (trimmed.startsWith('<?xml') && /^<html[\s>]/i.test(root)) return 'html';
  if (trimmed.startsWith('#!')) return 'txt'; // a script
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed) || /^<(div|section|article|h1|p|table)[\s>]/i.test(trimmed)) return 'html';
  if (trimmed.startsWith('<?xml') || /^<[a-zA-Z_][\w.-]*(\s[^>]*)?>[\s\S]*<\/[a-zA-Z_][\w.-]*>$/.test(trimmed)) return 'xml';

  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      // fall through
    }
  }

  // Check NDJSON
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length >= 2 && lines.every((l) => l.trim().startsWith('{') && l.trim().endsWith('}'))) {
    try {
      lines.forEach((l) => JSON.parse(l));
      return 'ndjson';
    } catch {
      // fall through
    }
  }

  // Formats with a strict line structure come first: their comments look like Markdown headings
  const settings = lines.map((l) => l.trim()).filter((l) => !/^[#;]/.test(l));
  if (settings.length > 0 && settings.every((l) => /^(export\s+)?[A-Z_][A-Z0-9_]*=/.test(l))) return 'env';

  const isSection = (l: string) => /^\[{1,2}[^\][]+\]{1,2}$/.test(l);
  if (settings.some(isSection) && settings.some((l) => /^[^=\s][^=]*=/.test(l) && !isSection(l))) {
    const values = settings.map((l) => l.match(/^[\w."' -]+=\s*(.*)$/)?.[1]).filter((v) => v !== undefined);
    if (values.length > 0 && values.every((v) => TOML_VALUE.test(v))) return 'toml';
    if (settings.every((l) => isSection(l) || /^[^=]+=/.test(l))) return 'ini';
  }

  if (looksLikeYaml(lines)) return 'yaml';

  // Check Markdown headings/tables/lists
  if (/^#{1,6}\s+.+/m.test(trimmed) || /```[\s\S]+```/.test(trimmed)) return 'md';

  // Check CSV
  if (lines.length >= 2) {
    const sample = lines.slice(0, 20);
    if (content.length >= 16_000) sample.splice(Math.max(2, lines.length - 1)); // the last line may be cut off
    const commaCounts = sample.map((l) => (l.replace(/"[^"]*"/g, '').match(/,/g) || []).length);
    if (commaCounts[0] >= 1 && commaCounts.every((c) => c === commaCounts[0])) return 'csv';
    const tabCounts = sample.map((l) => (l.match(/\t/g) || []).length);
    if (tabCounts[0] >= 1 && tabCounts.every((c) => c === tabCounts[0])) return 'tsv';
  }

  if (looksLikeCss(trimmed)) return 'css';

  // Check Base64 (must not contain inline spaces like normal prose; only optional line breaks)
  if (/^[A-Za-z0-9+/=\r\n]{24,}$/.test(trimmed)) {
    const compact = trimmed.replace(/[\r\n]+/g, '');
    const hasValidPadding = /^[A-Za-z0-9+/]+={0,2}$/.test(compact);
    const hasMixedCharset = /[a-z]/.test(compact) && /[A-Z]/.test(compact) && /[0-9+/=]/.test(compact);
    if (compact.length >= 24 && compact.length % 4 === 0 && hasValidPadding && (hasMixedCharset || compact.endsWith('='))) {
      return 'base64';
    }
  }

  return 'txt';
}

const preferredMap: Record<string, OutputId> = {
  png: 'webp',
  jpg: 'webp',
  webp: 'png',
  avif: 'png',
  gif: 'webp',
  svg: 'png',
  bmp: 'png',
  tiff: 'png',
  ico: 'png',
  heif: 'jpg',
  tga: 'png',
  ppm: 'png',
  qoi: 'png',
  jp2: 'png',
  psd: 'png',
  raw: 'jpg',
  mp4: 'gif',
  webm: 'mp4',
  mkv: 'mp4',
  mov: 'mp4',
  avi: 'mp4',
  flv: 'mp4',
  apng: 'gif',
  wmv: 'mp4',
  ogv: 'mp4',
  m4v: 'mp4',
  mpegts: 'mp4',
  '3gp': 'mp4',
  mpg: 'mp4',
  rmvb: 'mp4',
  mxf: 'mp4',
  wav: 'mp3',
  mp3: 'flac',
  flac: 'mp3',
  ogg: 'mp3',
  opus: 'mp3',
  aac: 'mp3',
  m4a: 'mp3',
  aiff: 'flac',
  ac3: 'mp3',
  wma: 'mp3',
  mp2: 'mp3',
  amr: 'mp3',
  ape: 'flac',
  wv: 'flac',
  dsf: 'flac',
  caf: 'mp3',
  mka: 'mp3',
  json: 'yaml',
  yaml: 'json',
  toml: 'json',
  xml: 'json',
  csv: 'xlsx',
  tsv: 'csv',
  xlsx: 'json',
  ndjson: 'json',
  ini: 'json',
  env: 'json',
  md: 'pdf',
  html: 'pdf',
  docx: 'pdf',
  pptx: 'pdf',
  doc: 'pdf',
  odt: 'pdf',
  rtf: 'pdf',
  epub: 'pdf',
  pdf: 'docx',
  txt: 'pdf',
  srt: 'vtt',
  vtt: 'srt',
  ass: 'srt',
  zip: 'targz',
  tar: 'zip',
  targz: 'zip',
  gz: 'zip',
  '7z': 'zip',
  rar: 'zip',
  xz: 'zip',
  bz2: 'zip',
  zst: 'zip',
  iso: 'zip',
  cab: 'zip',
  base64: 'txt',
  hex: 'txt',
  css: 'css',
} satisfies Record<InputId, OutputId>;

export function validatePreferredTargets(preferences: Record<string, string>, targets = CONVERSION_MAP): void {
  for (const [input, preferred] of Object.entries(preferences)) {
    if (!targets[input]?.includes(preferred)) throw new Error(`Invalid default target ${input} -> ${preferred}`);
  }
}

validatePreferredTargets(preferredMap);

export function getDefaultTargetForSource(sourceFormat: string): string {
  const targets = CONVERSION_MAP[sourceFormat] || ['zip', 'base64'];
  if (Object.hasOwn(preferredMap, sourceFormat)) return preferredMap[sourceFormat];
  return targets.find((t) => t !== sourceFormat) || targets[0] || 'zip';
}

export function getCategoryForFormat(formatId: string): FormatCategory {
  return FORMAT_BY_ID[formatId]?.category ?? 'document';
}

/**
 * Curated priority list of the most frequently used target formats per source/category,
 * strictly intersected with CONVERSION_MAP so zero invalid targets can ever appear.
 *
 * Among several formats, one that some of the files already have counts as well: turning photos into JPG makes sense even if
 * a few are JPG from the start. Those are left as they are.
 */
export function getCommonTargetsForSources(
  sourceFormats: string[],
  maxCount = 8
): { targets: FormatDefinition[]; totalValidCount: number } {
  const uniqueSources = Array.from(new Set(sourceFormats.filter((s) => Boolean(CONVERSION_MAP[s]))));
  if (uniqueSources.length === 0) {
    return { targets: [], totalValidCount: 0 };
  }

  // Strict intersection across all selected files
  const reach = uniqueSources.map((s) => (uniqueSources.length > 1 ? [...CONVERSION_MAP[s], s] : CONVERSION_MAP[s]));
  const validIds = [...new Set(reach.flat())].filter((id) => reach.every((ids) => ids.includes(id)));

  const totalValidCount = validIds.length;
  if (totalValidCount === 0) {
    return { targets: [], totalValidCount: 0 };
  }

  // The format that most of the files have decides what comes first
  const share = (s: string) => sourceFormats.filter((other) => other === s).length;
  const primarySrc = uniqueSources.reduce((most, s) => (share(s) > share(most) ? s : most));
  const primaryCat = getCategoryForFormat(primarySrc);

  const SPECIFIC_PRIORITY: Record<string, string[]> = {
    pdf: ['docx', 'png', 'jpg', 'md', 'html', 'txt', 'webp', 'json'],
    docx: ['pdf', 'md', 'html', 'txt', 'json'],
    pptx: ['pdf', 'png', 'jpg', 'webp', 'md', 'txt'],
    doc: ['pdf', 'docx', 'md', 'html', 'txt'],
    odt: ['pdf', 'docx', 'md', 'html', 'txt'],
    rtf: ['pdf', 'docx', 'md', 'html', 'txt'],
    epub: ['pdf', 'docx', 'txt', 'md', 'html'],
    md: ['pdf', 'docx', 'html', 'txt', 'json'],
    html: ['pdf', 'docx', 'md', 'png', 'jpg', 'txt', 'webp'],
    txt: ['pdf', 'docx', 'md', 'html', 'json'],
    srt: ['vtt', 'ass', 'txt', 'json', 'csv'],
    vtt: ['srt', 'ass', 'txt', 'json', 'csv'],
    ass: ['srt', 'vtt', 'txt', 'json', 'csv'],
    gif: ['mp4', 'webp', 'apng', 'png', 'jpg', 'webm', 'mov', 'avif'],
    apng: ['gif', 'webp', 'mp4', 'png', 'jpg', 'webm'],
    xlsx: ['csv', 'json', 'pdf', 'html', 'md', 'tsv', 'yaml', 'xml'],
    csv: ['xlsx', 'json', 'pdf', 'md', 'html', 'yaml', 'tsv', 'sql'],
    tsv: ['xlsx', 'csv', 'json', 'pdf', 'md', 'html', 'yaml', 'xml'],
  };

  const CATEGORY_PRIORITY: Record<FormatCategory, string[]> = {
    image: ['jpg', 'png', 'webp', 'pdf', 'avif', 'ico', 'bmp', 'tiff', 'svg'],
    video: ['mp4', 'mp3', 'gif', 'mov', 'webm', 'mkv', 'wav', 'png', 'webp'],
    audio: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aiff'],
    document: ['pdf', 'docx', 'md', 'html', 'txt', 'png', 'jpg', 'json'],
    data: ['json', 'yaml', 'csv', 'xlsx', 'toml', 'xml', 'md', 'ts', 'pdf'],
    archive: ['zip', 'targz', 'tar', 'gz', 'json'],
    code: ['txt', 'json', 'html', 'md', 'base64', 'hex'],
  };

  const usual = SPECIFIC_PRIORITY[primarySrc] || CATEGORY_PRIORITY[primaryCat] || [];
  // Bringing all of them to a format that some already have is the likeliest wish after the first one
  const alike = uniqueSources.length > 1 && uniqueSources.every((s) => getCategoryForFormat(s) === primaryCat);
  const priorityOrder = alike ? [...usual.slice(0, 1), ...uniqueSources, ...usual.slice(1)] : usual;
  const validSet = new Set(validIds);
  const picked: string[] = [];

  // 1. Exclude identical source format first when multiple distinct targets exist
  const singleSource = uniqueSources.length === 1 ? uniqueSources[0] : null;
  for (const id of priorityOrder) {
    if (picked.length >= maxCount) break;
    if (validSet.has(id) && id !== singleSource && !picked.includes(id)) {
      picked.push(id);
    }
  }
  // 2. Fill remaining slots with other distinct valid targets
  for (const id of validIds) {
    if (picked.length >= maxCount) break;
    if (id !== singleSource && !picked.includes(id)) {
      picked.push(id);
    }
  }
  // 3. Fallback to same-format re-encode only if fewer than maxCount and nothing else left
  if (singleSource && validSet.has(singleSource) && picked.length === 0) {
    picked.push(singleSource);
  }

  const targets = picked
    .map((id) => FORMAT_BY_ID[id])
    .filter((f): f is FormatDefinition => Boolean(f));

  return { targets, totalValidCount };
}

export interface SourceGroup {
  formats: string[];
  targets: FormatDefinition[];
  totalValidCount: number;
}

/**
 * What can be chosen for files of different formats. `together` is one target for all of them, if they have any in common.
 * `apart` has one group for each kind, and where a kind has nothing in common either, one for each format. Formats that
 * cannot be turned into anything are in neither.
 */
export function groupSources(sourceFormats: string[], maxCount = 8): { together: SourceGroup | null; apart: SourceGroup[] } {
  const pick = (formats: string[]): SourceGroup => ({ formats: [...new Set(formats)], ...getCommonTargetsForSources(formats, maxCount) });
  // A checksum or Base64 is all that a picture and an archive share. Nobody selects both for that
  const sensible = ({ formats, targets }: SourceGroup) => targets.length > 0 && (formats.length === 1 || targets.some((t) => t.category !== 'code'));
  const split = (formats: string[], by: (format: string) => string) => [...new Set(formats.map(by))].map((key) => formats.filter((f) => by(f) === key));

  const usable = sourceFormats.filter((f) => pick([f]).targets.length > 0);
  const all = pick(usable);
  return {
    together: sensible(all) ? all : null,
    apart: split(usable, getCategoryForFormat).flatMap((formats) => {
      const group = pick(formats);
      return sensible(group) ? [group] : split(formats, (f) => f).map(pick);
    }),
  };
}
