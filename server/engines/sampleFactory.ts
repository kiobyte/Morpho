import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { runFfmpeg } from './mediaEngine.js';
import { butterflyPicture } from './samplePicture.js';

export interface GeneratedSample {
  filePath: string;
  originalName: string;
  mimeType: string;
}

/**
 * Generates real, rich, high-craft binary and text sample files on demand
 * so users can immediately experience every modality of Mutabo without hunting for files.
 */
export async function generateSampleFile(
  sampleId: string,
  destDir: string
): Promise<GeneratedSample> {
  await fs.mkdir(destDir, { recursive: true });
  const sample = randomUUID();

  if (sampleId === 'sample-poster-png') {
    const filePath = path.join(destDir, `mutabo-poster-${sample}.png`);
    await sharp(Buffer.from(butterflyPicture())).png({ compressionLevel: 6 }).toFile(filePath);
    return { filePath, originalName: 'butterfly.png', mimeType: 'image/png' };
  }

  if (sampleId === 'sample-icon-svg') {
    const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <!-- Two pairs of wings and a body -->
  <defs>
    <linearGradient id="wing" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#4cc7ff"/>
      <stop offset="100%" stop-color="#1b3dff"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="64" fill="#ffe3c2"/>
  <g fill="url(#wing)">
    <path d="M124 118 C108 70 70 44 44 56 C24 66 34 118 70 132 C92 140 114 134 124 118Z"/>
    <path d="M132 118 C148 70 186 44 212 56 C232 66 222 118 186 132 C164 140 142 134 132 118Z"/>
    <path d="M124 128 C100 130 66 144 64 172 C62 200 92 206 108 186 C118 172 124 150 124 128Z"/>
    <path d="M132 128 C156 130 190 144 192 172 C194 200 164 206 148 186 C138 172 132 150 132 128Z"/>
  </g>
  <rect x="122" y="94" width="12" height="96" rx="6" fill="#171b3a"/>
</svg>`;
    const filePath = path.join(destDir, `mutabo-mark-${sample}.svg`);
    await fs.writeFile(filePath, svgIcon, 'utf-8');
    return { filePath, originalName: 'badge.svg', mimeType: 'image/svg+xml' };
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

    const filePath = path.join(destDir, `mutabo-synth-${sample}.wav`);
    await fs.writeFile(filePath, buf);
    return { filePath, originalName: 'chord.wav', mimeType: 'audio/wav' };
  }

  if (sampleId === 'sample-motion-mp4') {
    // Three seconds of slowly coming closer to the butterfly, with a tone
    const filePath = path.join(destDir, `mutabo-motion-${sample}.mp4`);
    const still = `${filePath}.png`;
    await sharp(Buffer.from(butterflyPicture())).resize(1920, 1080, { fit: 'cover' }).png({ compressionLevel: 1 }).toFile(still);
    try {
      await runFfmpeg([
        '-y',
        ...['-i', still],
        ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=3'],
        ...['-filter_complex', "[0:v]zoompan=z='1+0.0035*on':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':d=90:s=1280x720:fps=30[v]"],
        ...['-map', '[v]', '-map', '1:a', '-t', '3'],
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-crf', '20'],
        ...['-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'],
        filePath,
      ]);
    } finally {
      await fs.rm(still, { force: true });
    }
    return { filePath, originalName: 'butterfly.mp4', mimeType: 'video/mp4' };
  }

  if (sampleId === 'sample-config-json') {
    const jsonSample = {
      trip: '看蝴蝶',
      from: '2026-07-04',
      days: 5,
      ready: true,
      budget: { currency: 'CNY', flights: 4200, lodging: 1850.5, food: 900 },
      people: [
        { name: '小林', role: '拍照', vegetarian: false },
        { name: 'Ana', role: '带路', vegetarian: true },
      ],
      stops: [
        { place: '云雾林步道', hours: 3, see: ['大蓝闪蝶', '蜂鸟'] },
        { place: '河边小屋', hours: 6, see: ['玻璃蛙', '树懒'] },
        { place: '蝴蝶园', hours: 2, see: ['猫头鹰蝶', '蓝摩尔福蝶的蛹'] },
      ],
      notes: null,
    };
    const filePath = path.join(destDir, `mutabo-config-${sample}.json`);
    await fs.writeFile(filePath, JSON.stringify(jsonSample, null, 2) + '\n', 'utf-8');
    return { filePath, originalName: 'trip.json', mimeType: 'application/json' };
  }

  if (sampleId === 'sample-sales-csv') {
    const csv = [
      '编号,商品,分类,单价,销量,地区,有货',
      'A-101,帆布包,包袋,89,412,华东,true',
      'A-102,保温杯,餐具,129,876,华南,true',
      'A-201,头戴耳机,数码,699,238,华北,true',
      'A-204,机械键盘,数码,499,654,华东,true',
      'A-305,台灯,家居,219,145,西南,false',
      'A-410,数据线,数码,29,1420,全国,true',
    ].join('\n') + '\n';
    const filePath = path.join(destDir, `mutabo-sales-${sample}.csv`);
    await fs.writeFile(filePath, csv, 'utf-8');
    return { filePath, originalName: 'sales.csv', mimeType: 'text/csv' };
  }

  if (sampleId === 'sample-subtitles-srt') {
    const srt = `1
00:00:00,400 --> 00:00:03,200
它停在叶子上的时候，是棕色的。
At rest on a leaf, it is brown.

2
00:00:03,500 --> 00:00:07,100
翅膀一张开，整片林子都亮了。
Then the wings open, and the whole forest lights up.

3
00:00:07,400 --> 00:00:11,000
那不是颜料，是光在鳞片里拐了个弯。
That is not pigment. It is light, bent inside the scales.
`;
    const filePath = path.join(destDir, `mutabo-subtitles-${sample}.srt`);
    await fs.writeFile(filePath, srt, 'utf-8');
    return { filePath, originalName: 'subtitles.srt', mimeType: 'application/x-subrip' };
  }

  // Default: sample-report-md
  const md = `# 大蓝闪蝶观察笔记

它的翅膀没有**蓝色素**。鳞片上有一层层很薄的脊，光在里面来回反射，只有蓝光被加强，换个角度看就会变色。

## 怎么认出它们

| 种类 | 翅膀张开 | 颜色 | 常在哪里 |
| --- | --- | --- | --- |
| 大蓝闪蝶 | 12 到 15 厘米 | 整片亮蓝，黑边 | 雨林的小路上 |
| 太阳闪蝶 | 15 到 20 厘米 | 橙黄到褐色 | 树冠上方 |
| 白闪蝶 | 10 到 12 厘米 | 珍珠白 | 山地云雾林 |

## 去看的时候

1. 上午九点到十一点最活跃，等太阳照进林子
2. 穿深色衣服，慢慢走
3. 它喜欢*熟透的水果*，不喜欢闪光灯

\`\`\`yaml
相机:
  快门: 1/1000
  光圈: f/4
  感光度: 800
\`\`\`

> 停下来的时候它会合上翅膀，露出棕色的背面和几个眼睛一样的斑点。这时候走近一点，别挡住光。
`;
  const filePath = path.join(destDir, `mutabo-brief-${sample}.md`);
  await fs.writeFile(filePath, md, 'utf-8');
  return { filePath, originalName: 'field-notes.md', mimeType: 'text/markdown' };
}
