// Files that Mutabo only reads: Photoshop and camera originals, films and music from other times, e-books, more archives.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import sharp from 'sharp';
import * as tar from 'tar';

import { detectFfmpeg } from '../dist-server/server/engines/mediaEngine.js';
import { resolveFfmpegCommand, resolveFfprobeCommand } from '../dist-server/server/engines/ffmpegLocator.js';
import { withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { detectSevenZip, resolveSevenZipCommand } from '../dist-server/server/engines/sevenZipLocator.js';
import { sniffFileFormat } from '../dist-server/server/registry/fileSniffer.js';
import { createConverter } from './helpers/convert.mjs';

const run = promisify(execFile);
const u16 = (...values) => Buffer.from(values.flatMap((v) => [(v >> 8) & 255, v & 255]));
const u32 = (...values) => Buffer.from(values.flatMap((v) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]));
const latin = (text) => Buffer.from(text, 'latin1');

let converter;
let convert;
let hasFfmpeg;
let hasSevenZip;

before(async () => {
  converter = await createConverter('formats');
  convert = converter.convert;
  hasFfmpeg = (await detectFfmpeg()).available;
  hasSevenZip = (await detectSevenZip()).available;
});
after(() => converter.dispose());

const pixelsOf = async (bytes) => {
  const { data, info } = await sharp(bytes).ensureAlpha().toColourspace('srgb').raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  return { ...info, at: (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)] };
};
const isNear = (found, wanted, within = 12) => assert.ok(wanted.every((v, i) => Math.abs(v - found[i]) <= within), `${found} is not about ${wanted}`);

describe('Telling files apart by what is in them', () => {
  it('knows them by their first bytes, whatever they are called', async () => {
    const samples = {
      psd: latin('8BPS\0\x01'),
      mpg: Buffer.from([0, 0, 1, 0xba, 0x44, 0, 4]),
      rmvb: latin('.RMF\0\0\0\x12'),
      mxf: Buffer.from([0x06, 0x0e, 0x2b, 0x34, 0x02, 0x05, 0x01, 0x01, 0x0d]),
      ape: latin('MAC \x96\x0f\0\0'),
      wv: latin('wvpk\0\0\0\0'),
      dsf: latin('DSD \x1c\0\0\0\0\0\0\0'),
      caf: latin('caff\0\x01\0\0'),
      raw: latin('FUJIFILMCCD-RAW 0201'),
      xz: latin('\xfd7zXZ\0\0\x04'),
      bz2: latin('BZh91AY&SY'),
      zst: Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 4]),
      cab: latin('MSCF\0\0\0\0\x80\0\0\0'),
    };
    for (const [format, start] of Object.entries(samples)) {
      const file = path.join(converter.work, 'unknown.bin');
      await fs.writeFile(file, Buffer.concat([start, Buffer.alloc(600)]));
      assert.equal((await sniffFileFormat(file, 'unknown.bin')).formatId, format);
    }
  });

  it('knows compressed files whatever their data look like', async () => {
    // Behind the letters come any bytes. By chance, many of them look like the text of an old computer
    const file = path.join(converter.work, 'any.bin');
    for (let seed = 1; seed <= 60; seed++) {
      const data = Buffer.from(Array.from({ length: 600 }, (_, i) => 0x80 + ((seed * 7919 + i * 104_729) % 0x7f)));
      await fs.writeFile(file, Buffer.concat([latin('BZh91AY&SY'), data]));
      assert.equal((await sniffFileFormat(file, 'backup.tar.bz2')).formatId, 'bz2', `seed ${seed}`);
    }
  });

  it('does not take a text for one of them because of its first letters', async () => {
    const file = path.join(converter.work, 'letters.bin');
    const texts = {
      'network.csv': ['MAC Address,IP Address,Name\naa:bb,10.0.0.1,Printer\naa:cc,10.0.0.2,Router\n', 'csv'],
      'notes.txt': ['DSD is a way to store music.\n', 'txt'],
      'cafes.txt': ['caffè latte, caffè nero\n', 'txt'],
      'games.txt': ['MMORPGs to play\n', 'txt'],
      'short.txt': ['8BPS', 'txt'],
      'video.txt': ['FLV files are from the days of Flash\n', 'txt'],
      'gif.txt': ['GIF89a is a format from 1989\n', 'txt'],
      'ogg.txt': ['OggS begins every page\n', 'txt'],
      'flac.txt': ['fLaC begins the file\n', 'txt'],
      'phone.txt': ['#!AMR is how voice notes of old phones begin\n', 'txt'],
      // As in a list of genes: every 188th byte of a television recording is a G
      'genes.txt': [`G${'ACT'.repeat(63).slice(0, 187)}`.repeat(4), 'txt'],
    };
    for (const [name, [text, format]] of Object.entries(texts)) {
      await fs.writeFile(file, text);
      assert.equal((await sniffFileFormat(file, name)).formatId, format, name);
    }
  });

  it('knows camera originals from ordinary TIFF pictures', async () => {
    const file = path.join(converter.work, 'tiff.bin');
    await fs.writeFile(file, Buffer.concat([latin('II*\0\x08\0\0\0'), Buffer.alloc(64)]));
    assert.equal((await sniffFileFormat(file, 'scan.tif')).formatId, 'tiff');
    for (const name of ['a.nef', 'a.ARW', 'a.dng']) assert.equal((await sniffFileFormat(file, name)).formatId, 'raw', name);
    await fs.writeFile(file, Buffer.concat([latin('II*\0\x10\0\0\0CR\x02\0'), Buffer.alloc(64)]));
    assert.equal((await sniffFileFormat(file, 'renamed.tif')).formatId, 'raw');
    // Where others have the first pixels, they may happen to be these two letters
    await fs.writeFile(file, Buffer.concat([latin('II*\0\x80\0\0\0CRCRCR'), Buffer.alloc(200)]));
    assert.equal((await sniffFileFormat(file, 'scan.tif')).formatId, 'tiff');
  });

  it('looks behind the tag of an MP3 that other programs put in front of lossless music', async () => {
    const file = path.join(converter.work, 'tagged.bin');
    const tag = Buffer.concat([latin('ID3\x03\0\0'), Buffer.from([0, 0, 1, 0]), Buffer.alloc(128)]);
    for (const [start, format] of [['fLaC', 'flac'], ['MAC ', 'ape'], ['\xff\xfb\x90\0', 'mp3']]) {
      await fs.writeFile(file, Buffer.concat([tag, latin(start), Buffer.alloc(64)]));
      assert.equal((await sniffFileFormat(file, 'music.bin')).formatId, format);
    }
  });

  it('refuses a file that only has the name', async () => {
    const file = path.join(converter.work, 'fake.bin');
    await fs.writeFile(file, Buffer.from([1, 0, 2, 0, 3, 0, 255, 254]));
    for (const name of ['a.psd', 'a.cr2', 'a.vob', 'a.ape', 'a.epub', 'a.iso']) {
      await assert.rejects(sniffFileFormat(file, name), /内容不是有效的/, name);
    }
  });
});

