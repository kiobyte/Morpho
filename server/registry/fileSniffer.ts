import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import type { FormatDetectionInfo } from '../../shared/types.js';
import {
  FORMAT_BY_ID,
  detectFormatFromFilename,
  detectFormatFromTextContent,
} from './formats.js';
import { probeMediaMetadata } from '../engines/mediaEngine.js';
import { decodeText } from '../engines/textDecoding.js';

export interface SniffResult {
  formatId: string;
  detection: FormatDetectionInfo;
}

function getRawExtension(filename: string): string {
  const lower = filename.toLowerCase().trim();
  if (lower.endsWith('.tar.gz')) return 'tar.gz';
  const idx = lower.lastIndexOf('.');
  if (idx <= 0 || idx === lower.length - 1) return '';
  return lower.slice(idx + 1);
}

function extensionMatchesFormat(rawExt: string, formatId: string): boolean {
  if (!rawExt) return true; // No extension is not a mismatch
  const def = FORMAT_BY_ID[formatId];
  if (!def) return true;
  if (rawExt === def.id || rawExt === def.ext) return true;
  if (def.aliases?.includes(rawExt)) return true;
  return false;
}

function finalize(
  formatId: string,
  method: FormatDetectionInfo['method'],
  detailZh: string,
  detailEn: string,
  filename: string
): SniffResult {
  const rawExt = getRawExtension(filename);
  const mismatch = rawExt.length > 0 && !extensionMatchesFormat(rawExt, formatId);
  return {
    formatId,
    detection: {
      method,
      detailZh,
      detailEn,
      extensionMismatch: mismatch || undefined,
      originalExtension: rawExt || undefined,
    },
  };
}

function isLikelyTextBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 4096);
  if (len === 0) return true;
  let suspicious = 0;
  for (let i = 0; i < len; i++) {
    const b = buf[i];
    if (b === 0) return false; // NUL byte -> binary
    if (b < 7 || (b > 14 && b < 32 && b !== 27)) suspicious++;
  }
  return suspicious / len < 0.04;
}

function hasPngActlChunk(buf: Buffer): boolean {
  // Scan PNG chunks before IDAT for animated PNG (acTL)
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    offset += 12 + chunkLen;
  }
  return false;
}

function isTarHeader(buf: Buffer): boolean {
  if (buf.length < 263) return false;
  const magic = buf.subarray(257, 262).toString('ascii');
  return magic === 'ustar';
}

/**
 * Proactive 3-Stage File Format Identifier:
 *   1. Binary Magic Bytes + Container Internal Inspection (ZIP->DOCX/XLSX, ISO BMFF, EBML, OGG, GZIP->TAR.GZ, APNG)
 *   2. UTF-8 Text Structural AST Analysis (JSON/YAML/TOML/XML/CSV/TSV/MD/HTML/SVG/SRT/VTT/ASS/CSS/INI/ENV)
 *   3. FFprobe Media Fallback + Filename Extension Fallback
 */
