// What can be done to a video on the way: turning, cropping, volume, a size it must keep to, and several of them in one.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { detectFfmpeg, runFfmpeg } from '../dist-server/server/engines/mediaEngine.js';
import { plainFailure } from '../dist-server/server/engines/plainFailure.js';
import { steadyRate } from '../dist-server/server/engines/mediaStreams.js';
import { planSize, leastMegabytes, lowerRate } from '../dist-server/server/engines/videoSize.js';
import { resolveFfmpegCommand, resolveFfprobeCommand } from '../dist-server/server/engines/ffmpegLocator.js';
import sharp from 'sharp';
import { createConverter } from './helpers/convert.mjs';

const run = promisify(execFile);
const KB = 1024;
const MB = 1024 * KB;

describe('A size that a video must keep to', () => {
  const wish = { seconds: 60, width: 1920, height: 1080, fps: 30, hasSound: true, efficiency: 'usual' };

  it('keeps the picture as large as its bits allow', () => {
    assert.equal(planSize({ ...wish, limitBytes: 100 * MB }).shortSide, null);
    assert.equal(planSize({ ...wish, limitBytes: 10 * MB }).shortSide, 720);
    assert.equal(planSize({ ...wish, limitBytes: 3 * MB }).shortSide, 360);
    assert.equal(planSize({ ...wish, limitBytes: 3 * MB, efficiency: 'new' }).shortSide, 480);
    // Upright videos count by their short side as well, and a small one is never made larger
    assert.equal(planSize({ ...wish, limitBytes: 10 * MB, width: 1080, height: 1920 }).shortSide, 720);
    assert.equal(planSize({ ...wish, limitBytes: 1 * MB, width: 320, height: 200 }).shortSide, null);
  });

  it('leaves room for everything, and says when there is none', () => {
    for (const limitBytes of [1 * MB, 5 * MB, 25 * MB]) {
      const { videoKbps, audioKbps } = planSize({ ...wish, limitBytes });
      assert.ok(((videoKbps + audioKbps) * 1000 * wish.seconds) / 8 < limitBytes);
      assert.ok(audioKbps <= videoKbps);
    }
    assert.equal(planSize({ ...wish, limitBytes: 200 * KB }), undefined);
    for (const seconds of [10, 600, 7200]) {
      const least = leastMegabytes(seconds, true);
      assert.ok(planSize({ ...wish, seconds, limitBytes: least * MB }), `${least} MB for ${seconds} s`);
    }
    assert.ok(lowerRate(1000, 64, 60, 9 * MB, 8 * MB) < 1000 * (8 / 9));
  });
});

describe('How many pictures a second a video gets', () => {
  const film = (r_frame_rate, avg_frame_rate, more = {}, format_name = 'mov,mp4') => steadyRate({ r_frame_rate, avg_frame_rate, field_order: 'progressive', ...more }, { format_name });

  it('loses none, whatever FFprobe can tell', () => {
    for (const rate of ['24000/1001', '25/1', '30/1', '60000/1001', '120/1', '240/1', '1/5']) assert.equal(film(rate, rate), rate);
    assert.equal(film('30/1', '175/6'), '30/1'); // a phone
    assert.equal(film('60/1', '3780/181'), '60/1'); // a screen where little happens
    assert.equal(film('60/1', '1803/60'), '60/1'); // or nothing in half of the time
    assert.equal(film('120/1', '100/1'), '120/1');
    assert.equal(film('1000/1', '1000/1'), '60'); // a browser, which counts milliseconds
    assert.equal(film('90000/1', '2997/100'), '30000/1001');
    assert.equal(film('90000/1', '38/1'), '60');
    assert.equal(film('15/1', '24/1'), '30'); // slow only at the start, as in the dark
    assert.equal(film('30/1', '45/1'), '60');
    assert.equal(film('0/0', '0/0'), '30');
    assert.equal(film('25/4', '25/4'), '25/4'); // a camera at a door
    for (const rate of ['15000/1001', '25/2', '2997/100', '19001/317']) assert.equal(film(rate, rate, {}, 'matroska,webm'), rate);
    assert.equal(film('20077/618', '20077/618', {}, 'matroska,webm'), '60'); // only the average of a phone video
  });

  it('knows half pictures and GIFs', () => {
    assert.equal(film('50/1', '25/1', { field_order: 'tt' }), '25/1');
    assert.equal(film('60000/1001', '30000/1001', { field_order: undefined }), '30000/1001');
    const gif = { codec_name: 'gif', field_order: undefined };
    assert.equal(film('100/3', '100/3', gif), '100/3');
    assert.equal(film('100/1', '11/1', gif), '50');
    assert.equal(film('1/2', '27/4', gif), '50');
  });
});