/** The picture at the end of a Photoshop file, from one function that gives the numbers of a pixel. */
function photoshop({ width, height, channels, depth = 8, mode, pixel, layers = 0, compression = 0, large = false, resources = [], palette = Buffer.alloc(0) }) {
  const rowBytes = Math.ceil((width * depth) / 8);
  const planes = Array.from({ length: channels }, (_, channel) =>
    Array.from({ length: height }, (_unused, y) => {
      const row = Buffer.alloc(rowBytes);
      for (let x = 0; x < width; x++) {
        const value = pixel(x, y)[channel];
        if (depth === 1) row[x >> 3] |= value << (7 - (x & 7));
        else if (depth === 8) row[x] = value;
        else if (depth === 16) row.writeUInt16BE(value, x * 2);
        else row.writeFloatBE(value, x * 4);
      }
      return row;
    })
  ).flat();
  let data;
  if (compression === 0) data = Buffer.concat(planes);
  else if (compression === 1) {
    // Every row as repeats of single bytes, which is allowed though not small
    const packed = planes.map((row) => Buffer.from([...row].flatMap((byte) => [0, byte])));
    data = Buffer.concat([...packed.map((row) => (large ? u32(row.length) : u16(row.length))), ...packed]);
  } else {
    if (compression === 3) {
      for (const row of planes) {
        if (depth === 8) for (let i = row.length - 1; i > 0; i--) row[i] = (row[i] - row[i - 1]) & 255;
        else for (let i = row.length - 2; i > 0; i -= 2) row.writeUInt16BE((row.readUInt16BE(i) - row.readUInt16BE(i - 2)) & 0xffff, i);
      }
    }
    data = zlib.deflateSync(Buffer.concat(planes));
  }
  const length = (n) => (large ? Buffer.concat([u32(0), u32(n)]) : u32(n));
  const blocks = Buffer.concat(resources.map(([id, content]) => Buffer.concat([latin('8BIM'), u16(id), u16(0), u32(content.length), content, Buffer.alloc(content.length % 2)])));
  const layerInfo = layers ? Buffer.concat([length(4), u16(layers & 0xffff), u16(0)]) : Buffer.alloc(0);
  return Buffer.concat([
    latin('8BPS'), u16(large ? 2 : 1), Buffer.alloc(6), u16(channels), u32(height, width), u16(depth, mode),
    u32(palette.length), palette, u32(blocks.length), blocks, length(layerInfo.length), layerInfo, u16(compression), data,
  ]);
}