export async function sniffFileFormat(
  filePath: string,
  originalName: string,
  mimeType?: string
): Promise<SniffResult> {
  let head = Buffer.alloc(0);
  try {
    const fh = await fs.open(filePath, 'r');
    try {
      const sample = Buffer.alloc(16384);
      const { bytesRead } = await fh.read(sample, 0, sample.length, 0);
      head = sample.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    const extFmt = detectFormatFromFilename(originalName, mimeType);
    return finalize(extFmt, 'extension', '按文件名扩展识别', 'Matched by file extension', originalName);
  }

  // ==================== STAGE 1: BINARY MAGIC BYTES ====================

  // PNG / APNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    head.length >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    if (hasPngActlChunk(head)) {
      return finalize('apng', 'signature', 'APNG 动图文件头 (PNG+acTL)', 'APNG signature (acTL chunk)', originalName);
    }
    return finalize('png', 'signature', 'PNG 二进制文件头 (89 50 4E 47)', 'PNG binary magic bytes', originalName);
  }

  // JPEG: FF D8 FF
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return finalize('jpg', 'signature', 'JPEG 二进制文件头 (FF D8 FF)', 'JPEG binary magic bytes', originalName);
  }

  // GIF: GIF87a / GIF89a
  if (head.length >= 6) {
    const sig6 = head.subarray(0, 6).toString('ascii');
    if (sig6 === 'GIF87a' || sig6 === 'GIF89a') {
      return finalize('gif', 'signature', `GIF 文件头 (${sig6})`, `GIF signature (${sig6})`, originalName);
    }
  }

  // PDF: %PDF-
  if (head.length >= 5 && head.subarray(0, 5).toString('ascii') === '%PDF-') {
    return finalize('pdf', 'signature', 'PDF 文档文件头 (%PDF-)', 'PDF binary header (%PDF-)', originalName);
  }

  // RIFF containers: WEBP / WAVE / AVI
  if (head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF') {
    const fourcc = head.subarray(8, 12).toString('ascii');
    if (fourcc === 'WEBP') {
      return finalize('webp', 'signature', 'WebP 容器签名 (RIFF/WEBP)', 'WebP RIFF signature', originalName);
    }
    if (fourcc === 'WAVE') {
      return finalize('wav', 'signature', 'WAV 音频签名 (RIFF/WAVE)', 'WAV RIFF signature', originalName);
    }
    if (fourcc === 'AVI ') {
      return finalize('avi', 'signature', 'AVI 视频签名 (RIFF/AVI)', 'AVI RIFF signature', originalName);
    }
  }

  // AIFF: FORM....AIFF / AIFC
  if (head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'FORM') {
    const formType = head.subarray(8, 12).toString('ascii');
    if (formType === 'AIFF' || formType === 'AIFC') {
      return finalize('aiff', 'signature', `AIFF 音频签名 (FORM/${formType})`, `AIFF signature (${formType})`, originalName);
    }
  }

  // ISO BMFF (ftyp at offset 4): AVIF / HEIF / MOV / M4A / M4V / 3GP / MP4
  if (head.length >= 16 && head.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxLen = Math.min(head.length, Math.max(16, head.readUInt32BE(0)));
    const major = head.subarray(8, 12).toString('ascii');
    const brandBlock = head.subarray(8, boxLen).toString('ascii');

    if (major === 'avif' || major === 'avis' || brandBlock.includes('avif')) {
      return finalize('avif', 'container', `AVIF 图像容器 (ftyp:${major.trim()})`, `ISO BMFF AVIF (${major.trim()})`, originalName);
    }
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(major) || brandBlock.includes('heic')) {
      return finalize('heif', 'container', `HEIF/HEIC 图像容器 (ftyp:${major.trim()})`, `ISO BMFF HEIF (${major.trim()})`, originalName);
    }
    if (major === 'qt  ') {
      return finalize('mov', 'container', 'QuickTime MOV 容器 (ftyp:qt)', 'QuickTime MOV container', originalName);
    }
    if (major === 'M4A ' || major === 'M4B ') {
      return finalize('m4a', 'container', `M4A 音频容器 (ftyp:${major.trim()})`, `M4A audio container`, originalName);
    }
    if (major === 'M4V ') {
      return finalize('m4v', 'container', 'M4V 视频容器 (ftyp:M4V)', 'M4V video container', originalName);
    }
    if (major.startsWith('3gp') || major.startsWith('3g2')) {
      return finalize('3gp', 'container', `3GP 移动视频容器 (ftyp:${major.trim()})`, `3GP container`, originalName);
    }
    return finalize('mp4', 'container', `MP4 视频容器 (ftyp:${major.trim()})`, `MP4 ISO BMFF (${major.trim()})`, originalName);
  }

  // EBML: WebM vs MKV (1A 45 DF A3)
  if (
    head.length >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  ) {
    const asciiScan = head.subarray(0, 128).toString('latin1').toLowerCase();
    if (asciiScan.includes('webm')) {
      return finalize('webm', 'container', 'WebM EBML 视频容器', 'WebM EBML container', originalName);
    }
    return finalize('mkv', 'container', 'Matroska MKV 视频容器', 'Matroska MKV container', originalName);
  }

  // FLV: 46 4C 56 01
  if (head.length >= 4 && head.subarray(0, 3).toString('ascii') === 'FLV') {
    return finalize('flv', 'signature', 'FLV 流媒体文件头', 'FLV binary header', originalName);
  }

  // ASF (WMV vs WMA): 30 26 B2 75 8E 66 CF 11
  if (
    head.length >= 8 &&
    head[0] === 0x30 &&
    head[1] === 0x26 &&
    head[2] === 0xb2 &&
    head[3] === 0x75 &&
    head[4] === 0x8e &&
    head[5] === 0x66 &&
    head[6] === 0xcf &&
    head[7] === 0x11
  ) {
    const meta = await probeMediaMetadata(filePath);
    if (meta?.videoCodec) {
      return finalize('wmv', 'media-probe', 'WMV 视频流 (ASF 容器探测)', 'WMV ASF video stream', originalName);
    }
    return finalize('wma', 'media-probe', 'WMA 音频流 (ASF 容器探测)', 'WMA ASF audio stream', originalName);
  }

  // FLAC: fLaC
  if (head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'fLaC') {
    return finalize('flac', 'signature', 'FLAC 无损音频文件头', 'FLAC binary header', originalName);
  }

  // OGG container: Opus vs Theora (OGV) vs Vorbis (OGG)
  if (head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'OggS') {
    const headerAscii = head.subarray(0, 256).toString('latin1');
    if (headerAscii.includes('OpusHead')) {
      return finalize('opus', 'container', 'Opus 音频封装 (OggS/OpusHead)', 'Ogg Opus container', originalName);
    }
    if (headerAscii.includes('theora')) {
      return finalize('ogv', 'container', 'Ogg Theora 视频封装 (OggS)', 'Ogg Theora video', originalName);
    }
    return finalize('ogg', 'container', 'Ogg Vorbis 音频封装 (OggS)', 'Ogg Vorbis audio', originalName);
  }

  // AMR: #!AMR
  if (head.length >= 5 && head.subarray(0, 5).toString('ascii') === '#!AMR') {
    return finalize('amr', 'signature', 'AMR 语音文件头 (#!AMR)', 'AMR audio header', originalName);
  }

  // AC3: 0B 77
  if (head.length >= 2 && head[0] === 0x0b && head[1] === 0x77) {
    return finalize('ac3', 'signature', 'AC-3 杜比音频同步帧 (0B 77)', 'AC-3 sync frame', originalName);
  }

  // MP3: ID3 tag or MPEG Layer 3 sync word
  if (head.length >= 3 && head.subarray(0, 3).toString('ascii') === 'ID3') {
    return finalize('mp3', 'signature', 'MP3 音频文件头 (ID3)', 'MP3 ID3 header', originalName);
  }
  if (head.length >= 2 && head[0] === 0xff && (head[1] === 0xfb || head[1] === 0xf3 || head[1] === 0xf2 || head[1] === 0xfa)) {
    return finalize('mp3', 'signature', 'MP3 音频帧头 (FF FB)', 'MP3 MPEG frame sync', originalName);
  }

  // AAC ADTS: FF F1 / FF F9
  if (head.length >= 2 && head[0] === 0xff && (head[1] === 0xf1 || head[1] === 0xf9)) {
    return finalize('aac', 'signature', 'AAC ADTS 音频流头', 'AAC ADTS frame sync', originalName);
  }

  // MP2: FF FC / FF FD / FF F4 / FF F5
  if (head.length >= 2 && head[0] === 0xff && (head[1] === 0xfc || head[1] === 0xfd || head[1] === 0xf4 || head[1] === 0xf5)) {
    return finalize('mp2', 'signature', 'MP2 MPEG Audio Layer II 帧头', 'MP2 frame sync', originalName);
  }

  // MPEG-TS: 0x47 sync byte every 188 bytes
  if (head.length >= 377 && head[0] === 0x47 && head[188] === 0x47 && head[376] === 0x47) {
    return finalize('mpegts', 'signature', 'MPEG-TS 传输流同步包 (0x47)', 'MPEG-TS sync packets', originalName);
  }

  // BMP: BM
  if (head.length >= 2 && head[0] === 0x42 && head[1] === 0x4d && !isLikelyTextBuffer(head.subarray(0, 256))) {
    return finalize('bmp', 'signature', 'BMP 位图文件头 (42 4D)', 'BMP binary header', originalName);
  }

  // ICO: 00 00 01 00
  if (head.length >= 4 && head[0] === 0x00 && head[1] === 0x00 && head[2] === 0x01 && head[3] === 0x00) {
    return finalize('ico', 'signature', 'ICO 图标文件头 (00 00 01 00)', 'ICO binary header', originalName);
  }

  // TIFF: II*0 or MM0*
  if (
    head.length >= 4 &&
    ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00) ||
      (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a))
  ) {
    return finalize('tiff', 'signature', 'TIFF 图像文件头', 'TIFF binary header', originalName);
  }

  // QOI: qoif
  if (head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'qoif') {
    return finalize('qoi', 'signature', 'QOI 无损图像文件头 (qoif)', 'QOI magic bytes', originalName);
  }

  // JPEG 2000 (JP2): 00 00 00 0C 6A 50 20 20
  if (
    head.length >= 12 &&
    head[0] === 0x00 &&
    head[1] === 0x00 &&
    head[2] === 0x00 &&
    head[3] === 0x0c &&
    head.subarray(4, 8).toString('ascii') === 'jP  '
  ) {
    return finalize('jp2', 'signature', 'JPEG 2000 图像签名 (jP)', 'JPEG 2000 signature', originalName);
  }

  // Netpbm PPM/PGM/PBM: strictly verify P1..P6 header + optional comments + width/height integers
  // (Prevents plain-text notes like "P1 优先级任务列表" from being misclassified as PPM images!)
  if (
    head.length >= 7 &&
    head[0] === 0x50 &&
    head[1] >= 0x31 &&
    head[1] <= 0x36 &&
    (head[2] === 0x0a || head[2] === 0x0d || head[2] === 0x20 || head[2] === 0x09)
  ) {
    const headerAscii = head.subarray(0, 256).toString('latin1');
    const netpbmMatch = /^P([1-6])[\t\r\n ]+(?:#[^\r\n]*\r?\n[\t\r\n ]*)*(\d+)[\t\r\n ]+(\d+)(?:[\t\r\n ]+(\d+))?[\t\r\n ]/.exec(
      headerAscii
    );
    const rawExtForPpm = getRawExtension(originalName);
    const isAsciiNetpbm = head[1] <= 0x33; // P1, P2, P3 are ASCII-only
    const knownDocExts = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'ini', 'yaml', 'yml', 'toml', 'json']);
    if (netpbmMatch && (!isAsciiNetpbm || !knownDocExts.has(rawExtForPpm))) {
      return finalize('ppm', 'signature', `PPM/Netpbm 位图头 (P${netpbmMatch[1]})`, 'Netpbm PPM header', originalName);
    }
  }

  // 7-Zip (7z): 37 7A BC AF 27 1C
  if (
    head.length >= 6 &&
    head[0] === 0x37 &&
    head[1] === 0x7a &&
    head[2] === 0xbc &&
    head[3] === 0xaf &&
    head[4] === 0x27 &&
    head[5] === 0x1c
  ) {
    return finalize('7z', 'signature', '7-Zip 归档文件头 (37 7A BC AF 27 1C)', '7-Zip binary magic bytes', originalName);
  }

  // RAR4 (52 61 72 21 1A 07 00) & RAR5 (52 61 72 21 1A 07 01 00)
  if (
    head.length >= 7 &&
    head[0] === 0x52 &&
    head[1] === 0x61 &&
    head[2] === 0x72 &&
    head[3] === 0x21 &&
    head[4] === 0x1a &&
    head[5] === 0x07 &&
    (head[6] === 0x00 || (head.length >= 8 && head[6] === 0x01 && head[7] === 0x00))
  ) {
    const ver = head[6] === 0x01 ? 'RAR5' : 'RAR4';
    return finalize('rar', 'signature', `${ver} 归档文件头 (Rar!)`, `${ver} archive signature`, originalName);
  }

  // GZIP: 1F 8B -> Distinguish TAR.GZ vs standalone GZ
  if (head.length >= 3 && head[0] === 0x1f && head[1] === 0x8b) {
    try {
      const fullCompressed = await fs.readFile(filePath);
      const decompressed = zlib.gunzipSync(fullCompressed.subarray(0, Math.min(fullCompressed.length, 256 * 1024)), {
        finishFlush: zlib.constants.Z_SYNC_FLUSH,
      });
      if (isTarHeader(decompressed)) {
        return finalize('targz', 'container', 'TAR.GZ 归档容器 (GZIP + ustar)', 'TAR.GZ container', originalName);
      }
    } catch {
      if (originalName.toLowerCase().endsWith('.tar.gz') || originalName.toLowerCase().endsWith('.tgz')) {
        return finalize('targz', 'signature', 'TAR.GZ 压缩包签名 (1F 8B)', 'TAR.GZ signature', originalName);
      }
    }
    return finalize('gz', 'signature', 'GZIP 压缩流签名 (1F 8B)', 'GZIP binary signature', originalName);
  }

  // TAR: ustar at offset 257
  if (isTarHeader(head)) {
    return finalize('tar', 'signature', 'TAR 归档头 (offset 257 ustar)', 'POSIX TAR header', originalName);
  }

  // Legacy OLE2 Compound Document (.doc): D0 CF 11 E0 A1 B1 1A E1
  if (
    head.length >= 8 &&
    head[0] === 0xd0 &&
    head[1] === 0xcf &&
    head[2] === 0x11 &&
    head[3] === 0xe0 &&
    head[4] === 0xa1 &&
    head[5] === 0xb1 &&
    head[6] === 0x1a &&
    head[7] === 0xe1
  ) {
    const rawExt = getRawExtension(originalName);
    if (rawExt === 'xls') {
      return finalize('xlsx', 'signature', 'Excel 97-2003 表格容器 (OLE2)', 'Legacy Excel OLE2 container', originalName);
    }
    return finalize('doc', 'signature', 'Word 97-2003 文档容器 (OLE2 DOC)', 'Legacy Word OLE2 container', originalName);
  }

  // ZIP / OOXML / ODF Container: PK\x03\x04 -> Inspect inner entries for DOCX / XLSX / PPTX / ODT vs ZIP!
  if (
    head.length >= 4 &&
    head[0] === 0x50 &&
    head[1] === 0x4b &&
    (head[2] === 0x03 || head[2] === 0x05) &&
    (head[3] === 0x04 || head[3] === 0x06)
  ) {
    try {
      const st = await fs.stat(filePath);
      // Only parse central directory in memory for files <= 120MB
      if (st.size <= 120 * 1024 * 1024) {
        const zipBuf = await fs.readFile(filePath);
        const zip = await JSZip.loadAsync(zipBuf);
        const names = Object.keys(zip.files);
        if (names.some((n) => n === 'word/document.xml')) {
          return finalize('docx', 'container', 'Word DOCX 文档容器 (word/document.xml)', 'OOXML Word container', originalName);
        }
        if (names.some((n) => n === 'xl/workbook.xml')) {
          return finalize('xlsx', 'container', 'Excel XLSX 表格容器 (xl/workbook.xml)', 'OOXML Excel container', originalName);
        }
        if (names.some((n) => n === 'ppt/presentation.xml')) {
          return finalize('pptx', 'container', 'PowerPoint PPTX 演示容器 (ppt/presentation.xml)', 'OOXML PowerPoint container', originalName);
        }
        if (names.includes('mimetype') && names.includes('content.xml')) {
          const mimeEntry = await zip.files['mimetype'].async('string').catch(() => '');
          if (mimeEntry.includes('opendocument.text')) {
            return finalize('odt', 'container', 'OpenDocument ODT 文档容器', 'ODF OpenDocument Text container', originalName);
          }
          if (mimeEntry.includes('opendocument.spreadsheet')) {
            return finalize('xlsx', 'container', 'OpenDocument ODS 表格容器', 'ODF OpenDocument Spreadsheet', originalName);
          }
        }
      }
    } catch {
      // Fall through to generic ZIP
    }
    return finalize('zip', 'signature', 'ZIP 压缩包文件头 (PK 03 04)', 'ZIP binary header', originalName);
  }

  // ==================== STAGE 2: UTF-8 TEXT & STRUCTURAL AST ====================
  const hasUtf16Bom = head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff));
  if (hasUtf16Bom ? isLikelyTextBuffer(Buffer.from(decodeText(head), 'utf-8')) : isLikelyTextBuffer(head)) {
    const textSample = decodeText(head);
    if (/^\{\\rtf\d*/i.test(textSample.trimStart())) {
      return finalize('rtf', 'signature', 'RTF 富文本文档头 ({\\rtf)', 'RTF document header', originalName);
    }
    const extGuess = detectFormatFromFilename(originalName, mimeType);
    const contentGuess = detectFormatFromTextContent(textSample);

    // Trust high-confidence structural signatures even if extension is missing or .txt
    const strongContentFormats = new Set([
      'svg',
      'html',
      'xml',
      'json',
      'ndjson',
      'srt',
      'vtt',
      'ass',
      'toml',
    ]);

    if (strongContentFormats.has(contentGuess)) {
      return finalize(
        contentGuess,
        'content',
        `内容语法树自动识别 (${contentGuess.toUpperCase()})`,
        `Detected via ${contentGuess.toUpperCase()} syntax`,
        originalName
      );
    }

    // If filename has a known input-capable text extension (e.g. .yaml, .csv, .md, .css, .ini, .env, .tsv), respect it
    const rawExt = getRawExtension(originalName);
    if (rawExt && FORMAT_BY_ID[extGuess]?.canInput && extGuess !== 'txt') {
      return finalize(
        extGuess,
        'extension',
        `文本结构与扩展名确认 (.${rawExt})`,
        `Verified text format (.${rawExt})`,
        originalName
      );
    }

    // Markdown is a way to read text, not a fact about it: a .txt with "#" or "*" at the start of lines stays as written
    if (contentGuess !== 'txt' && !(contentGuess === 'md' && ['txt', 'text', 'log'].includes(rawExt))) {
      return finalize(
        contentGuess,
        'content',
        `文本内容结构识别 (${contentGuess.toUpperCase()})`,
        `Inferred from text structure (${contentGuess.toUpperCase()})`,
        originalName
      );
    }

    return finalize('txt', 'content', 'UTF-8 纯文本内容识别', 'UTF-8 plain text', originalName);
  }

  // ==================== STAGE 3: EXTENSION / FFPROBE FALLBACK ====================
  const extFmt = detectFormatFromFilename(originalName, mimeType);
  if (extFmt === 'tga') {
    return finalize('tga', 'extension', 'TGA 图像扩展名识别', 'TGA image extension', originalName);
  }
  return finalize(extFmt, 'extension', `按文件扩展名识别 (${extFmt.toUpperCase()})`, `Matched extension (${extFmt.toUpperCase()})`, originalName);
}
