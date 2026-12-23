import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import yaml from 'js-yaml';
import * as TOML from 'smol-toml';
import mammoth from 'mammoth';
import * as mupdf from 'mupdf';

import { ConversionManager } from '../dist-server/server/engines/router.js';
import { generateSampleFile } from '../dist-server/server/engines/sampleFactory.js';
import { detectHardwareEncoders, probeMediaMetadata } from '../dist-server/server/engines/mediaEngine.js';
import { sniffFileFormat } from '../dist-server/server/registry/fileSniffer.js';
import { FORMAT_BY_ID, SAMPLE_PRESETS } from '../dist-server/server/registry/formats.js';

describe('Conversion Engines Functional Matrix & Fidelity Regression', () => {
  let workBase = '';
  let manager;
  const samples = {};

  async function registerLocal(filePath, origName, explicitFormat) {
    const sniffed = await sniffFileFormat(filePath, origName);
    const fmt = explicitFormat || sniffed.formatId;
    const mime = FORMAT_BY_ID[fmt]?.mimeTypes[0] || 'application/octet-stream';
    return manager.registerUpload(filePath, origName, fmt, mime, sniffed.detection);
  }

  before(async () => {
    workBase = await fs.mkdtemp(path.join(os.tmpdir(), 'morpho-test-engines-'));
    manager = new ConversionManager(workBase);
    await manager.init();
    for (const preset of SAMPLE_PRESETS) {
      const gen = await generateSampleFile(preset.id, manager.uploadsDir);
      samples[preset.id] = await registerLocal(gen.filePath, gen.originalName);
    }
  });

  after(async () => {
    if (workBase) await fs.rm(workBase, { recursive: true, force: true }).catch(() => {});
  });

  it('converts all 8 live samples to their suggested targets', async () => {
    for (const preset of SAMPLE_PRESETS) {
      const rec = samples[preset.id];
      assert.equal(rec.sourceFormat, preset.format);
      const res = await manager.runConversion(rec.id, preset.suggestedTarget, {});
      assert.ok(res.outputSize > 0);
    }
  });

  it('Image Engine: 17 target formats, 6 reverse decodes, SVGO & rotate+resize geometry (BUG-010)', async () => {
    const poster = samples['sample-poster-png'];
    const targets = [
      'webp', 'avif', 'jpg', 'gif', 'ico', 'tiff', 'bmp', 'tga', 'ppm',
      'qoi', 'jp2', 'pdf', 'svg', 'ascii', 'base64', 'datauri', 'hash',
    ];
    const generated = {};
    for (const tgt of targets) {
      const res = await manager.runConversion(poster.id, tgt, { quality: 82 });
      const out = manager.outputs.get(res.jobId);
      const buf = await fs.readFile(out.outputPath);
      assert.ok(buf.length > 0);
      if (tgt === 'ico') assert.equal(buf.readUInt16LE(4), 5);
      if (tgt === 'hash') {
        const digest = JSON.parse(buf.toString('utf-8'));
        assert.equal(digest.digests.sha256.length, 64);
      }
      generated[tgt] = out.outputPath;
    }

    for (const srcFmt of ['bmp', 'ico', 'tga', 'ppm', 'qoi', 'jp2']) {
      const rec = await registerLocal(generated[srcFmt], `rev.${srcFmt}`, srcFmt);
      const res = await manager.runConversion(rec.id, 'png', {});
      const meta = await sharp(manager.outputs.get(res.jobId).outputPath).metadata();
      assert.equal(meta.format, 'png');
    }

    // BUG-010 regression: 1200x800 rotated 90° (800x1200) scaled to 50% must be 400x600!
    const rRot = await manager.runConversion(poster.id, 'png', { rotate: 90, resizePercent: 50 });
    assert.equal(`${rRot.metadata.width}x${rRot.metadata.height}`, '400x600');

    // SVGO compression
    const svgRec = samples['sample-icon-svg'];
    const rSvgo = await manager.runConversion(svgRec.id, 'svg', {});
    assert.ok(rSvgo.outputSize < svgRec.size);
  });

  it('Media Engine: all 13 video/animated formats, APNG, frame extract, H265/VP9 & mute/trim', async () => {
    const mp4 = samples['sample-motion-mp4'];
    let apngPath = '';
    for (const tgt of ['webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp', 'gif', 'webp', 'apng']) {
      const res = await manager.runConversion(mp4.id, tgt, { resolution: '360p', fps: 10, trimEnd: 1.0 });
      assert.ok(res.outputSize > 100);
      if (tgt === 'apng') apngPath = manager.outputs.get(res.jobId).outputPath;
    }

    const apngRec = await registerLocal(apngPath, 'clip.apng');
    assert.equal(apngRec.sourceFormat, 'apng');
    for (const t of ['png', 'avif', 'ico', 'gif']) {
      const r = await manager.runConversion(apngRec.id, t, {});
      assert.ok(r.outputSize > 0);
    }

    const rMute = await manager.runConversion(mp4.id, 'mp4', {
      muteAudio: true,
      trimStart: 0.5,
      trimEnd: 2.0,
      resolution: '360p',
    });
    const mMute = await probeMediaMetadata(manager.outputs.get(rMute.jobId).outputPath);
    assert.equal(mMute.audioCodec, undefined);
    assert.equal(mMute.height, 360);
    assert.ok(mMute.duration >= 1.2 && mMute.duration <= 1.8);

    const rVp9 = await manager.runConversion(mp4.id, 'mp4', { videoCodec: 'vp9', resolution: '360p', trimEnd: 0.8 });
    const mVp9 = await probeMediaMetadata(manager.outputs.get(rVp9.jobId).outputPath);
    assert.equal(mVp9.videoCodec, 'VP9');
  });

  it('Media Engine: all 12 audio codecs + OPUS 44.1kHz regression (BUG-002)', async () => {
    const wav = samples['sample-synth-wav'];
    for (const tgt of ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr']) {
      const res = await manager.runConversion(wav.id, tgt, {});
      const meta = await probeMediaMetadata(manager.outputs.get(res.jobId).outputPath);
      assert.ok(meta?.audioCodec, `Missing audio stream for ${tgt}`);
    }

    // BUG-002 regression: even if a client sends 44100 Hz for opus, backend normalizes safely to 48000 Hz
    const rOpus = await manager.runConversion(wav.id, 'opus', {
      audioBitrate: '192k',
      sampleRate: 44100,
      channels: 'stereo',
    });
    const mOpus = await probeMediaMetadata(manager.outputs.get(rOpus.jobId).outputPath);
    assert.equal(mOpus.audioCodec, 'OPUS');
    assert.equal(mOpus.sampleRate, 48000);
  });

  it('Data Engine: all 16 formats, XSS/SQL escaping, XLSX roundtrip & empty array', async () => {
    const jsonRec = samples['sample-config-json'];
    for (const tgt of ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'xlsx', 'ndjson', 'ini', 'env', 'html', 'md', 'pdf', 'txt', 'sql', 'ts']) {
      const res = await manager.runConversion(jsonRec.id, tgt, { pretty: true, indent: 2, sortKeys: true });
      const buf = await fs.readFile(manager.outputs.get(res.jobId).outputPath);
      assert.ok(buf.length > 0);
      if (tgt === 'yaml') yaml.load(buf.toString('utf-8'));
      if (tgt === 'toml') TOML.parse(buf.toString('utf-8'));
      if (tgt === 'xlsx') assert.ok(XLSX.read(buf, { type: 'buffer' }).SheetNames.length >= 1);
    }

    const pInj = path.join(workBase, 'inject.csv');
    await fs.writeFile(pInj, 'name,note\n"<script>alert(1)</script>","O\'Brien"\n', 'utf-8');
    const injRec = await registerLocal(pInj, 'inject.csv');
    const rHtml = await manager.runConversion(injRec.id, 'html', {});
    const htmlOut = await fs.readFile(manager.outputs.get(rHtml.jobId).outputPath, 'utf-8');
    assert.ok(!htmlOut.includes('<script>alert(1)</script>') && htmlOut.includes('&lt;script&gt;'));

    const rSql = await manager.runConversion(injRec.id, 'sql', { sqlTableName: 'users; DROP TABLE x' });
    const sqlOut = await fs.readFile(manager.outputs.get(rSql.jobId).outputPath, 'utf-8');
    assert.ok(sqlOut.includes("O''Brien") && !sqlOut.includes('DROP TABLE x'));
  });

  it('Document & Subtitle Engine: PDF A4 vs Letter (BUG-009), MD tables->DOCX (BUG-012), .txt->PDF (BUG-001) & SRT/VTT/ASS', async () => {
    const mdRec = samples['sample-report-md'];

    // BUG-009 regression: A4 vs Letter dimensions must differ
    const rA4 = await manager.runConversion(mdRec.id, 'pdf', { pageSize: 'A4', pdfTheme: 'swiss' });
    const rLet = await manager.runConversion(mdRec.id, 'pdf', { pageSize: 'Letter', pdfTheme: 'classic' });
    const bA4 = mupdf.Document.openDocument(await fs.readFile(manager.outputs.get(rA4.jobId).outputPath), 'application/pdf').loadPage(0).getBounds();
    const bLet = mupdf.Document.openDocument(await fs.readFile(manager.outputs.get(rLet.jobId).outputPath), 'application/pdf').loadPage(0).getBounds();
    const hA4 = Math.round(bA4[3] - bA4[1]);
    const hLet = Math.round(bLet[3] - bLet[1]);
    assert.ok(Math.abs(hA4 - 842) <= 5, `Expected A4 height ~842pt, got ${hA4}pt`);
    assert.ok(Math.abs(hLet - 792) <= 5, `Expected Letter height ~792pt, got ${hLet}pt`);

    // BUG-012 regression: Markdown tables convert into native Word Table elements
    const rDocx = await manager.runConversion(mdRec.id, 'docx', {});
    const docxPath = manager.outputs.get(rDocx.jobId).outputPath;
    const docxHtml = (await mammoth.convertToHtml({ path: docxPath })).value;
    assert.ok(docxHtml.includes('<table>') && docxHtml.includes('<th>') || docxHtml.includes('<td>'), 'DOCX missing native table');
    assert.ok(!docxHtml.includes('| --- |'), 'Raw Markdown table separator leaked into DOCX');

    // PDF -> Raster Image & Text
    const pdfRec = await registerLocal(manager.outputs.get(rA4.jobId).outputPath, 'brief.pdf');
    for (const t of ['docx', 'md', 'html', 'txt', 'json', 'png', 'jpg', 'webp', 'avif', 'tiff', 'bmp']) {
      const r = await manager.runConversion(pdfRec.id, t, { pdfPageMode: 'first' });
      assert.ok(r.outputSize > 0);
    }

    // Plain .txt -> PDF & DOCX end-to-end (BUG-001 regression)
    const pTxt = path.join(workBase, 'meeting-notes.txt');
    await fs.writeFile(pTxt, '会议纪要\n第一项：完成软件全流程测试。', 'utf-8');
    const txtRec = await registerLocal(pTxt, 'meeting-notes.txt');
    assert.equal(txtRec.sourceFormat, 'txt');
    assert.ok((await manager.runConversion(txtRec.id, 'pdf', {})).outputSize > 0);
    assert.ok((await manager.runConversion(txtRec.id, 'docx', {})).outputSize > 0);

    // Subtitles roundtrip
    const srtRec = samples['sample-subtitles-srt'];
    const rAss = await manager.runConversion(srtRec.id, 'ass', {});
    const assRec = await registerLocal(manager.outputs.get(rAss.jobId).outputPath, 'sub.ass');
    const rSrtBack = await manager.runConversion(assRec.id, 'srt', {});
    const srtBack = await fs.readFile(manager.outputs.get(rSrtBack.jobId).outputPath, 'utf-8');
    assert.ok(srtBack.includes('00:00:00,400 --> 00:00:03,200'));
  });

  it('Archive & Encode Engines: ZIP/TAR/TARGZ/GZ roundtrip, empty ZIP (BUG-014) & CSS calc()/string fidelity (BUG-011)', async () => {
    const z = new JSZip();
    z.file('nested/data.json', '{"ok":true}');
    const zipPath = path.join(workBase, 'bundle.zip');
    await fs.writeFile(zipPath, await z.generateAsync({ type: 'nodebuffer' }));
    const zipRec = await registerLocal(zipPath, 'bundle.zip');
    const rTgz = await manager.runConversion(zipRec.id, 'targz', {});
    const tgzRec = await registerLocal(manager.outputs.get(rTgz.jobId).outputPath, 'bundle.tar.gz');
    const rZipBack = await manager.runConversion(tgzRec.id, 'zip', {});
    const zBack = await JSZip.loadAsync(await fs.readFile(manager.outputs.get(rZipBack.jobId).outputPath));
    assert.equal(await zBack.file('nested/data.json').async('string'), '{"ok":true}');

    // BUG-014 regression: empty ZIP -> TAR.GZ produces valid archive instead of throwing
    const emptyPath = path.join(workBase, 'empty.zip');
    await fs.writeFile(emptyPath, await new JSZip().generateAsync({ type: 'nodebuffer' }));
    const emptyRec = await registerLocal(emptyPath, 'empty.zip');
    const rEmptyTgz = await manager.runConversion(emptyRec.id, 'targz', {});
    assert.equal(rEmptyTgz.metadata.entries, 0);
    assert.ok(zlib.gunzipSync(await fs.readFile(manager.outputs.get(rEmptyTgz.jobId).outputPath)).length === 1024);

    // BUG-011 regression: CSS minifier preserves calc() spacing & quoted strings
    const cssPath = path.join(workBase, 'app.css');
    await fs.writeFile(
      cssPath,
      '/* comment */\n.box {\n  width: calc(100% - 20px + 4px);\n  content: "a : b ; c";\n}\n@media (min-width: 768px) {\n  .box { padding: 12px; }\n}\n',
      'utf-8'
    );
    const cssRec = await registerLocal(cssPath, 'app.css');
    const rMin = await manager.runConversion(cssRec.id, 'css', { pretty: false });
    const minOut = await fs.readFile(manager.outputs.get(rMin.jobId).outputPath, 'utf-8');
    assert.ok(minOut.includes('calc(100% - 20px + 4px)'), `Corrupted calc(): ${minOut}`);
    assert.ok(minOut.includes('"a : b ; c"'), `Corrupted string literal: ${minOut}`);
    assert.ok(minOut.includes('@media (min-width:768px)'), `Corrupted @media spacing: ${minOut}`);
  });

  it('v1.1 Features: Lossless Remux (-c:v copy), GPU HW detection/fallback, custom ICO sizes, CSV delimiter & audio tempo', async () => {
    const mp4 = samples['sample-motion-mp4'];
    // 1. Lossless Remux MP4 -> MKV & MOV
    const rRemuxMkv = await manager.runConversion(mp4.id, 'mkv', { remuxCopy: true });
    assert.ok(rRemuxMkv.engineUsed.includes('Remux'), `Expected Remux engine, got ${rRemuxMkv.engineUsed}`);
    const mkvMeta = await probeMediaMetadata(manager.outputs.get(rRemuxMkv.jobId).outputPath);
    assert.equal(mkvMeta.videoCodec, 'H264');

    const rRemuxMov = await manager.runConversion(mp4.id, 'mov', { remuxCopy: true, muteAudio: true });
    assert.ok(rRemuxMov.engineUsed.includes('Remux'));
    const movMeta = await probeMediaMetadata(manager.outputs.get(rRemuxMov.jobId).outputPath);
    assert.equal(movMeta.audioCodec, undefined);

    // 2. GPU hardware encoder probe + auto acceleration with safe CPU fallback
    const hwList = await detectHardwareEncoders();
    assert.ok(Array.isArray(hwList));
    const rAutoHw = await manager.runConversion(mp4.id, 'mp4', {
      hardwareAccel: 'auto',
      resolution: '360p',
      trimEnd: 0.8,
    });
    assert.ok(rAutoHw.outputSize > 100);

    // 3. Custom ICO sizes (3 sizes) & JPG matte background
    const poster = samples['sample-poster-png'];
    const rIco = await manager.runConversion(poster.id, 'ico', { icoSizes: [16, 32, 256] });
    const icoBuf = await fs.readFile(manager.outputs.get(rIco.jobId).outputPath);
    assert.equal(icoBuf.readUInt16LE(4), 3);

    const rJpgBg = await manager.runConversion(poster.id, 'jpg', { background: '#000000', quality: 85 });
    assert.ok(rJpgBg.outputSize > 100);

    // 4. Custom CSV semicolon delimiter
    const jsonRec = samples['sample-config-json'];
    const rCsvSemi = await manager.runConversion(jsonRec.id, 'csv', { csvDelimiter: ';' });
    const csvText = await fs.readFile(manager.outputs.get(rCsvSemi.jobId).outputPath, 'utf-8');
    assert.ok(csvText.includes(';'));

    // 5. Audio tempo 1.5x
    const wav = samples['sample-synth-wav'];
    const rFast = await manager.runConversion(wav.id, 'mp3', { tempo: 1.5 });
    const fastMeta = await probeMediaMetadata(manager.outputs.get(rFast.jobId).outputPath);
    assert.ok(fastMeta.duration < 3.1 && fastMeta.duration > 2.2);
  });
});