describe('Photoshop files', () => {
  const RED = [254, 0, 0, 255];
  const halves = (left, right) => (x) => (x < 8 ? left : right);

  it('reads every kind of colour that Photoshop has a picture for', async () => {
    const base = { width: 16, height: 6 };
    const kinds = {
      rgb: [{ channels: 3, mode: 3, pixel: halves([254, 0, 0], [0, 0, 255]) }, RED, [0, 0, 255, 255]],
      packed: [{ channels: 3, mode: 3, compression: 1, pixel: halves([254, 0, 0], [0, 0, 255]) }, RED, [0, 0, 255, 255]],
      large: [{ channels: 3, mode: 3, compression: 1, large: true, pixel: halves([254, 0, 0], [0, 0, 255]) }, RED, [0, 0, 255, 255]],
      zipped: [{ channels: 3, mode: 3, compression: 2, pixel: halves([254, 0, 0], [0, 0, 255]) }, RED, [0, 0, 255, 255]],
      predicted: [{ channels: 3, mode: 3, depth: 16, compression: 3, pixel: halves([65_000, 0, 0], [0, 0, 65_535]) }, RED, [0, 0, 255, 255]],
      grey: [{ channels: 1, mode: 1, pixel: halves([30], [200]) }, [30, 30, 30, 255], [200, 200, 200, 255]],
      bitmap: [{ channels: 1, mode: 0, depth: 1, pixel: halves([1], [0]) }, [0, 0, 0, 255], [255, 255, 255, 255]],
      palette: [
        { channels: 1, mode: 2, pixel: halves([0], [1]), palette: Buffer.concat([[254, 10], [0, 20], [0, 250]].map((c) => Buffer.concat([Buffer.from(c), Buffer.alloc(254)]))) },
        RED, [10, 20, 250, 255],
      ],
      lab: [{ channels: 3, mode: 9, pixel: halves([136, 208, 195], [255, 128, 128]) }, [255, 0, 0, 255], [255, 255, 255, 255]],
      lab16: [{ channels: 3, mode: 9, depth: 16, pixel: halves([136, 208, 195].map((v) => v * 256), [65_535, 32_768, 32_768]) }, [255, 0, 0, 255], [255, 255, 255, 255]],
      light: [{ channels: 3, mode: 3, depth: 32, pixel: halves([1, 0, 0], [0.2140, 0.2140, 0.2140]) }, [255, 0, 0, 255], [127, 127, 127, 255]],
      lightGrey: [{ channels: 1, mode: 1, depth: 32, pixel: halves([1], [0.2140]) }, [255, 255, 255, 255], [127, 127, 127, 255]],
      clearGrey: [{ channels: 2, mode: 1, depth: 32, layers: -1, pixel: halves([1, 1], [1, 0]) }, [255, 255, 255, 255], [0, 0, 0, 0]],
    };
    for (const [name, [file, left, right]] of Object.entries(kinds)) {
      const { bytes, result } = await convert(`${name}.psd`, photoshop({ ...base, ...file }), 'png');
      const picture = await pixelsOf(bytes);
      assert.deepEqual([picture.width, picture.height], [16, 6], name);
      isNear(picture.at(2, 3), left);
      isNear(picture.at(13, 3), right);
      assert.equal(result.outputFormat, 'png');
    }
  });

  it('turns printing colours into those of a screen', async () => {
    // Stored upside down: 0 is full ink
    const { bytes } = await convert('print.psd', photoshop({ width: 8, height: 8, channels: 4, mode: 4, pixel: () => [255, 0, 0, 255] }), 'png');
    const [r, g, b] = (await pixelsOf(bytes)).at(4, 4);
    assert.ok(r > 200 && g < 80 && b < 80, `${r},${g},${b}`);
  });

  it('keeps what is transparent, without the white that Photoshop blends into it', async () => {
    const half = (colour) => Math.round(colour * 0.5 + 255 * 0.5);
    const file = photoshop({ width: 8, height: 4, channels: 4, mode: 3, layers: -1, pixel: (x) => (x < 4 ? [255, 255, 255, 0] : [half(200), half(0), half(0), 128]) });
    const picture = await pixelsOf((await convert('logo.psd', file, 'png')).bytes);
    assert.equal(picture.at(1, 1)[3], 0);
    isNear(picture.at(6, 1), [200, 0, 0, 128], 3);
    // Without the sign for it, the fourth channel is a selection that somebody has saved
    const selection = photoshop({ width: 8, height: 4, channels: 4, mode: 3, layers: 1, pixel: () => [10, 20, 30, 0] });
    isNear((await pixelsOf((await convert('selection.psd', selection, 'png')).bytes)).at(1, 1), [10, 20, 30, 255], 2);
  });

  it('keeps 16 bits and the resolution', async () => {
    const resolution = Buffer.concat([u32(300 * 65_536), u16(1, 1), u32(300 * 65_536), u16(1, 1)]);
    const file = photoshop({ width: 40, height: 4, channels: 3, depth: 16, mode: 3, pixel: (x) => [x * 40, 0, 0], resources: [[1005, resolution]] });
    const { bytes } = await convert('deep.psd', file, 'png');
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.depth, 'ushort');
    const pdf = await convert('deep.psd', file, 'pdf');
    const size = await withPdfDocument(pdf.bytes, (doc) => doc.getPageSize(0));
    assert.ok(Math.abs(size.width - (40 / 300) * 72) < 1, `${size.width} points`);
  });

  it('says what to do about a file without the picture', async () => {
    const file = photoshop({ width: 8, height: 4, channels: 3, mode: 3, pixel: () => [255, 255, 255], resources: [[1057, Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 0])]] });
    await assert.rejects(convert('layers.psd', file, 'png'), /最大兼容/);
    await assert.rejects(convert('half.psd', photoshop({ width: 80, height: 40, channels: 3, mode: 3, pixel: () => [1, 2, 3] }).subarray(0, 400), 'png'), /已损坏或不完整/);
  });
});

/** A TIFF as cameras write it: `directories` are lists of [tag, type, values], where a value may be another list. */
function cameraTiff(directory, photos) {
  const parts = [Buffer.concat([latin('MM\0*'), u32(8)])];
  let at = 8;
  const add = (data) => {
    const even = data.length % 2 ? Buffer.concat([data, Buffer.alloc(1)]) : data;
    parts.push(even);
    at += even.length;
    return at - even.length;
  };
  // Photos first in the calculation: every directory has a fixed size, so the places are known before anything is written
  const write = (entries) => {
    const start = at;
    const size = 2 + entries.length * 12 + 4;
    at += size;
    const index = parts.push(Buffer.alloc(0)) - 1;
    const lines = [...entries].sort((a, b) => a[0] - b[0]).map(([tag, type, value]) => {
      if (Array.isArray(value)) return Buffer.concat([u16(tag, 4), u32(1, write(value))]);
      if (Buffer.isBuffer(value)) return Buffer.concat([u16(tag, type), u32(type === 5 ? value.length / 8 : value.length, add(value))]);
      if (typeof value === 'string') return Buffer.concat([u16(tag, 2), u32(value.length + 1, add(latin(`${value}\0`)))]);
      return Buffer.concat([u16(tag, type), u32(1), type === 3 ? u16(value, 0) : u32(value)]);
    });
    parts[index] = Buffer.concat([u16(entries.length), ...lines, u32(0)]);
    return start;
  };
  write(directory);
  for (const photo of photos) add(photo);
  return Buffer.concat(parts);
}

