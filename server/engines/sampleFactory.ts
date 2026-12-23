import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from './mediaEngine.js';

export interface GeneratedSample {
  filePath: string;
  originalName: string;
  mimeType: string;
}

/**
 * Generates real, rich, high-craft binary and text sample files on demand
 * so users can immediately experience every modality of Morpho without hunting for files.
 */
export async function generateSampleFile(
  sampleId: string,
  destDir: string
): Promise<GeneratedSample> {
  await fs.mkdir(destDir, { recursive: true });
  const stamp = Date.now();

  if (sampleId === 'sample-poster-png') {
    const svgPoster = `
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f1218"/>
      <stop offset="55%" stop-color="#171c26"/>
      <stop offset="100%" stop-color="#0d1016"/>
    </linearGradient>
    <radialGradient id="optics" cx="72%" cy="46%" r="44%">
      <stop offset="0%" stop-color="#859ee3" stop-opacity="0.46"/>
      <stop offset="48%" stop-color="#4e69b5" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#171c26" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="lensRing" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#e5ebf7"/>
      <stop offset="50%" stop-color="#859ee3"/>
      <stop offset="100%" stop-color="#3c4861"/>
    </linearGradient>
    <linearGradient id="glassCore" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#c9d7f6"/>
      <stop offset="100%" stop-color="#6a84cc"/>
    </linearGradient>
    <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M 32 0 L 0 0 0 32" fill="none" stroke="#ffffff" stroke-opacity="0.045" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="1200" height="800" fill="url(#bg)"/>
  <rect width="1200" height="800" fill="url(#grid)"/>
  <rect width="1200" height="800" fill="url(#optics)"/>

  <!-- Optical interferometry calibration rings -->
  <circle cx="855" cy="400" r="245" fill="none" stroke="url(#lensRing)" stroke-width="1.5" stroke-opacity="0.42"/>
  <circle cx="855" cy="400" r="196" fill="none" stroke="#859ee3" stroke-width="1.5" stroke-dasharray="10 8" stroke-opacity="0.72"/>
  <circle cx="855" cy="400" r="142" fill="#131822" stroke="#dce5f7" stroke-opacity="0.22" stroke-width="1.5"/>
  <circle cx="855" cy="400" r="88" fill="#182030" stroke="#859ee3" stroke-opacity="0.45" stroke-width="1.5"/>
  <circle cx="855" cy="400" r="36" fill="url(#glassCore)"/>
  <circle cx="855" cy="400" r="11" fill="#0f1218"/>

  <!-- Crosshair calibration axes -->
  <line x1="590" y1="400" x2="1120" y2="400" stroke="#ffffff" stroke-opacity="0.12" stroke-width="1"/>
  <line x1="855" y1="135" x2="855" y2="665" stroke="#ffffff" stroke-opacity="0.12" stroke-width="1"/>

  <!-- 6-step monochrome & steel-blue tonal calibration wedge -->
  <g transform="translate(88, 534)">
    <rect x="0" y="0" width="76" height="14" rx="2.5" fill="#eff2f7"/>
    <rect x="86" y="0" width="76" height="14" rx="2.5" fill="#bcc8df"/>
    <rect x="172" y="0" width="76" height="14" rx="2.5" fill="#859ee3"/>
    <rect x="258" y="0" width="76" height="14" rx="2.5" fill="#5c6c8c"/>
    <rect x="344" y="0" width="76" height="14" rx="2.5" fill="#374054"/>
    <rect x="430" y="0" width="76" height="14" rx="2.5" fill="#212734"/>
  </g>

  <!-- Swiss architectural typography -->
  <text x="88" y="135" fill="#859ee3" font-family="Consolas, monospace" font-size="16" letter-spacing="4">MORPHO OPTICAL CALIBRATION</text>
  <text x="88" y="254" fill="#eff2f7" font-family="Arial, sans-serif" font-weight="700" font-size="80" letter-spacing="-2">PRECISION</text>
  <text x="88" y="344" fill="#eff2f7" font-family="Arial, sans-serif" font-weight="700" font-size="80" letter-spacing="-2">TRANSMUTE</text>
  <text x="88" y="418" fill="#a8b4c8" font-family="Consolas, monospace" font-size="21">1200 x 800 PX / SRGB / 24-BIT LOSSLESS PNG</text>
  <text x="88" y="458" fill="#7c879c" font-family="Consolas, monospace" font-size="17">DESIGNED FOR WEBP / AVIF / ICO SPLIT COMPARISON</text>
  <text x="88" y="688" fill="#7c879c" font-family="Consolas, monospace" font-size="15">SPECIMEN REF: MP-002   GAMMA: 2.2   CHROMA: STUDIO</text>
  <rect x="88" y="612" width="506" height="1" fill="#ffffff" fill-opacity="0.14"/>
</svg>`;
    const filePath = path.join(destDir, `morpho-poster-${stamp}.png`);
    await sharp(Buffer.from(svgPoster)).png({ compressionLevel: 2 }).toFile(filePath);
    return { filePath, originalName: 'morpho-optical-poster.png', mimeType: 'image/png' };
  }

  if (sampleId === 'sample-icon-svg') {
    const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <!-- Morpho precision emblem specimen -->
  <defs>
    <linearGradient id="chassis" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e232c"/>
      <stop offset="100%" stop-color="#101318"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#a5bbf2"/>
      <stop offset="100%" stop-color="#5d78c9"/>
    </linearGradient>
  </defs>
  <rect x="12" y="12" width="232" height="232" rx="44" fill="url(#chassis)" stroke="#38404e" stroke-width="4"/>
  <circle cx="128" cy="128" r="74" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="2" stroke-dasharray="6 6"/>
  <path d="M68 172 L68 84 L128 134 L188 84 L188 172" fill="none" stroke="#f7f8fa" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="128" cy="76" r="14" fill="url(#accent)"/>
</svg>`;
    const filePath = path.join(destDir, `morpho-mark-${stamp}.svg`);
    await fs.writeFile(filePath, svgIcon, 'utf-8');
    return { filePath, originalName: 'morpho-precision-mark.svg', mimeType: 'image/svg+xml' };
  }

  if (sampleId === 'sample-synth-wav') {
    // Pure Node PCM 16-bit stereo 44.1kHz warm harmonic triad + arpeggio (4 seconds)
    const sampleRate = 44100;
    const durationSec = 4;
    const numSamples = sampleRate * durationSec;
    const numChannels = 2;
    const bytesPerSample = 2;
    const dataSize = numSamples * numChannels * bytesPerSample;
    const buf = Buffer.alloc(44 + dataSize);

    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20); // PCM
    buf.writeUInt16LE(numChannels, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
    buf.writeUInt16LE(numChannels * bytesPerSample, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);

    const chordFreqs = [261.63, 329.63, 392.0, 493.88, 587.33]; // Cmaj9
    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.12) * Math.min(1, (durationSec - t) / 0.35);
      const pulse = 0.65 + 0.35 * Math.sin(2 * Math.PI * 2.0 * t);
      let left = 0;
      let right = 0;
      for (let k = 0; k < chordFreqs.length; k++) {
        const f = chordFreqs[k];
        const noteGate = t >= k * 0.25 ? 1 : 0;
        const val = Math.sin(2 * Math.PI * f * t) * (0.2 / (1 + k * 0.2)) * noteGate;
        left += val * (0.5 + 0.5 * Math.cos(k));
        right += val * (0.5 + 0.5 * Math.sin(k));
      }
      const sL = Math.max(-1, Math.min(1, left * env * pulse)) * 28000;
      const sR = Math.max(-1, Math.min(1, right * env * pulse)) * 28000;
      buf.writeInt16LE(Math.round(sL), offset);
      buf.writeInt16LE(Math.round(sR), offset + 2);
      offset += 4;
    }

    const filePath = path.join(destDir, `morpho-synth-${stamp}.wav`);
    await fs.writeFile(filePath, buf);
    return { filePath, originalName: 'morpho-cmaj9-synth.wav', mimeType: 'audio/wav' };
  }

  if (sampleId === 'sample-motion-mp4') {
    // Generate a real crisp 3s 720p animated MP4 with stereo audio tone using local FFmpeg!
    const filePath = path.join(destDir, `morpho-motion-${stamp}.mp4`);
    await runFfmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '20',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      filePath,
    ]);
    return { filePath, originalName: 'morpho-calibration-720p.mp4', mimeType: 'video/mp4' };
  }

  if (sampleId === 'sample-config-json') {
    const jsonSample = {
      service: 'morpho-transmute-engine',
      version: '2.4.0',
      region: 'local-first',
      privacy: {
        cloudUpload: false,
        zeroRetention: true,
        sandboxedTemp: true,
      },
      pipelines: [
        { name: 'image-sharp', formats: ['png', 'jpg', 'webp', 'avif', 'ico'], concurrency: 4 },
        { name: 'media-ffmpeg', formats: ['mp4', 'webm', 'gif', 'mp3', 'flac'], concurrency: 2 },
        { name: 'data-ast', formats: ['json', 'yaml', 'toml', 'csv', 'xlsx'], concurrency: 8 },
      ],
      limits: {
        maxMemoryMb: 2048,
        timeoutSeconds: 180,
      },
    };
    const filePath = path.join(destDir, `morpho-config-${stamp}.json`);
    await fs.writeFile(filePath, JSON.stringify(jsonSample, null, 2) + '\n', 'utf-8');
    return { filePath, originalName: 'morpho-service-config.json', mimeType: 'application/json' };
  }

  if (sampleId === 'sample-sales-csv') {
    const csv = [
      'sku,product_name,category,unit_price_cny,units_sold,region,in_stock',
      'MP-101,精密转盘控制器,硬件外设,899,412,华东,true',
      'MP-102,铝合金桌面拓展坞,硬件外设,549,876,华南,true',
      'MP-201,音频参考监听耳机,声学设备,1699,238,华北,true',
      'MP-204,双模机械短轴键盘,输入设备,799,654,华东,true',
      'MP-305,便携校色仪 Pro,色彩工具,1299,145,西南,false',
      'MP-410,雷电4高速线缆,配件线材,189,1420,全国,true',
    ].join('\n') + '\n';
    const filePath = path.join(destDir, `morpho-sales-${stamp}.csv`);
    await fs.writeFile(filePath, csv, 'utf-8');
    return { filePath, originalName: 'q4-hardware-sales.csv', mimeType: 'text/csv' };
  }

  if (sampleId === 'sample-subtitles-srt') {
    const srt = `1
00:00:00,400 --> 00:00:03,200
欢迎来到 Morpho 万物格式转换工厂。
Welcome to Morpho Universal Format Factory.

2
00:00:03,500 --> 00:00:07,100
所有图像、音视频与文档都在本地完成转换，零云端上传。
Every image, media clip, and document converts locally with zero cloud uploads.

3
00:00:07,400 --> 00:00:11,000
你可以实时拖动对比滑块，检查压缩前后的每一处细节。
Drag the split comparator to inspect every pixel before and after transcoding.
`;
    const filePath = path.join(destDir, `morpho-subtitles-${stamp}.srt`);
    await fs.writeFile(filePath, srt, 'utf-8');
    return { filePath, originalName: 'morpho-launch-subtitles.srt', mimeType: 'application/x-subrip' };
  }

  // Default: sample-report-md
  const md = `# Morpho 格式转换引擎技术简报

本简报用于演示 **Markdown** 到 **PDF / DOCX / HTML** 的高精度排版转换能力，完整支持中文字符、代码块与结构化表格。

## 1. 本地引擎矩阵

Morpho 在本机直接调度原生编解码器与语法树引擎，彻底告别云端排队与文件体积限制：

| 类别 | 核心引擎 | 典型格式 | 特色能力 |
| --- | --- | --- | --- |
| 图像处理 | Sharp (libvips) | PNG / WEBP / AVIF / ICO | 无损对比滑块、多尺寸图标打包 |
| 音视频 | FFmpeg 9.1 | MP4 / WEBM / GIF / FLAC | 双通调色板动图、响度均衡、抽帧 |
| 结构化数据 | Morpho AST + SheetJS | JSON / YAML / TOML / XLSX | 自动生成 SQL 与 TypeScript 类型 |
| 文档出版 | Chromium Print / docx | MD / HTML / PDF / DOCX | 瑞士极简排版、完整中文字体渲染 |

## 2. 快速配置示例

\`\`\`yaml
engine: morpho-local
privacy: zero-upload
presets:
  - name: web-fast-webp
    quality: 82
    stripMetadata: true
\`\`\`

> 提示：转换完成后，点击「检视 / 对比」即可直接在线预览结果，或一键将其「回投至投料舱」进行二次链式转换。
`;
  const filePath = path.join(destDir, `morpho-brief-${stamp}.md`);
  await fs.writeFile(filePath, md, 'utf-8');
  return { filePath, originalName: 'morpho-technical-brief.md', mimeType: 'text/markdown' };
}