describe('Videos on the way to another format', () => {
  let converter;
  let convert;
  let available;
  let file;
  const ffmpeg = (...args) => run(resolveFfmpegCommand(), ['-v', 'error', '-y', ...args]);
  const probe = async (target) => {
    const { stdout } = await run(resolveFfprobeCommand(), ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', target]);
    const { streams, format } = JSON.parse(stdout);
    const picture = streams.find((s) => s.codec_type === 'video');
    return { streams, picture, size: picture && `${picture.width}x${picture.height}`, seconds: Number(format.duration) };
  };
  /** The average colour of a region, as which of red, green and blue are bright. */
  const colourAt = async (target, x, y, seconds = 0) => {
    const filter = `crop=8:8:(iw-8)*${x}:(ih-8)*${y},scale=1:1,format=rgb24`;
    const args = ['-v', 'error', '-ss', String(seconds), '-i', target, '-vf', filter, '-frames:v', '1', '-f', 'rawvideo', '-'];
    const { stdout } = await run(resolveFfmpegCommand(), args, { encoding: 'buffer' });
    return [...stdout.subarray(0, 3)].map((v) => (v > 110 ? 1 : 0)).join('');
  };
  const volumeOf = async (target, ...args) => {
    const { stderr } = await run(resolveFfmpegCommand(), ['-hide_banner', ...args, '-i', target, '-vn', '-af', 'volumedetect', '-f', 'null', '-']);
    return { mean: Number(/mean_volume: (-?[\d.]+)/.exec(stderr)[1]), max: Number(/max_volume: (-?[\d.]+)/.exec(stderr)[1]) };
  };

  before(async () => {
    converter = await createConverter('edits');
    convert = converter.convert;
    file = (name) => path.join(converter.work, name);
    available = (await detectFfmpeg()).available;
    if (!available) return;
    // Red on the left, blue on the right, and a green bar along the top
    const picture = 'color=red:s=320x180:d=2:r=10,drawbox=x=160:y=0:w=160:h=180:color=blue:t=fill,drawbox=x=0:y=0:w=320:h=40:color=lime:t=fill';
    const sound = ['-f', 'lavfi', '-i', 'sine=d=2:r=48000'];
    await ffmpeg('-f', 'lavfi', '-i', picture, ...sound, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file('flag.mp4'));
    await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=d=6:s=640x360:r=30,noise=alls=40:allf=t', '-f', 'lavfi', '-i', 'sine=d=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file('noisy.mp4'));
  });
  after(() => converter.dispose());
  const test = (name, body) => it(name, (t) => (available ? body(t) : t.skip('FFmpeg is not available')));

  test('turns, mirrors and crops like pictures', async () => {
    const turned = (await convert('flag.mp4', file('flag.mp4'), 'mp4', { rotate: 90 })).outputPath;
    assert.equal((await probe(turned)).size, '180x320');
    assert.deepEqual([await colourAt(turned, 1, 0.5), await colourAt(turned, 0.2, 0.05), await colourAt(turned, 0.2, 0.95)], ['010', '100', '001']);
    const mirrored = (await convert('flag.mp4', file('flag.mp4'), 'webm', { flop: true })).outputPath;
    assert.deepEqual([await colourAt(mirrored, 0.1, 0.9), await colourAt(mirrored, 0.9, 0.9)], ['001', '100']);
    const square = await convert('flag.mp4', file('flag.mp4'), 'mp4', { cropAspect: '1:1', cropGravity: 'left' });
    assert.equal((await probe(square.outputPath)).size, '180x180');
    assert.equal(await colourAt(square.outputPath, 0.8, 0.9), '100');
    // First turned, then cropped, then scaled, in films as in animations and single pictures
    for (const target of ['mp4', 'gif', 'webp', 'png']) {
      const { outputPath } = await convert('flag.mp4', file('flag.mp4'), target, { rotate: 270, cropAspect: '9:16', resolution: 'original' });
      const { size } = target === 'webp' ? { size: await webpSize(outputPath) } : await probe(outputPath);
      assert.match(size, /^180x3(20|18)$/, target);
    }
    const frame = await convert('flag.mp4', file('flag.mp4'), 'png', { cropAspect: '1:1', resolution: '360p' });
    assert.equal((await probe(frame.outputPath)).size, '180x180');
  });

  /** What a FLAC file says about itself, in samples. */
  const longestBlock = async (target) => (await fs.readFile(target)).readUInt16BE(10);

  const webpSize = async (target) => {
    const { default: sharp } = await import('sharp');
    const { width, height, pageHeight } = await sharp(target, { animated: true }).metadata();
    return `${width}x${pageHeight ?? height}`;
  };

  test('crops what is shown, even where pixels are not square', async () => {
    // As on a DVD: stored as 720x576, shown as 16:9
    await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=d=0.5:s=720x576:r=10,setsar=64/45', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('disc.mp4'));
    const { picture } = await probe((await convert('disc.mp4', file('disc.mp4'), 'mp4', { cropAspect: '1:1' })).outputPath);
    const [n, d] = picture.sample_aspect_ratio.split(':').map(Number);
    assert.ok(Math.abs((picture.width * n) / d / picture.height - 1) < 0.01, `${picture.width}x${picture.height} ${picture.sample_aspect_ratio}`);
  });

  test('makes the sound louder or quieter, without touching the picture when only the container changes', async () => {
    const before = await volumeOf(file('flag.mp4'));
    const near = (actual, wanted, label) => assert.ok(Math.abs(actual - wanted) < 1.5, `${label}: ${actual} instead of ${wanted}`);
    near((await volumeOf((await convert('flag.mp4', file('flag.mp4'), 'mp4', { volume: 200 })).outputPath)).mean, before.mean + 6, 'mp4');
    near((await volumeOf((await convert('flag.mp4', file('flag.mp4'), 'webm', { volume: 50 })).outputPath)).mean, before.mean - 6, 'webm');
    near((await volumeOf((await convert('flag.mp4', file('flag.mp4'), 'mp3', { volume: 200 })).outputPath)).mean, before.mean + 6, 'mp3');
    const copied = await convert('flag.mp4', file('flag.mp4'), 'mkv', { remuxCopy: true, volume: 200 });
    assert.match(copied.result.engineUsed, /Remux/);
    assert.deepEqual(copied.warnings, []);
    near((await volumeOf(copied.outputPath)).mean, before.mean + 6, 'mkv');
    // Held down where it would not fit any more, and never cut off
    await ffmpeg('-f', 'lavfi', '-i', 'sine=d=1:r=48000', '-af', 'volume=15dB', file('loud.wav'));
    const louder = await volumeOf((await convert('loud.wav', file('loud.wav'), 'wav', { volume: 400 })).outputPath);
    assert.ok(louder.max <= -0.1 && louder.max > -1.5, `${louder.max}`);
  });

  test('keeps to the size, in every kind of file', async () => {
    const source = (await fs.stat(file('noisy.mp4'))).size;
    const jobs = [['mp4', {}], ['mp4', { videoCodec: 'h265' }], ['webm', {}], ['avi', {}], ['wmv', {}], ['3gp', {}], ['mpegts', {}], ['mkv', { remuxCopy: true }]];
    for (const [target, options] of jobs) {
      const label = `${target} ${JSON.stringify(options)}`;
      const { bytes, outputPath } = await convert('noisy.mp4', file('noisy.mp4'), target, { ...options, targetSizeKB: 400 });
      assert.ok(source > 1000 * KB && bytes.length <= 400 * KB && bytes.length > 200 * KB, `${label}: ${bytes.length}`);
      assert.ok(Math.abs((await probe(outputPath)).seconds - 6) < 0.3, label);
    }
  });

  test('keeps to the size when a phone filmed unevenly', async () => {
    const uneven = "testsrc2=d=4:s=480x270:r=30,noise=alls=20:allf=t,settb=1/90000,select='not(eq(mod(n,37),5))',setpts='PTS+trunc(random(0)*900)'";
    const passthrough = ['-fps_mode', 'passthrough', '-video_track_timescale', '90000'];
    await ffmpeg('-f', 'lavfi', '-i', uneven, '-f', 'lavfi', '-i', 'sine=d=4:r=16000', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...passthrough, file('uneven.mp4'));
    for (const target of ['mp4', 'avi', 'wmv', 'ogv', 'webm']) {
      const { bytes, outputPath } = await convert('uneven.mp4', file('uneven.mp4'), target, { targetSizeKB: 250 });
      assert.ok(bytes.length <= 250 * KB && bytes.length > 100 * KB, `${target}: ${bytes.length}`);
      const { picture, seconds } = await probe(outputPath);
      assert.equal(picture.r_frame_rate, '30/1', target);
      assert.ok(Math.abs(seconds - 4) < 0.3, `${target}: ${seconds}`);
    }
  });

  test('makes the picture smaller when an old format cannot do it with fewer bits', async () => {
    for (const target of ['avi', 'wmv']) {
      const { bytes, outputPath, warnings } = await convert('noisy.mp4', file('noisy.mp4'), target, { targetSizeKB: 100, trimEnd: 2 });
      assert.ok(bytes.length <= 100 * KB, `${target}: ${bytes.length}`);
      const { height } = (await probe(outputPath)).picture;
      assert.ok(height < 360, `${target}: ${height}`);
      assert.match(warnings.join(), new RegExp(`为了放进 100 KB，画面缩小到了 ${height}p`));
    }
    await ffmpeg('-i', file('noisy.mp4'), '-t', '2', '-vf', 'scale=320:180:flags=neighbor,noise=alls=60:allf=t', '-c:v', 'ffv1', '-an', file('snow.mkv'));
    await assert.rejects(convert('snow.mkv', file('snow.mkv'), 'avi', { targetSizeKB: 40 }), /画面变化太多，用这种旧格式压不到这么小/);
  });

  test('keeps the time that a picture stays, also the last one', async () => {
    const pauses = "testsrc2=d=4:s=320x240:r=50,settb=1/100,select='lt(n,50)+eq(n,100)+eq(n,199)'";
    await ffmpeg('-f', 'lavfi', '-i', pauses, '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', file('pauses.mp4'));
    await ffmpeg('-f', 'lavfi', '-i', pauses, '-fps_mode', 'passthrough', file('pauses.gif'));
    for (const name of ['pauses.mp4', 'pauses.gif']) {
      const wanted = (await probe(file(name))).seconds;
      for (const target of ['mp4', 'mov']) {
        const { picture, seconds } = await probe((await convert(name, file(name), target, { crf: 30 })).outputPath);
        assert.ok(Math.abs(Number(picture.duration) - wanted) < 0.1 && Math.abs(seconds - wanted) < 0.1, `${name} to ${target}: ${picture.duration}, ${seconds} instead of ${wanted}`);
      }
    }
  });

  test('takes the picture that players show', async () => {
    const args = ['-f', 'lavfi', '-i', 'color=red:s=320x180:d=1:r=10', '-f', 'lavfi', '-i', 'color=blue:s=160x90:d=1:r=30,noise=alls=9:allf=t', '-map', '0', '-map', '1', '-disposition:v:0', '0', '-disposition:v:1', 'default'];
    await ffmpeg(...args, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('two.mkv'));
    for (const options of [{}, { targetSizeKB: 40 }]) {
      const { outputPath, warnings } = await convert('two.mkv', file('two.mkv'), 'mp4', options);
      assert.match(warnings.join(), /只保留了 1 条/);
      const { picture, size } = await probe(outputPath);
      assert.deepEqual([picture.nb_frames, size], ['30', '160x90'], JSON.stringify(options));
    }
    for (const target of ['gif', 'webp', 'apng', 'png', 'jpg']) {
      const { data, info } = await sharp((await convert('two.mkv', file('two.mkv'), target)).bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([info.width, info.height, data[0] < 60, data[2] > 180], [160, 90, true, true], target);
    }
    // Only one of these can go into a transport stream or FLV as it is
    await ffmpeg(...args, '-c:v:0', 'libx264', '-c:v:1', 'libvpx-vp9', '-deadline', 'realtime', '-pix_fmt', 'yuv420p', file('kinds.mkv'));
    for (const target of ['mpegts', 'flv', 'mp4']) {
      const { result, outputPath } = await convert('kinds.mkv', file('kinds.mkv'), target, { remuxCopy: true });
      const { picture } = await probe(outputPath);
      assert.deepEqual([/Remux/.test(result.engineUsed), picture.codec_name, picture.width], target === 'mp4' ? [true, 'vp9', 160] : [false, 'h264', 160], target);
    }
  });

  test('takes sound of any rate into WMV and OGV', async () => {
    for (const rate of [8000, 96_000]) {
      const name = `sound${rate}.mkv`;
      await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=d=2:s=320x240:r=10', '-f', 'lavfi', '-i', `sine=d=2:r=${rate}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'flac', file(name));
      for (const target of ['wmv', 'ogv']) {
        for (const options of [{}, { targetSizeKB: 100 }]) {
          const { streams } = await probe((await convert(name, file(name), target, options)).outputPath);
          assert.deepEqual(streams.map((s) => s.codec_type).sort(), ['audio', 'video'], `${rate} to ${target}`);
        }
      }
    }
  });

  it('says that the disk is full, not that the file is broken', async (t) => {
    if (!available || process.platform !== 'linux') return t.skip('needs FFmpeg and a disk that is always full');
    const full = runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc2=d=4:s=640x360,noise=alls=40:allf=t', '-c:v', 'libx264', '-f', 'mpegts', '/dev/full']);
    await assert.rejects(full, (err) => plainFailure(err, 'mp4').message === '磁盘空间不足');
  });

  test('says how the picture had to shrink, and when it is hopeless', async () => {
    const small = await convert('noisy.mp4', file('noisy.mp4'), 'mp4', { targetSizeKB: 150 });
    assert.ok(small.bytes.length <= 150 * KB);
    assert.equal((await probe(small.outputPath)).picture.height, 240);
    assert.match(small.warnings.join(), /为了放进 150 KB，画面缩小到了 240p/);
    await assert.rejects(convert('noisy.mp4', file('noisy.mp4'), 'mp4', { targetSizeKB: 30 }), /这段视频长 0:06，压到 30 KB 就糊得看不清了/);
  });

  test('leaves a video alone that is small enough', async () => {
    const plain = await convert('flag.mp4', file('flag.mp4'), 'mp4', {});
    const limited = await convert('flag.mp4', file('flag.mp4'), 'mp4', { targetSizeKB: 5000 });
    assert.equal(limited.bytes.length, plain.bytes.length);
    assert.match((await convert('flag.mp4', file('flag.mp4'), 'mkv', { remuxCopy: true, targetSizeKB: 5000 })).result.engineUsed, /Remux/);
  });

  describe('merged', () => {
    const merge = async (names, options) => {
      const ids = [];
      for (const name of names) ids.push((await converter.manager.registerUpload(file(name), name, path.extname(name).slice(1), '')).id);
      const result = await converter.manager.runMediaMerge(ids, options);
      return { result, outputPath: converter.manager.outputs.get(result.jobId).outputPath };
    };
    before(async () => {
      if (!available) return;
      const clip = (name, colour, more = [], encoding = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']) =>
        ffmpeg('-f', 'lavfi', '-i', `color=${colour}:s=320x180:d=1:r=25`, '-f', 'lavfi', '-i', 'sine=d=1:r=48000', ...more, ...encoding, file(name));
      await clip("it's red.mp4", 'red');
      await clip('蓝.mp4', 'blue');
      await ffmpeg('-f', 'lavfi', '-i', 'color=lime:s=180x320:d=1:r=30', '-c:v', 'libvpx', file('tall.webm'));
      await ffmpeg('-display_rotation:v:0', '90', '-i', file("it's red.mp4"), '-c', 'copy', file('turned.mp4')).catch(() => {});
      for (const [name, hertz] of [['a.mp3', 300], ['b.mp3', 600]]) await ffmpeg('-f', 'lavfi', '-i', `sine=f=${hertz}:d=1:r=44100`, file(name));
      await ffmpeg('-f', 'lavfi', '-i', 'sine=f=900:d=1:r=22050', file('c.wav'));
    });

    test('strings clips of the same kind together as they are', async () => {
      const { result, outputPath } = await merge(["it's red.mp4", '蓝.mp4', "it's red.mp4"], { target: 'mp4' });
      assert.match(result.engineUsed, /Copy/);
      assert.equal(result.outputName, "it's red-merged-3files.mp4");
      const { seconds, size, streams } = await probe(outputPath);
      assert.ok(Math.abs(seconds - 3) < 0.2, `${seconds}`);
      assert.deepEqual([size, streams.length], ['320x180', 2]);
      assert.deepEqual([await colourAt(outputPath, 0.5, 0.5, 0.5), await colourAt(outputPath, 0.5, 0.5, 1.5), await colourAt(outputPath, 0.5, 0.5, 2.5)], ['100', '001', '100']);
    });

    test('brings different clips to the size of the first', async () => {
      const { result, outputPath } = await merge(['蓝.mp4', 'tall.webm', "it's red.mp4"], { target: 'mp4', quality: 'compact' });
      const { seconds, size, picture } = await probe(outputPath);
      assert.ok(Math.abs(seconds - 3) < 0.2, `${seconds}`);
      assert.deepEqual([size, picture.r_frame_rate], ['320x180', '25/1']);
      assert.deepEqual([await colourAt(outputPath, 0.5, 0.5, 1.5), await colourAt(outputPath, 0.05, 0.5, 1.5), await colourAt(outputPath, 0.05, 0.5, 2.5)], ['010', '000', '100']);
      assert.match(result.warnings.join(), /黑边/);
      // Silence where the clip has none, and the sound of the last one at its place
      assert.ok((await volumeOf(outputPath, '-ss', '1.2', '-t', '0.6')).max < -60);
      assert.ok((await volumeOf(outputPath, '-ss', '2.2', '-t', '0.6')).mean > -40);
    });

    test('leaves out what was cut off without touching the picture', async () => {
      await ffmpeg('-f', 'lavfi', '-i', 'color=red:s=320x180:d=2:r=25', '-f', 'lavfi', '-i', 'color=blue:s=320x180:d=2:r=25', '-f', 'lavfi', '-i', 'sine=d=4:r=48000', ...['-filter_complex', '[0:v][1:v]concat[v]', '-map', '[v]', '-map', '2:a'], '-c:v', 'libx264', '-g', '250', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file('long.mp4'));
      const { outputPath } = await converter.convert('long.mp4', file('long.mp4'), 'mp4', { remuxCopy: true, trimStart: 2.4 });
      await fs.copyFile(outputPath, file('cut.mp4'));
      const { seconds } = await probe(file('cut.mp4'));
      const merged = await merge(['cut.mp4', 'cut.mp4'], { target: 'mp4' });
      const both = (await probe(merged.outputPath)).seconds;
      assert.ok(Math.abs(both - 2 * seconds) < 0.3, `${both} instead of twice ${seconds}`);
      // What was cut off was red
      if (seconds < 2) for (const at of [0.2, seconds + 0.2]) assert.equal(await colourAt(merged.outputPath, 0.5, 0.5, at), '001', `${at}`);
    });

    test('does not slow all of them down because nothing moves in the first', async () => {
      await ffmpeg('-f', 'lavfi', '-i', "color=red:s=320x180:d=2:r=30,select='not(mod(n,10))'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', file('still.mp4'));
      await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1:r=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('moving.mp4'));
      const rateOf = async (...names) => (await probe((await merge(names, { target: 'mp4' })).outputPath)).picture.r_frame_rate;
      assert.equal(await rateOf('still.mp4', 'moving.mp4'), '30/1');
      // Nor because the first is from an old camera
      await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1:r=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('old.mp4'));
      assert.equal(await rateOf('old.mp4', 'moving.mp4'), '30/1');
    });

    test('keeps a video upright that was filmed so', async (t) => {
      if (!(await fs.stat(file('turned.mp4')).catch(() => null))) return t.skip('this FFmpeg cannot make one');
      const { outputPath } = await merge(['turned.mp4', 'turned.mp4'], { target: 'mp4' });
      const { picture } = await probe(outputPath);
      const isTurned = (picture.side_data_list ?? []).some((d) => Math.abs(d.rotation) === 90);
      assert.equal(isTurned ? picture.width : picture.height, 320);
      assert.equal(isTurned ? picture.height : picture.width, 180);
    });

    test('merges sound of all kinds', async () => {
      const same = await merge(['a.mp3', 'b.mp3'], { target: 'mp3' });
      assert.match(same.result.engineUsed, /Copy/);
      assert.ok(Math.abs((await probe(same.outputPath)).seconds - 2) < 0.2);
      for (const target of ['mp3', 'm4a', 'flac', 'wav']) {
        const { result, outputPath } = await merge(['a.mp3', 'c.wav', 'b.mp3'], { target });
        assert.equal(result.outputCategory, 'audio');
        const { seconds } = await probe(outputPath);
        assert.ok(Math.abs(seconds - 3) < 0.25, `${target}: ${seconds}`);
        if (target === 'flac') assert.equal(await longestBlock(outputPath), 4608);
      }
      // The sound of an MP3 starts with a few samples only, which once decided how long all blocks were
      assert.equal(await longestBlock((await convert('a.mp3', file('a.mp3'), 'flac')).outputPath), 4608);
    });

    test('names the file that cannot be used, and leaves nothing behind', async () => {
      await fs.writeFile(file('broken.mp4'), 'no video at all');
      await assert.rejects(merge(['蓝.mp4', 'broken.mp4'], { target: 'mp4' }), /“broken\.mp4”已损坏/);
      await assert.rejects(merge(['蓝.mp4', 'a.mp3'], { target: 'mp4' }), /“a\.mp3”不是视频/);
      await assert.rejects(merge(['蓝.mp4'], { target: 'mp4' }), /至少要有 2 个/);
      await assert.rejects(merge(['蓝.mp4', '蓝.mp4'], { target: 'exe' }), /未知目标格式/);
      const left = (await fs.readdir(converter.manager.tempRoot)).filter((name) => /^(merge|passes)-/.test(name));
      assert.deepEqual(left, []);
    });
  });
});