describe('Camera originals', () => {
  const photo = (width, height, colour, orientation) => {
    const picture = sharp({ create: { width, height, channels: 3, background: colour } });
    // Red at the top, so that turning shows
    const top = { input: { create: { width, height: Math.round(height / 4), channels: 3, background: '#ff0000' } }, left: 0, top: 0 };
    return (orientation ? picture.composite([top]).withMetadata({ orientation }) : picture.composite([top])).jpeg().toBuffer();
  };
  const facts = (orientation) => [
    [0x0100, 4, 1600], [0x0101, 4, 1200], [0x010f, 2, 'Testcam'], [0x0110, 2, 'Model One'], [0x0112, 3, orientation], [0x0132, 2, '2026:05:01 10:20:30'],
    [0x8769, 4, [[0x829d, 5, u32(28, 10)], [0x8827, 3, 400], [0x9003, 2, '2026:05:01 10:20:30']]],
    [0x8825, 4, [[1, 2, 'N'], [2, 5, u32(48, 1, 8, 1, 0, 1)]]],
  ];

  it('takes out the largest photo, upright and with date, camera and place', async () => {
    const [thumbnail, full] = [await photo(160, 120, '#00ff00'), await photo(1600, 1200, '#0000ff')];
    const { bytes, warnings, result } = await convert('DSC_0001.nef', cameraTiff(facts(6), [thumbnail, full]), 'jpg', { quality: 90 });
    const meta = await sharp(bytes).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 1600]);
    const picture = await pixelsOf(bytes);
    isNear(picture.at(1190, 800), [255, 0, 0, 255], 40); // turned clockwise: what was the top is on the right
    isNear(picture.at(100, 800), [0, 0, 255, 255], 40);
    const exif = meta.exif.toString('latin1');
    for (const kept of ['Testcam', 'Model One', '2026:05:01 10:20:30']) assert.ok(exif.includes(kept), kept);
    assert.ok(warnings.some((w) => /拍摄地点/.test(w)));
    assert.ok(!warnings.some((w) => /小照片/.test(w)));
    assert.ok(result.outputSize > 0);
    const clean = await convert('DSC_0001.nef', cameraTiff(facts(1), [full]), 'jpg', { stripMetadata: true });
    assert.equal((await sharp(clean.bytes).metadata()).exif, undefined);
  });

  it('believes the photo when it says itself how it is held', async () => {
    const turned = await photo(1600, 1200, '#0000ff', 8);
    const { bytes } = await convert('P1000001.rw2', cameraTiff(facts(1), [turned]), 'jpg');
    const meta = await sharp(bytes).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 1600]);
  });

  it('is not taken in by the pieces of the original', async () => {
    const [piece, preview] = [await photo(1500, 1100, '#00ff00'), await photo(1200, 900, '#0000ff')];
    // Two tiles, both JPEG. Their places: behind the header and the directory with its two offsets
    const lengthOf = (entries) => cameraTiff(entries, []).length;
    const entries = (at) => [[0x0100, 4, 3000], [0x0101, 4, 1100], [0x0112, 3, 1], [0x0144, 4, 0]].map(([tag, type, value]) => (tag === 0x0144 ? [tag, type, at] : [tag, type, value]));
    const start = lengthOf(entries(0)) + 8;
    const offsets = u32(start, start + piece.length + (piece.length % 2));
    const head = cameraTiff(entries(0), []);
    head.writeUInt32BE(2, 10 + 3 * 12 + 4); // two offsets
    head.writeUInt32BE(head.length, 10 + 3 * 12 + 8);
    const even = (data) => Buffer.concat([data, Buffer.alloc(data.length % 2)]);
    const file = Buffer.concat([head, offsets, even(piece), even(piece), preview]);
    const { bytes, warnings } = await convert('lossy.dng', file, 'png');
    const picture = await pixelsOf(bytes);
    assert.deepEqual([picture.width, picture.height], [1200, 900]);
    isNear(picture.at(600, 800), [0, 0, 255, 255], 40);
    assert.ok(warnings.some((w) => /小照片（1200 × 900）/.test(w)), 'the original has three times as many pixels');
  });

  it('reads the boxes of Canon', async () => {
    const box = (name, content) => Buffer.concat([u32(content.length + 8), latin(name), content]);
    const [main, exif] = [facts(8).slice(0, 6), facts(8)[6][2]].map((entries) => cameraTiff(entries, []));
    const file = Buffer.concat([
      box('ftyp', latin('crx \0\0\0\x01crx isom')), box('moov', Buffer.concat([box('CMT1', main), box('CMT2', exif)])), box('mdat', await photo(1600, 1200, '#0000ff')),
    ]);
    const { bytes } = await convert('IMG_0001.CR3', file, 'jpg');
    const meta = await sharp(bytes).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 1600]);
    assert.ok(meta.exif.toString('latin1').includes('Testcam'));
  });

  it('is not kept busy by a file that is made of beginnings of photos', async () => {
    // Each one starts a photo, and also is one of the parts in front of all the pictures before it
    const start = Buffer.from([0xff, 0xe0, 0, 5, 0xff, 0xd8, 0xff, 0xff, 0xe0, 0, 2]);
    const file = Buffer.concat([cameraTiff(facts(1), [await photo(1600, 1200, '#0000ff')]), Buffer.alloc(11 * 300_000, start)]);
    const before = process.cpuUsage().user;
    const { bytes } = await convert('busy.nef', file, 'jpg');
    assert.equal((await sharp(bytes).metadata()).width, 1600);
    assert.ok(process.cpuUsage().user - before < 10_000_000, 'too much work');
  });

  it('says so when there is no photo in it', async () => {
    await assert.rejects(convert('empty.arw', cameraTiff(facts(1), []), 'jpg'), /没有相机存好的照片/);
    const several = await convert('small.arw', cameraTiff(facts(1), [await photo(160, 120, '#00ff00')]), 'png');
    assert.ok(several.warnings.some((w) => /小照片（160 × 120）/.test(w)));
  });
});

