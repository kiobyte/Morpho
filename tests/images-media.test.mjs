// Every frame, page and track counts, not only the first one, and options must match what encoders accept.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';

import { detectFfmpeg } from '../dist-server/server/engines/mediaEngine.js';
import { PipelineEngine } from '../dist-server/server/engines/pipelineEngine.js';
import { PIPELINE_STEP_META_BY_TYPE } from '../dist-server/shared/pipeline.js';
import { hasVorbis } from './helpers/ffmpeg.mjs';
import { resolveFfmpegCommand, resolveFfprobeCommand } from '../dist-server/server/engines/ffmpegLocator.js';
import { createConverter } from './helpers/convert.mjs';

const run = promisify(execFile);

describe('Images', () => {
  let converter;
  let convert;
  let photo;
  const COLOURS = ['red', 'lime', 'blue'];
  const animation = {};
  let tiff;

  /** Which of red, green and blue are bright at a relative position. */
  async function colourAt(input, x, y, options) {
    const { data, info } = await sharp(input, options).autoOrient().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const at = (Math.floor(y * (info.height - 1)) * info.width + Math.floor(x * (info.width - 1))) * info.channels;
    return [...data.subarray(at, at + 3)].map((v) => (v > 127 ? 1 : 0)).join('');
  }

  before(async () => {
    converter = await createConverter('images');
    convert = converter.convert;
    // Upright 800x1200, red above blue, but stored sideways the way phones do
    const upright = await sharp({ create: { width: 800, height: 1200, channels: 3, background: 'blue' } })
      .composite([{ input: { create: { width: 800, height: 600, channels: 3, background: 'red' } }, top: 0, left: 0 }])
      .png()
      .toBuffer();
    photo = await sharp(await sharp(upright).rotate(270).toBuffer()).withMetadata({ orientation: 6 }).jpeg({ quality: 90 }).toBuffer();
    const frames = await Promise.all(
      COLOURS.map((background) => sharp({ create: { width: 300, height: 200, channels: 4, background } }).png().toBuffer())
    );
    const joined = () => sharp(frames, { join: { animated: true } });
    animation.gif = await joined().gif({ delay: [100, 200, 300], loop: 2 }).toBuffer();
    animation.webp = await joined().webp({ delay: [100, 200, 300], loop: 2, lossless: true }).toBuffer();
    tiff = await joined().tiff().toBuffer();
  });
  after(() => converter.dispose());

  it('releases image files immediately so Windows can move or remove them', async () => {
    assert.equal(sharp.cache().files.max, 0, 'libvips must not keep file handles open');
    const file = path.join(converter.work, 'original.jpg');
    await fs.writeFile(file, photo);
    await convert('original.jpg', file, 'png');
    await fs.unlink(file);
  });

  it('counts rotation and size from the upright photo', async () => {
    const turned = await convert('p.jpg', photo, 'jpg', { rotate: 90 });
    const meta = await sharp(turned.bytes).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 800]);
    assert.equal(await colourAt(turned.bytes, 0.95, 0.5), '100');
    assert.equal(await colourAt(turned.bytes, 0.05, 0.5), '001');
    const half = await sharp((await convert('p.jpg', photo, 'jpg', { resizePercent: 50 })).bytes).metadata();
    assert.deepEqual([half.width, half.height], [400, 600]);
  });

  for (const from of ['gif', 'webp']) {
    for (const to of ['gif', 'webp']) {
      it(`edits every frame of an animated ${from} saved as ${to}`, async () => {
        const edits = [
          [{ rotate: 180 }, 300, 200],
          [{ rotate: 90 }, 200, 300],
          [{ cropAspect: '1:1' }, 200, 200],
          [{ flip: true, watermarkText: 'X', watermarkPosition: 'bottom-right' }, 300, 200],
          [{ width: 150, fit: 'inside' }, 150, 100],
        ];
        for (const [options, width, height] of edits) {
          const { bytes } = await convert(`a.${from}`, animation[from], to, options);
          const meta = await sharp(bytes, { pages: -1 }).metadata();
          const label = JSON.stringify(options);
          assert.deepEqual([meta.pages, meta.width, meta.pageHeight], [3, width, height], label);
          assert.deepEqual([meta.delay, meta.loop], [[100, 200, 300], 2], label);
          const seen = await Promise.all([0, 1, 2].map((page) => colourAt(bytes, 0.4, 0.4, { page })));
          assert.deepEqual(seen, ['100', '010', '001'], label);
        }
      });
    }
  }

  it('converts animated GIF to VP9 WebM with the original frames and transparency', async (t) => {
    if (!(await detectFfmpeg()).available) return t.skip('FFmpeg is not available');
    const frames = await Promise.all(['red', 'blue', 'red', 'blue'].map((background) =>
      sharp({ create: { width: 64, height: 48, channels: 4, background } })
        .extend({ left: 16, background: 'transparent' }).png().toBuffer()
    ));
    const gif = await sharp(frames, { join: { animated: true } }).gif({ delay: [90, 140, 110, 150] }).toBuffer();
    const { outputPath } = await convert('clip.gif', gif, 'webm');
    const { stdout } = await run(resolveFfprobeCommand(), [
      '-v', 'error', '-of', 'json', '-show_entries', 'stream=codec_name,width,height:format=duration:packet=pts_time', outputPath,
    ]);
    const { streams: [track], format, packets } = JSON.parse(stdout);
    assert.deepEqual([track.codec_name, track.width, track.height], ['vp9', 80, 48]);
    assert.deepEqual(packets.map((p) => Number(p.pts_time)), [0, 0.09, 0.23, 0.34]);
    assert.equal(Number(format.duration), 0.49);
    // The native VP9 decoder discards the alpha channel.
    const { stdout: pixels } = await run(resolveFfmpegCommand(), [
      '-v', 'error', '-c:v', 'libvpx-vp9', '-i', outputPath, '-fps_mode', 'passthrough', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-',
    ], { encoding: 'buffer' });
    const stride = 80 * 48 * 4;
    assert.equal(pixels.length, frames.length * stride);
    for (let offset = 0; offset < pixels.length; offset += stride) {
      assert.ok(pixels[offset + 3] < 10);
      assert.ok(pixels[offset + 40 * 4 + 3] > 245);
    }
    assert.ok(pixels[40 * 4] > 200 && pixels[stride + 40 * 4 + 2] > 200);
  });

  it('says so when only the first frame or page can be kept', async () => {
    assert.equal((await convert('a.gif', animation.gif, 'png')).warnings.length, 1);
    assert.equal((await convert('m.tiff', tiff, 'jpg')).warnings.length, 1);
    const pdf = await convert('m.tiff', tiff, 'pdf');
    assert.equal((await PDFDocument.load(pdf.bytes)).getPageCount(), 3);
  });

  it('keeps coloured watermarks readable', async () => {
    const grey = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#808080' } }).png().toBuffer();
    const look = { watermarkText: 'MMMM', watermarkOpacity: 1, watermarkSize: 12, watermarkPosition: 'center' };
    const range = async (watermarkColor) =>
      (await sharp((await convert('g.png', grey, 'png', { ...look, watermarkColor })).bytes).greyscale().stats()).channels[0];
    assert.ok((await range('#000000')).min < 60);
    assert.ok((await range('#ffffff')).max > 180);
  });

  it('draws transparent areas as empty in ASCII art', async () => {
    const half = await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 100, height: 100, channels: 4, background: 'black' } }, left: 0, top: 0 }])
      .png()
      .toBuffer();
    for (const row of (await convert('t.png', half, 'ascii')).text.split('\n')) assert.match(row, /^@+.? +$/);
  });

  it('puts a JPG into a PDF without encoding it again', async () => {
    const jpg = await sharp({ create: { width: 1200, height: 800, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 20 } } })
      .jpeg({ quality: 80 })
      .toBuffer();
    assert.ok((await convert('ph.jpg', jpg, 'pdf')).bytes.length < jpg.length * 1.05);
  });
});

