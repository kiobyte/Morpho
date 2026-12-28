import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import {
  formatOutputFilename,
  partsOfTemplate,
  stripOriginalExtension,
  templateFromWords,
  templateInWords,
} from '../dist-server/shared/namingTemplate.js';

/**
 * Deterministic high-entropy colorful noise PNG (~1.8 MB uncompressed / heavy JPEG)
 * suitable for testing binary-search target file size compression reliably.
 */
async function createHighEntropyPng(width = 1400, height = 1000) {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 0x12345678;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Fast deterministic xorshift32 + smooth gradient so JPEG/WebP codecs have realistic detail + noise
      seed ^= (seed << 13) >>> 0;
      seed ^= seed >>> 17;
      seed ^= (seed << 5) >>> 0;
      const idx = (y * width + x) * 3;
      const gradR = Math.floor((x / width) * 140);
      const gradG = Math.floor((y / height) * 140);
      const gradB = Math.floor((((x + y) / (width + height)) * 120));
      raw[idx] = (gradR + (seed & 0x7f)) & 255;
      raw[idx + 1] = (gradG + ((seed >>> 8) & 0x7f)) & 255;
      raw[idx + 2] = (gradB + ((seed >>> 16) & 0x7f)) & 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

/**
 * Two-tone split image: top half bright red, bottom half bright blue.
 * Used to verify top vs bottom crop anchor gravity unambiguously.
 */
async function createSplitRedBluePng(width = 600, height = 600) {
  const raw = Buffer.alloc(width * height * 3);
  const midY = Math.floor(height / 2);
  for (let y = 0; y < height; y++) {
    const isTop = y < midY;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      raw[idx] = isTop ? 235 : 28;
      raw[idx + 1] = isTop ? 32 : 76;
      raw[idx + 2] = isTop ? 32 : 235;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

async function createSimplePdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('Mutabo Naming Test PDF', {
    x: 48,
    y: 760,
    size: 16,
    font,
    color: rgb(0.1, 0.1, 0.15),
  });
  return Buffer.from(await doc.save());
}

describe('Image Pro (Target Size, Crop, Watermark) & Batch Naming Templates', () => {
  let workBase = '';
  let customOut = '';
  let fixtures = '';
  let handle;
  let baseUrl = '';
  const AUTH_TOKEN = 'image-pro-naming-test-token-44556677';

  const authHeaders = (extra = {}) => ({
    'X-Mutabo-Token': AUTH_TOKEN,
    ...extra,
  });

  async function registerFixture(filename, content) {
    const p = path.join(fixtures, filename);
    await fs.writeFile(p, content);
    const resp = await fetch(`${baseUrl}/api/register-paths`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths: [p] }),
    });
    assert.equal(resp.status, 200, `Failed to register fixture ${filename}`);
    const data = await resp.json();
    return data.files[0];
  }

  async function convertViaApi(uploadId, targetFormat, options = {}, extraBody = {}) {
    const resp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId,
        targetFormat,
        options,
        outputMode: 'custom',
        customOutputDir: customOut,
        ...extraBody,
      }),
    });
    const payload = await resp.json();
    return { status: resp.status, body: payload.result ?? payload };
  }

  before(async () => {
    workBase = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-imgpro-'));
    customOut = path.join(workBase, 'custom-out');
    fixtures = path.join(workBase, 'fixtures');
    await fs.mkdir(customOut, { recursive: true });
    await fs.mkdir(fixtures, { recursive: true });

    handle = await startMutaboServer({
      projectRoot: workBase,
      port: 0,
      serveDist: false,
      authToken: AUTH_TOKEN,
    });
    baseUrl = handle.url;
  });

  after(async () => {
    if (handle) await handle.close();
    if (workBase) await fs.rm(workBase, { recursive: true, force: true }).catch(() => {});
  });

  it('shows naming rules in the language of the interface and stores them as they were', () => {
    const rule = '{name}_{width}x{height}_{seq:03}_{other}';
    assert.equal(templateInWords(rule, 'zh'), '{原名}_{宽}x{高}_{序号:03}_{other}');
    assert.equal(templateInWords(rule, 'en'), rule);
    assert.equal(templateFromWords(templateInWords(rule, 'zh')), rule);
    assert.equal(templateInWords('{constructor}_{name}', 'zh'), '{constructor}_{原名}');
    assert.equal(templateFromWords('{原名'), '{原名'); // still being typed
    const parts = partsOfTemplate('{name}_{width}x{height}-{seq:03}{other}', 'zh');
    assert.equal(parts.map((p) => (p.filled ? `[${p.text}]` : p.text)).join(''), '[原名]_[宽x高]-[序号]{other}');
  });

  it('formats output filenames with tokens, collapses missing dimensions, and blocks traversal chars', () => {
    const fixedDate = new Date(2026, 4, 9, 14, 5, 7); // 2026-05-09 14:05:07 local

    assert.equal(stripOriginalExtension('archive.tar.gz'), 'archive');
    assert.equal(stripOriginalExtension('海报设计 2026.png'), '海报设计 2026');

    assert.equal(
      formatOutputFilename('{name}', {
        originalName: 'hero.png',
        targetExt: 'webp',
        now: fixedDate,
      }),
      'hero.webp'
    );

    assert.equal(
      formatOutputFilename('{name}_{width}x{height}', {
        originalName: '海报设计 2026.png',
        targetExt: 'webp',
        width: 1920,
        height: 1080,
        now: fixedDate,
      }),
      '海报设计 2026_1920x1080.webp'
    );

    assert.equal(
      formatOutputFilename('{date}_{time}_{seq:03}_{name}_{source}_{format}', {
        originalName: 'photo.jpg',
        targetExt: 'avif',
        targetFormat: 'avif',
        sourceFormat: 'jpg',
        seq: 7,
        now: fixedDate,
      }),
      '20260509_140507_007_photo_jpg_AVIF.avif'
    );

    // Dimensions omitted on non-visual files -> cleanly collapse "{width}x{height}"
    assert.equal(
      formatOutputFilename('{name}_{width}x{height}_{date}', {
        originalName: 'config.json',
        targetExt: 'yaml',
        now: fixedDate,
      }),
      'config_20260509.yaml'
    );

    // Strip duplicate extension if user writes "{name}.{ext}"
    assert.equal(
      formatOutputFilename('{name}.{ext}', {
        originalName: 'banner.png',
        targetExt: 'jpg',
        now: fixedDate,
      }),
      'banner.jpg'
    );

    // Traversal & illegal characters sanitized safely
    const safeName = formatOutputFilename('../../evil/<{name}>:*?"|', {
      originalName: 'report.pdf',
      targetExt: 'pdf',
      now: fixedDate,
    });
    assert.ok(!safeName.includes('/'), 'must strip forward slashes');
    assert.ok(!safeName.includes('\\'), 'must strip backslashes');
    assert.ok(!safeName.includes('..'), 'must strip parent directory traversal');
    assert.ok(safeName.endsWith('.pdf'));
  });

  it('compresses large images to target KB via binary search (JPG, WebP, PNG) and adaptive downscale fallback', async () => {
    const noisyBuf = await createHighEntropyPng(1400, 1000);
    assert.ok(noisyBuf.length > 800 * 1024, `Fixture should be heavy, got ${noisyBuf.length} bytes`);
    const heavyFile = await registerFixture('heavy-noisy.png', noisyBuf);

    // 1) JPG target <= 120 KB. Noise at full size would need a quality at which nothing is left of it, so it gets smaller
    const jpgRes = await convertViaApi(heavyFile.id, 'jpg', {
      quality: 92,
      targetSizeKB: 120,
    });
    assert.equal(jpgRes.status, 200, JSON.stringify(jpgRes.body));
    assert.ok(
      jpgRes.body.outputSize <= 120 * 1024,
      `Expected JPG <= 120 KB, got ${(jpgRes.body.outputSize / 1024).toFixed(1)} KB`
    );
    assert.ok(
      jpgRes.body.outputSize >= 20 * 1024,
      `Expected JPG not over-crushed (<20 KB), got ${(jpgRes.body.outputSize / 1024).toFixed(1)} KB`
    );
    assert.ok(jpgRes.body.engineUsed.includes('Target-Size'));
    const jpgMeta = await sharp(jpgRes.body.savedPath).metadata();
    assert.equal(jpgMeta.format, 'jpeg');
    assert.ok(jpgMeta.width >= 700, `Expected a usable size, got ${jpgMeta.width}`);
    assert.ok(Math.abs(jpgMeta.width / jpgMeta.height - 1.4) < 0.01, `${jpgMeta.width}x${jpgMeta.height}`);

    // 2) WebP target <= 80 KB
    const webpRes = await convertViaApi(heavyFile.id, 'webp', {
      quality: 90,
      targetSizeKB: 80,
    });
    assert.equal(webpRes.status, 200, JSON.stringify(webpRes.body));
    assert.ok(
      webpRes.body.outputSize <= 80 * 1024,
      `Expected WebP <= 80 KB, got ${(webpRes.body.outputSize / 1024).toFixed(1)} KB`
    );
    const webpMeta = await sharp(webpRes.body.savedPath).metadata();
    assert.equal(webpMeta.format, 'webp');

    // 3) Extreme budget on noisy PNG (<= 60 KB) deterministically triggers adaptive downscale fallback
    const extremeRes = await convertViaApi(heavyFile.id, 'png', {
      quality: 85,
      targetSizeKB: 60,
    });
    assert.equal(extremeRes.status, 200, JSON.stringify(extremeRes.body));
    assert.ok(
      extremeRes.body.outputSize <= 60 * 1024,
      `Expected extreme PNG <= 60 KB after downscale fallback, got ${(extremeRes.body.outputSize / 1024).toFixed(1)} KB`
    );
    const extremeMeta = await sharp(extremeRes.body.savedPath).metadata();
    assert.equal(extremeMeta.format, 'png');
    assert.ok(extremeMeta.width < 1400, `Expected downscaled width < 1400, got ${extremeMeta.width}`);
    assert.match(extremeRes.body.warnings.join(), /缩小/);

    // 4) Already-under-budget fast path keeps full dimensions
    const tinyBuf = await sharp({
      create: { width: 320, height: 240, channels: 3, background: { r: 40, g: 80, b: 140 } },
    })
      .png()
      .toBuffer();
    const tinyFile = await registerFixture('tiny-solid.png', tinyBuf);
    const fastRes = await convertViaApi(tinyFile.id, 'png', {
      quality: 92,
      targetSizeKB: 500,
    });
    assert.equal(fastRes.status, 200, JSON.stringify(fastRes.body));
    assert.ok(fastRes.body.outputSize <= 500 * 1024);
    const fastMeta = await sharp(fastRes.body.savedPath).metadata();
    assert.equal(fastMeta.width, 320);
    assert.equal(fastMeta.height, 240);

    // 5) A form that asks for so many pixels and at most so many KB gets both
    const photoRes = await convertViaApi(heavyFile.id, 'jpg', { width: 295, height: 413, fit: 'cover', quality: 90, targetSizeKB: 3 });
    assert.equal(photoRes.status, 200, JSON.stringify(photoRes.body));
    assert.ok(photoRes.body.outputSize <= 3 * 1024, `${photoRes.body.outputSize} bytes`);
    const photoMeta = await sharp(photoRes.body.savedPath).metadata();
    assert.deepEqual([photoMeta.width, photoMeta.height], [295, 413]);
  });

  it('crops images by preset and custom aspect ratios, honors anchor gravity, and composes cleanly with rotate + resize', async () => {
    const rectBuf = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: { r: 60, g: 120, b: 180 } },
    })
      .png()
      .toBuffer();
    const rectFile = await registerFixture('landscape-1200x800.png', rectBuf);

    // 1:1 square crop -> 800x800
    const sqRes = await convertViaApi(rectFile.id, 'png', { cropAspect: '1:1' });
    assert.equal(sqRes.status, 200);
    const sqMeta = await sharp(sqRes.body.savedPath).metadata();
    assert.equal(sqMeta.width, 800);
    assert.equal(sqMeta.height, 800);

    // 16:9 crop -> 1200x675
    const wideRes = await convertViaApi(rectFile.id, 'png', { cropAspect: '16:9' });
    assert.equal(wideRes.status, 200);
    const wideMeta = await sharp(wideRes.body.savedPath).metadata();
    assert.equal(wideMeta.width, 1200);
    assert.equal(wideMeta.height, 675);

    // Custom ratio 2:1 -> 1200x600
    const customRes = await convertViaApi(rectFile.id, 'png', {
      cropAspect: 'custom',
      cropCustomRatio: '2:1',
    });
    assert.equal(customRes.status, 200);
    const customMeta = await sharp(customRes.body.savedPath).metadata();
    assert.equal(customMeta.width, 1200);
    assert.equal(customMeta.height, 600);

    // Composition: rotate 90° (800x1200) -> crop 1:1 (800x800) -> resizePercent 50% (400x400)
    const composedRes = await convertViaApi(rectFile.id, 'webp', {
      rotate: 90,
      cropAspect: '1:1',
      resizePercent: 50,
    });
    assert.equal(composedRes.status, 200);
    const composedMeta = await sharp(composedRes.body.savedPath).metadata();
    assert.equal(composedMeta.width, 400);
    assert.equal(composedMeta.height, 400);

    // Anchor gravity verification on top-red / bottom-blue split image cropped to 2:1 (600x300)
    const splitFile = await registerFixture('split-rb.png', await createSplitRedBluePng(600, 600));

    const topRes = await convertViaApi(splitFile.id, 'png', {
      cropAspect: 'custom',
      cropCustomRatio: '2:1',
      cropGravity: 'top',
    });
    assert.equal(topRes.status, 200);
    const topRaw = await sharp(topRes.body.savedPath).raw().toBuffer({ resolveWithObject: true });
    assert.equal(topRaw.info.width, 600);
    assert.equal(topRaw.info.height, 300);
    const topCenterOff = (150 * 600 + 300) * topRaw.info.channels;
    assert.ok(
      topRaw.data[topCenterOff] > 180 && topRaw.data[topCenterOff + 2] < 80,
      `Expected top crop to be reddish, got RGB(${topRaw.data[topCenterOff]}, ${topRaw.data[topCenterOff + 1]}, ${topRaw.data[topCenterOff + 2]})`
    );

    const botRes = await convertViaApi(splitFile.id, 'png', {
      cropAspect: 'custom',
      cropCustomRatio: '2:1',
      cropGravity: 'bottom',
    });
    assert.equal(botRes.status, 200);
    const botRaw = await sharp(botRes.body.savedPath).raw().toBuffer({ resolveWithObject: true });
    const botCenterOff = (150 * 600 + 300) * botRaw.info.channels;
    assert.ok(
      botRaw.data[botCenterOff + 2] > 180 && botRaw.data[botCenterOff] < 80,
      `Expected bottom crop to be blueish, got RGB(${botRaw.data[botCenterOff]}, ${botRaw.data[botCenterOff + 1]}, ${botRaw.data[botCenterOff + 2]})`
    );
  });

  it('composites localized and tiled SVG text watermarks safely including XML special characters', async () => {
    const canvasBuf = await sharp({
      create: { width: 640, height: 400, channels: 3, background: { r: 16, g: 24, b: 40 } },
    })
      .png()
      .toBuffer();
    const canvasFile = await registerFixture('dark-canvas.png', canvasBuf);

    const countBrightPixels = (rawBuf, width, channels, x0, y0, x1, y1) => {
      let bright = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * width + x) * channels;
          if (rawBuf[off] > 80 || rawBuf[off + 1] > 80 || rawBuf[off + 2] > 80) {
            bright++;
          }
        }
      }
      return bright;
    };

    // 1) Bottom-right watermark: bright pixels appear in bottom-right, zero in top-left
    const brRes = await convertViaApi(canvasFile.id, 'png', {
      watermarkText: 'MUTABO STUDIO 2026',
      watermarkPosition: 'bottom-right',
      watermarkOpacity: 0.9,
      watermarkSize: 6,
      watermarkColor: '#ffffff',
    });
    assert.equal(brRes.status, 200, JSON.stringify(brRes.body));
    const brRaw = await sharp(brRes.body.savedPath).raw().toBuffer({ resolveWithObject: true });
    assert.equal(brRaw.info.width, 640);
    assert.equal(brRaw.info.height, 400);

    const tlBright = countBrightPixels(brRaw.data, 640, brRaw.info.channels, 0, 0, 320, 200);
    const brBright = countBrightPixels(brRaw.data, 640, brRaw.info.channels, 320, 200, 640, 400);
    assert.equal(tlBright, 0, `Top-left should remain untouched, found ${tlBright} bright pixels`);
    assert.ok(brBright > 120, `Bottom-right should contain rendered text watermark, found ${brBright} bright pixels`);

    // 2) Tiled watermark with XML special characters (&, <, >, ") -> must escape safely & cover multiple quadrants
    const tileRes = await convertViaApi(canvasFile.id, 'png', {
      watermarkText: '<Mutabo & "Draft">',
      watermarkPosition: 'tile',
      watermarkOpacity: 0.85,
      watermarkSize: 5,
      watermarkColor: '#f59e0b',
    });
    assert.equal(tileRes.status, 200, JSON.stringify(tileRes.body));
    const tileRaw = await sharp(tileRes.body.savedPath).raw().toBuffer({ resolveWithObject: true });
    const qCounts = [
      countBrightPixels(tileRaw.data, 640, tileRaw.info.channels, 0, 0, 320, 200),
      countBrightPixels(tileRaw.data, 640, tileRaw.info.channels, 320, 0, 640, 200),
      countBrightPixels(tileRaw.data, 640, tileRaw.info.channels, 0, 200, 320, 400),
      countBrightPixels(tileRaw.data, 640, tileRaw.info.channels, 320, 200, 640, 400),
    ];
    const coveredQuadrants = qCounts.filter((c) => c > 40).length;
    assert.ok(
      coveredQuadrants >= 3,
      `Expected tiled watermark across >= 3 quadrants, got counts [${qCounts.join(', ')}]`
    );
  });

  it('applies batch naming templates post-conversion with real output dimensions, cleans non-image tokens, and enforces disk boundaries', async () => {
    // 1) Image with crop + resize -> naming template uses actual FINAL 400x400 dimensions
    const imgBuf = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: { r: 90, g: 140, b: 200 } },
    })
      .png()
      .toBuffer();
    const imgFile = await registerFixture('sample-photo.png', imgBuf);

    const namedImg = await convertViaApi(
      imgFile.id,
      'webp',
      {
        cropAspect: '1:1',
        resizePercent: 50,
      },
      {
        namingTemplate: '{name}_{width}x{height}_{seq:03}',
        batchSeq: 7,
      }
    );
    assert.equal(namedImg.status, 200, JSON.stringify(namedImg.body));
    assert.equal(namedImg.body.outputName, 'sample-photo_400x400_007.webp');
    assert.equal(path.basename(namedImg.body.savedPath), 'sample-photo_400x400_007.webp');
    assert.ok(existsSync(namedImg.body.savedPath));

    // 2) Non-visual data conversion collapses {width}x{height} cleanly
    const jsonFile = await registerFixture('metrics.json', Buffer.from(JSON.stringify({ ok: true, count: 42 })));
    const namedData = await convertViaApi(
      jsonFile.id,
      'yaml',
      {},
      {
        namingTemplate: '{name}_{width}x{height}_{date}_{seq:02}',
        batchSeq: 3,
      }
    );
    assert.equal(namedData.status, 200, JSON.stringify(namedData.body));
    assert.match(namedData.body.outputName, /^metrics_\d{8}_03\.yaml$/);
    assert.ok(!namedData.body.outputName.includes('x'), 'missing dimensions must not leave stray "x"');
    assert.ok(existsSync(namedData.body.savedPath));

    // 3) Malicious path-traversal naming template stays strictly within customOut
    const evilNamed = await convertViaApi(
      jsonFile.id,
      'yaml',
      {},
      {
        namingTemplate: '../../outside_escape/{name}',
        batchSeq: 1,
      }
    );
    assert.equal(evilNamed.status, 200, JSON.stringify(evilNamed.body));
    const resolvedOut = path.resolve(evilNamed.body.savedPath);
    const resolvedRoot = path.resolve(customOut) + path.sep;
    assert.ok(
      resolvedOut.startsWith(resolvedRoot),
      `Output path escaped customOut: ${resolvedOut} not inside ${resolvedRoot}`
    );

    // 4) PDF Compress endpoint also honors custom namingTemplate + batchSeq
    const pdfFile = await registerFixture('quarterly-report.pdf', await createSimplePdf());
    const pdfCompResp = await fetch(`${baseUrl}/api/pdf/compress`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: pdfFile.id,
        preset: 'balanced',
        outputMode: 'custom',
        customOutputDir: customOut,
        namingTemplate: '{name}_opt_{seq:03}',
        batchSeq: 12,
      }),
    });
    assert.equal(pdfCompResp.status, 200);
    const pdfCompPayload = await pdfCompResp.json();
    const pdfCompBody = pdfCompPayload.result;
    assert.equal(pdfCompBody.outputName, 'quarterly-report_opt_012.pdf');
    assert.equal(path.basename(pdfCompBody.savedPath), 'quarterly-report_opt_012.pdf');
    assert.ok(existsSync(pdfCompBody.savedPath));
  });
});