describe('Films and music from other times', () => {
  const ffmpeg = (...args) => run(resolveFfmpegCommand(), ['-v', 'error', '-y', ...args]);
  const probe = async (target) => {
    const { stdout } = await run(resolveFfprobeCommand(), ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', target]);
    const { streams, format } = JSON.parse(stdout);
    return { codecs: streams.flatMap((s) => (['video', 'audio'].includes(s.codec_type) ? s.codec_name : [])), streams, seconds: Number(format.duration) };
  };
  const film = ['-f', 'lavfi', '-i', 'testsrc=d=2:s=352x288:r=25'];
  const sound = ['-f', 'lavfi', '-i', 'sine=d=2:r=48000'];

  it('makes MP4 out of DVD, camcorder and RealMedia files', async (t) => {
    if (!hasFfmpeg) return t.skip('FFmpeg is not available');
    const files = {
      'dvd.vob': ['-c:v', 'mpeg2video', '-b:v', '2M', '-c:a', 'ac3', '-f', 'vob'],
      'vcd.mpg': ['-c:v', 'mpeg1video', '-c:a', 'mp2', '-f', 'mpeg'],
      'old.rmvb': ['-c:v', 'rv20', '-c:a', 'ac3', '-ac', '2', '-f', 'rm'],
      'studio.mxf': ['-c:v', 'mpeg2video', '-c:a', 'pcm_s16le', '-f', 'mxf'],
    };
    for (const [name, args] of Object.entries(files)) {
      const file = path.join(converter.work, name);
      await ffmpeg(...film, ...sound, ...args, file);
      const { outputPath } = await convert(name, file, 'mp4');
      const { codecs, seconds } = await probe(outputPath);
      assert.deepEqual([...codecs].sort(), ['aac', 'h264'], name);
      assert.ok(Math.abs(seconds - 2) < 0.4, `${name}: ${seconds} s`);
    }
    const { outputPath } = await convert('dvd.vob', path.join(converter.work, 'dvd.vob'), 'mp3');
    assert.deepEqual((await probe(outputPath)).codecs, ['mp3']);
  });

  it('makes FLAC and MP3 out of rare kinds of music', async (t) => {
    if (!hasFfmpeg) return t.skip('FFmpeg is not available');
    const files = { 'song.wv': ['-c:a', 'wavpack'], 'memo.caf': ['-c:a', 'pcm_s16be'], 'track.mka': ['-c:a', 'libopus'], 'book.m4b': ['-c:a', 'aac', '-f', 'ipod'] };
    for (const [name, args] of Object.entries(files)) {
      const file = path.join(converter.work, name);
      await ffmpeg(...sound, ...args, file);
      for (const target of ['flac', 'mp3']) {
        const { outputPath } = await convert(name, file, target);
        const { codecs, seconds } = await probe(outputPath);
        assert.deepEqual(codecs, [target], name);
        assert.ok(Math.abs(seconds - 2) < 0.2, `${name}: ${seconds} s`);
      }
    }
  });

  it('brings the music of SACDs to a rate that players know', async (t) => {
    if (!hasFfmpeg) return t.skip('FFmpeg is not available');
    // One second of silence: as many ones as zeros, 2.8 million of them for either side
    const le = (value, bytes) => Buffer.from(Array.from({ length: bytes }, (_, i) => Math.floor(value / 256 ** i) % 256));
    const samples = 2_822_400;
    const blocks = Math.ceil(samples / 8 / 4096);
    const data = Buffer.alloc(blocks * 4096 * 2, 0x69);
    const format = Buffer.concat([latin('fmt '), le(52, 8), le(1, 4), le(0, 4), le(2, 4), le(2, 4), le(samples, 4), le(1, 4), le(samples, 8), le(4096, 4), le(0, 4)]);
    const file = Buffer.concat([latin('DSD '), le(28, 8), le(28 + 52 + 12 + data.length, 8), le(0, 8), format, latin('data'), le(12 + data.length, 8), data]);
    for (const target of ['flac', 'wav', 'mp3']) {
      const { outputPath } = await convert('sacd.dsf', file, target);
      const { streams, seconds } = await probe(outputPath);
      assert.ok(Number(streams[0].sample_rate) <= 96_000, `${target}: ${streams[0].sample_rate}`);
      assert.ok(Math.abs(seconds - 1) < 0.1, `${target}: ${seconds} s`);
    }
  });
});

describe('E-books', () => {
  const page = (body, head = '') => `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title/>${head}</head><body>${body}</body></html>`;
  async function book(files, { spine, meta = '', extra = {} }) {
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>');
    const type = (name) => (name.endsWith('.png') ? 'image/png' : name.endsWith('.css') ? 'text/css' : 'application/xhtml+xml');
    const items = Object.keys(files).map((name, i) => `<item id="i${i}" href="${encodeURI(name)}" media-type="${type(name)}"/>`).join('');
    const order = spine.map((name) => `<opf:itemref idref="i${Object.keys(files).indexOf(name)}"/>`).join('');
    zip.file('OEBPS/book.opf', `<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf"><opf:metadata>${meta.replace('COVER', `i${Object.keys(files).indexOf('cover.png')}`)}</opf:metadata><opf:manifest>${items.replaceAll('<item', '<opf:item')}</opf:manifest><opf:spine>${order}</opf:spine></opf:package>`);
    for (const [name, content] of Object.entries({ ...files, ...extra })) zip.file(extra[name] ? name : `OEBPS/${name}`, content);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }
  const chapters = {
    'z first.xhtml': page('<a id="top"/><h1>第一章</h1><p>甲看见<a href="a%20second.xhtml#note">注释</a>和<a href="https://example.com/">网站</a>。</p><script>document.title = 1</script>', '<link rel="stylesheet" href="look.css"/>'),
    'a second.xhtml': page('<h1>第二章</h1><p id="note">乙 &amp; 丙。</p><p><img src="pic/one.png" alt=""/><img src="pic/gone.png" alt="没了"/></p>'),
    'look.css': 'body { color: #c00 } h1 { text-align: center }',
  };

  it('puts the chapters in the order of the book', async () => {
    const picture = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#0a0' } }).png().toBuffer();
    const file = await book({ ...chapters, 'pic/one.png': picture }, { spine: ['z first.xhtml', 'a second.xhtml'] });
    const { text } = await convert('书.epub', file, 'txt');
    assert.match(text, /第一章[\s\S]*甲看见注释[\s\S]*第二章[\s\S]*乙 & 丙。/);
    assert.ok(!text.includes('document.title'));

    const html = await convert('书.epub', file, 'html');
    const target = /href="#([^"]+)"/.exec(html.text)[1];
    assert.ok(html.text.includes(`id="${target}"`), 'the link leads to its place');
    assert.ok(html.text.includes('data:image/png;base64,') && !html.text.includes('gone.png'));
    assert.deepEqual(html.warnings, ['书里有 1 张图片打不开，没有放进去']);

    const md = await convert('书.epub', file, 'md');
    assert.match(md.text, /# 第一章\n[\s\S]*注释和\[网站\]\(https:\/\/example\.com\/\)/);

    const pdf = await convert('书.epub', file, 'pdf');
    await withPdfDocument(pdf.bytes, (doc) => assert.equal(doc.pageCount, 2, 'every chapter starts on a page of its own'));
    const word = await convert('书.epub', file, 'docx');
    const xml = await (await JSZip.loadAsync(word.bytes)).file('word/document.xml').async('string');
    assert.ok(xml.includes('第二章') && xml.includes('w:pageBreakBefore') && /CC0000/i.test(xml), 'with the look of the book');
  });

  it('shows the cover, also when only the list of files knows about it', async () => {
    const cover = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#0a0' } }).png().toBuffer();
    const wrapped = page('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image width="6" height="8" xlink:href="cover.png"/></svg>');
    const shown = await convert('a.epub', await book({ 'cover.xhtml': wrapped, ...chapters, 'cover.png': cover }, { spine: ['cover.xhtml', 'z first.xhtml'] }), 'html');
    const listed = await convert('b.epub', await book({ ...chapters, 'cover.png': cover }, { spine: ['z first.xhtml'], meta: '<opf:meta name="cover" content="COVER"/>' }), 'html');
    for (const { text, warnings } of [shown, listed]) {
      assert.equal(text.match(/<img /g).length, 1);
      assert.ok(text.indexOf('<img ') < text.indexOf('第一章'));
      assert.deepEqual(warnings, []);
    }
  });

  it('keeps pages that are nothing but a drawing, and pictures with any description', async () => {
    const picture = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#0a0' } }).png().toBuffer();
    const drawing = '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#c00"/></svg>';
    const file = await book(
      { 'one.svg': drawing, 'two.xhtml': page('<p>2 &lt; 3</p><img alt="2 -> 3" src="pic.png"/>'), 'pic.png': picture },
      { spine: ['one.svg', 'two.xhtml'] }
    );
    const { text, warnings } = await convert('drawn.epub', file, 'html');
    assert.deepEqual(warnings, []);
    assert.ok(text.indexOf('data:image/svg+xml;base64,') > 0 && text.indexOf('data:image/svg+xml;base64,') < text.indexOf('data:image/png;base64,'));
    assert.ok(!text.includes('pic.png'));
    const pdf = await convert('drawn.epub', file, 'pdf');
    await withPdfDocument(pdf.bytes, (doc) => assert.equal(doc.pageCount, 2));
  });

  it('takes along the photos on a drawn page, and says which are gone', async () => {
    const photo = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#0a0' } }).png().toBuffer();
    const drawn = (name) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="30" height="20"><image width="30" height="20" xlink:href="${name}"/></svg>`;
    const file = await book({ 'one.svg': drawn('pic/one.png'), 'two.svg': drawn('pic/gone.png'), 'pic/one.png': photo }, { spine: ['one.svg', 'two.svg'] });
    const { text, warnings } = await convert('photos.epub', file, 'html');
    const [first, second] = [...text.matchAll(/data:image\/svg\+xml;base64,([^"]+)/g)].map(([, data]) => Buffer.from(data, 'base64').toString());
    assert.match(first, /xlink:href="data:image\/png;base64,/);
    assert.match(second, /gone\.png/);
    assert.equal(warnings.length, 1);
    const { data } = await sharp(Buffer.from(first)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([...data.subarray(0, 3)], [0, 170, 0]);
  });

  it('takes along whatever else drawn pages may hold', async () => {
    const png = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#0a0' } }).png().toBuffer();
    const noise = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 80 } } }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
    assert.ok(noise.length > 8_000_000, `${noise.length}`);
    const svg = (inside, more = '') => `<svg xmlns="http://www.w3.org/2000/svg" ${more} width="30" height="20">${inside}</svg>`;
    const files = {
      'old.svg': Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?>${svg('<text>Café Grün</text>')}`, 'latin1'),
      'big.svg': svg('<image width="30" height="20" href="big.jpg"/>'),
      'odd.svg': svg('<image aria-label="2 > 1" x:href="one.png" width="30" height="20"/>', 'xmlns:x="http://www.w3.org/1999/xlink"'),
      'nested.svg': svg('<image href="odd.svg" width="30" height="20"/>'),
      'loop.svg': svg('<image href="loop.svg" width="30" height="20"/>'),
      'one.png': png,
      'big.jpg': noise,
    };
    const file = await book(files, { spine: ['old.svg', 'big.svg', 'odd.svg', 'nested.svg'] });
    const { text, warnings } = await convert('whole.epub', file, 'html');
    assert.deepEqual(warnings, []);
    const [old, big, odd, nested] = [...text.matchAll(/data:image\/svg\+xml;base64,([^"]+)/g)].map(([, data]) => Buffer.from(data, 'base64').toString());
    assert.match(old, /^<svg[\s\S]*Café Grün/);
    assert.ok(big.length > noise.length);
    assert.match(odd, /x:href="data:image\/png;base64,/);
    assert.match(Buffer.from(nested.match(/svg\+xml;base64,([^"]+)/)[1], 'base64').toString(), /x:href="data:image\/png;base64,/);
    // One that shows itself comes to an end
    assert.equal((await convert('loop.epub', await book(files, { spine: ['loop.svg'] }), 'html')).warnings.length, 1);
  });

  it('is not kept busy by a page made to do that', async () => {
    const pages = {
      'a.svg': `<?xml${' '.repeat(300_000)}?><svg xmlns="http://www.w3.org/2000/svg">${'<image '.repeat(70_000)}</svg>`,
      'b.xhtml': page('<img '.repeat(100_000)),
      'c.xhtml': page('<p>The end</p>').replace('<html', `<!--${' '.repeat(9_000_000)}--><html`),
    };
    const before = process.cpuUsage().user;
    const { text } = await convert('busy.epub', await book(pages, { spine: Object.keys(pages) }), 'html');
    assert.ok(text.includes('The end'));
    assert.ok(process.cpuUsage().user - before < 5_000_000, 'too much work');
  });

  it('does not take a chapter for a drawing because of what it has been told in notes', async () => {
    const note = '<!-- <svg> -->';
    const chapter = page('<p>Here</p>').replace('<html', `${note}<html`);
    const many = `${'<!-- a -->'.repeat(60)}<html xmlns="http://www.w3.org/1999/xhtml"><body><p>There</p></body></html>`;
    const mixed = `<!-- a --><html xmlns="http://www.w3.org/1999/xhtml"><body><p>Everywhere</p><!-- b --><svg width="1" height="1"/></body></html>`;
    const file = await book({ 'a.xhtml': chapter, 'b.xhtml': many, 'c.xhtml': mixed }, { spine: ['a.xhtml', 'b.xhtml', 'c.xhtml'] });
    const { text } = await convert('notes.epub', file, 'html');
    for (const word of ['Here', 'There', 'Everywhere']) assert.ok(text.includes(word), word);
  });

  it('refuses books that are locked, but not those that only lock their fonts', async () => {
    const lock = (algorithm) => `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><enc:EncryptedData xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptionMethod Algorithm="${algorithm}"/></enc:EncryptedData></encryption>`;
    const locked = (algorithm) => book(chapters, { spine: ['z first.xhtml'], extra: { 'META-INF/encryption.xml': lock(algorithm) } });
    await assert.rejects(convert('drm.epub', await locked('http://www.w3.org/2001/04/xmlenc#aes128-cbc'), 'txt'), /版权保护/);
    assert.match((await convert('fonts.epub', await locked('http://www.idpf.org/2008/embedding'), 'txt')).text, /第一章/);
  });
});

/** A disc with one file in its main folder. */
function disc(name, content) {
  const both = (value, bytes) => {
    const big = Buffer.alloc(bytes);
    big.writeUIntBE(value, 0, bytes);
    return Buffer.concat([Buffer.from(big).reverse(), big]);
  };
  const entry = (id, sector, size, flags) => {
    const padding = id.length % 2 ? 0 : 1;
    return Buffer.concat([
      Buffer.from([33 + id.length + padding, 0]), both(sector, 4), both(size, 4), Buffer.from([126, 1, 2, 3, 4, 5, 0, flags, 0, 0]), both(1, 2), Buffer.from([id.length]), id, Buffer.alloc(padding),
    ]);
  };
  const root = entry(Buffer.from([0]), 18, 2048, 2);
  const folder = Buffer.alloc(2048);
  Buffer.concat([root, entry(Buffer.from([1]), 18, 2048, 2), entry(latin(`${name};1`), 19, content.length, 0)]).copy(folder);
  const main = Buffer.alloc(2048);
  Buffer.concat([Buffer.from([1]), latin('CD001'), Buffer.from([1, 0])]).copy(main);
  main.fill(' ', 8, 72);
  both(20, 4).copy(main, 80);
  both(1, 2).copy(main, 120);
  both(1, 2).copy(main, 124);
  both(2048, 2).copy(main, 128);
  root.copy(main, 156);
  main.fill(' ', 190, 813);
  main[881] = 1;
  const end = Buffer.alloc(2048);
  Buffer.concat([Buffer.from([255]), latin('CD001'), Buffer.from([1])]).copy(end);
  const data = Buffer.alloc(Math.ceil(content.length / 2048) * 2048);
  content.copy(data);
  return Buffer.concat([Buffer.alloc(16 * 2048), main, end, folder, data]);
}

/** A cabinet with one file that is not compressed. */
function cabinet(name, content) {
  const le16 = (...values) => Buffer.from(values.flatMap((v) => [v & 255, v >> 8]));
  const le32 = (value) => Buffer.from([value & 255, (value >> 8) & 255, (value >> 16) & 255, value >>> 24]);
  const file = Buffer.concat([le32(content.length), le32(0), le16(0, 0x5a21, 0, 0x20), latin(`${name}\0`)]);
  const filesAt = 36 + 8;
  const dataAt = filesAt + file.length;
  const total = dataAt + 8 + content.length;
  return Buffer.concat([
    latin('MSCF'), le32(0), le32(total), le32(0), le32(filesAt), le32(0), Buffer.from([3, 1]), le16(1, 1, 0, 0, 0),
    le32(dataAt), le16(1, 0), file, le32(0), le16(content.length, content.length), content,
  ]);
}

describe('More archives', () => {
  const HELLO = Buffer.from('你好，Mutabo\n'.repeat(40));
  const namesIn = async (bytes) => Object.keys((await JSZip.loadAsync(bytes)).files).sort();
  let folder;
  before(async () => {
    folder = path.join(converter.work, 'folder');
    await fs.mkdir(path.join(folder, 'inside'), { recursive: true });
    await fs.writeFile(path.join(folder, 'inside', '你好.txt'), HELLO);
    await fs.writeFile(path.join(folder, 'readme.md'), '# hi');
    await tar.create({ file: path.join(folder, 'all.tar'), cwd: folder, portable: true }, ['inside', 'readme.md']);
  });
  const pack = async (kind, from, to) => run(await resolveSevenZipCommand(), ['a', `-t${kind}`, '-bd', '--', to, from]);

  it('unpacks XZ and BZIP2 with the folder inside', async (t) => {
    if (!hasSevenZip) return t.skip('7-Zip is not available');
    for (const [kind, ending, short] of [['xz', 'xz', 'txz'], ['bzip2', 'bz2', 'tbz2']]) {
      const packed = path.join(folder, `all.tar.${ending}`);
      await pack(kind, path.join(folder, 'all.tar'), packed);
      for (const name of [`all.tar.${ending}`, `all.${short}`, `no-name.${ending}`]) {
        const { bytes } = await convert(name, await fs.readFile(packed), 'zip');
        assert.deepEqual(await namesIn(bytes), ['inside/你好.txt', 'readme.md'], name);
      }
      const single = path.join(folder, `readme.md.${ending}`);
      await pack(kind, path.join(folder, 'readme.md'), single);
      assert.deepEqual(await namesIn((await convert(`readme.md.${ending}`, await fs.readFile(single), 'zip')).bytes), ['readme.md']);
      const half = (await fs.readFile(packed)).subarray(0, 120);
      await assert.rejects(convert(`half.tar.${ending}`, half, 'zip'), /已损坏或不完整/, ending);
    }
  });

  it('unpacks Zstandard', async () => {
    const content = await fs.readFile(path.join(folder, 'all.tar'));
    const { bytes } = await convert('all.tar.zst', zlib.zstdCompressSync(content), 'zip');
    assert.deepEqual(await namesIn(bytes), ['inside/你好.txt', 'readme.md']);
    assert.deepEqual(await namesIn((await convert('notes.txt.zst', zlib.zstdCompressSync(HELLO), 'zip')).bytes), ['notes.txt']);
    await assert.rejects(convert('half.tar.zst', zlib.zstdCompressSync(content).subarray(0, 60), 'zip'), /已损坏或不完整/);
    await assert.rejects(convert('bomb.zst', zlib.zstdCompressSync(Buffer.alloc(300 * 1024 * 1024)), 'zip'), /压缩炸弹/);
  });

  it('gets the files out of discs and cabinets', async (t) => {
    if (!hasSevenZip) return t.skip('7-Zip is not available');
    for (const [name, content] of [['disc.iso', disc('HELLO.TXT', HELLO)], ['setup.cab', cabinet('HELLO.TXT', HELLO)]]) {
      const { bytes, result } = await convert(name, content, 'zip');
      const zip = await JSZip.loadAsync(bytes);
      assert.deepEqual(Object.keys(zip.files), ['HELLO.TXT'], name);
      assert.ok(HELLO.equals(await zip.file('HELLO.TXT').async('nodebuffer')), name);
      assert.equal(result.archiveEntries.length, 1);
      const list = await convert(name, content, 'json');
      assert.equal(JSON.parse(list.text).totalEntries, 1);
    }
  });
});