describe('Sharpened pictures', () => {
  it('become TIFF files that every viewer opens', async () => {
    const c = await createConverter('sharpen');
    try {
      const source = await sharp({ create: { width: 60, height: 40, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
      const deep = await sharp(source).toColourspace('rgb16').png().toBuffer();
      const depthOf = async (input, options) => (await sharp((await c.convert('s.png', input, 'tiff', options)).bytes).metadata()).depth;
      assert.equal(await depthOf(source, { sharpen: true }), 'uchar');
      assert.equal(await depthOf(source, { sharpen: true, grayscale: true, width: 30 }), 'uchar');
      assert.equal(await depthOf(deep, { sharpen: true }), 'ushort');
    } finally {
      await c.dispose();
    }
  });
});

describe('Audio and video', () => {
  let converter;
  let convert;
  let video;
  let available;
  const ffmpeg = (...args) => run(resolveFfmpegCommand(), ['-v', 'error', '-y', ...args]);
  const streams = async (file) => {
    const { stdout } = await run(resolveFfprobeCommand(), ['-v', 'quiet', '-print_format', 'json', '-show_streams', file]);
    return JSON.parse(stdout).streams.filter((s) => s.codec_type !== 'data');
  };
  const codecs = async (file) => (await streams(file)).map((s) => s.codec_name).join();

  before(async () => {
    converter = await createConverter('media');
    convert = converter.convert;
    available = (await detectFfmpeg()).available;
    if (!available) return;
    const file = (name) => path.join(converter.work, name);
    await fs.writeFile(file('a.srt'), '1\n00:00:00,100 --> 00:00:00,900\n你好\n');
    video = file('m.mkv');
    await ffmpeg(
      ...['-f', 'lavfi', '-i', 'testsrc2=d=1:s=320x240', '-f', 'lavfi', '-i', 'sine=d=1', '-f', 'lavfi', '-i', 'sine=f=880:d=1:r=48000'],
      ...['-i', file('a.srt'), '-map', '0', '-map', '1', '-map', '2', '-map', '3', '-c:v', 'libx264', '-preset', 'ultrafast'],
      ...['-pix_fmt', 'yuv420p', '-c:a:0', 'aac', '-c:a:1', 'flac', '-c:s', 'srt', video]
    );
    await ffmpeg('-f', 'lavfi', '-i', 'anoisesrc=d=1:r=48000:a=0.5', '-ac', '2', file('n.wav'));
  });
  after(() => converter.dispose());

  it('remuxes a saved pipeline even if its old default resolution and fps are still set', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const source = path.join(converter.work, 'large.mp4');
    await ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=2048x1152:d=0.25:r=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source);
    const input = await converter.manager.registerUpload(source, 'large.mp4', 'mp4', 'video/mp4');
    const engine = new PipelineEngine(converter.work, converter.manager);
    const step = PIPELINE_STEP_META_BY_TYPE['media-transcode'].defaultStep;
    const { outputs: [result] } = await engine.runPipeline({
      uploadIds: [input.id], steps: [{ ...step, targetFormat: 'mkv', options: { ...step.options, fps: 30, remuxCopy: true } }],
    });
    assert.match(result.engineUsed, /Remux/);
    const [track] = await streams(converter.manager.outputs.get(result.jobId).outputPath);
    assert.equal(track.height, 1152);
    assert.equal(track.avg_frame_rate, '8/1');
  });

  it('infers MPEG-TS from a video and .ts, and TypeScript from JSON and .ts in the CLI', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const cli = path.resolve('dist-server/cli/mutabo.js');
    const transport = path.join(converter.work, 'video.ts');
    await run(process.execPath, [cli, 'convert', video, '-o', transport, '--remux']);
    const { stdout } = await run(resolveFfprobeCommand(), ['-v', 'error', '-show_entries', 'format=format_name', '-of', 'json', transport]);
    assert.equal(JSON.parse(stdout).format.format_name, 'mpegts');
    const source = path.join(converter.work, 'data.json');
    const types = path.join(converter.work, 'data.ts');
    await fs.writeFile(source, '{"name":"one"}');
    await run(process.execPath, [cli, 'convert', source, '-o', types]);
    assert.match(await fs.readFile(types, 'utf8'), /MutaboRoot/);
    await assert.rejects(run(process.execPath, [cli, 'convert', video, '-t', 'ts', '-o', types, '--force']));
    assert.match(await fs.readFile(types, 'utf8'), /MutaboRoot/);
  });

  it('counts the short side as the height that people name, and never enlarges', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const file = path.join(converter.work, 'tall.mp4');
    await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:d=0.3:r=10', '-pix_fmt', 'yuv420p', file);
    const odd = path.join(converter.work, 'odd.mkv');
    await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=640x359:d=0.3:r=10', '-c:v', 'ffv1', odd);
    const sizeOf = async (source, target, options) => {
      const [{ width, height }] = await streams((await convert(path.basename(source), source, target, options)).outputPath);
      return `${width}x${height}`;
    };
    assert.equal(await sizeOf(file, 'mp4', { resolution: '720p' }), '720x1280');
    assert.equal(await sizeOf(file, 'gif', { resolution: '360p' }), '360x640');
    assert.equal(await sizeOf(file, 'jpg', { resolution: '720p' }), '720x1280');
    assert.equal(await sizeOf(video, 'mp4', { resolution: '720p' }), '320x240');
    assert.equal(await sizeOf(odd, 'mp4', { resolution: '720p' }), '640x358');
  });

  it('shows HDR videos in ordinary colours, and says so', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const { stdout } = await run(resolveFfmpegCommand(), ['-hide_banner', '-filters']);
    const able = / zscale /.test(stdout) && / tonemap /.test(stdout);
    for (const [transfer, name] of [['arib-std-b67', 'hlg'], ['smpte2084', 'pq']]) {
      const file = path.join(converter.work, `${name}.mp4`);
      const tags = ['-color_primaries', 'bt2020', '-color_trc', transfer, '-colorspace', 'bt2020nc'];
      const marked = `format=yuv420p,setparams=color_primaries=bt2020:color_trc=${transfer}:colorspace=bt2020nc`;
      await ffmpeg('-f', 'lavfi', '-i', 'color=gray:s=320x180:d=0.3:r=10', '-vf', marked, '-c:v', 'libx264', ...tags, file);
      const { outputPath, warnings } = await convert(`${name}.mp4`, file, 'mp4');
      assert.match(warnings.join(), able ? /HDR 视频，颜色已转换/ : /HDR 视频.*偏灰/, name);
      if (!able) continue;
      const [track] = await streams(outputPath);
      assert.deepEqual([track.color_transfer, track.color_space, track.pix_fmt], ['bt709', 'bt709', 'yuv420p'], name);
      assert.match((await convert(`${name}.mp4`, file, 'jpg')).warnings.join(), /HDR/);
    }
    assert.deepEqual((await convert('m.mkv', video, 'webm')).warnings.filter((w) => /HDR/.test(w)), []);
  });

  it('keeps every audio track and subtitle when only the container changes', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const mp4 = await convert('m.mkv', video, 'mp4', { remuxCopy: true });
    assert.equal(await codecs(mp4.outputPath), 'h264,aac,flac,mov_text');
    const mov = await convert('m.mkv', video, 'mov', { remuxCopy: true });
    assert.equal(await codecs(mov.outputPath), 'h264,aac,aac,mov_text');
    assert.equal(mov.warnings.length, 1, 'the track that had to be encoded again is mentioned');
  });

  it('preserves additional audio and subtitles even when re-encoding the video', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const { outputPath } = await convert('m.mkv', video, 'mp4', { videoCodec: 'h264', resolution: '360p' });
    const tracks = await streams(outputPath);
    assert.deepEqual(tracks.map((s) => s.codec_type), ['video', 'audio', 'audio', 'subtitle']);
    assert.equal(tracks[3].codec_name, 'mov_text');
  });

  it('replaces a codec the container cannot hold, and says so', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const mov = await convert('m.mkv', video, 'mov', { videoCodec: 'vp9' });
    assert.match(await codecs(mov.outputPath), /^h264/);
    assert.equal(mov.warnings.length, 1);
  });

  it('marks HEVC the way Apple players expect', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    for (const container of ['mp4', 'mov', 'm4v']) {
      const { outputPath } = await convert('m.mkv', video, container, { videoCodec: 'h265' });
      const [first] = await streams(outputPath);
      assert.deepEqual([first.codec_name, first.codec_tag_string], ['hevc', 'hvc1'], container);
    }
  });

  it('adjusts sample and bit rates that an audio format does not have', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const wav = path.join(converter.work, 'n.wav');
    const formats = ['mp3', 'opus', 'ac3', 'wma', 'mp2', 'm4a', 'aac'];
    if (await hasVorbis()) formats.push('ogg');
    const jobs = formats.flatMap((format) => [
      [format, { sampleRate: 22050, channels: 'mono', audioBitrate: '320k' }],
      [format, { sampleRate: 48000, channels: 'stereo', audioBitrate: '64k' }],
    ]);
    for (const [format, options] of jobs) {
      const { outputPath } = await convert('n.wav', wav, format, options);
      const [audio] = await streams(outputPath);
      assert.equal(audio.channels, options.channels === 'mono' ? 1 : 2, `${format} ${JSON.stringify(options)}`);
    }
  });

  it('converts 5.1 audio even for encoders limited to stereo', async (t) => {
    if (!available) return t.skip('FFmpeg is not available');
    const input = path.join(converter.work, 'surround.wav');
    await ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=5.1:d=0.25', input);
    for (const target of ['opus', 'wma', 'mp2']) {
      const { outputPath } = await convert('surround.wav', input, target);
      const [audio] = await streams(outputPath);
      assert.equal(audio.channels, target === 'opus' ? 6 : 2, target);
    }
  });
});
