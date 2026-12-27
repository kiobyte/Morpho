import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';
import { formatCss } from './cssText.js';
import { parseJson, toJson } from './exactNumbers.js';
import { countLines, decodeText, startOf } from './textDecoding.js';

export interface EncodeConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
}

const show = (text: string) => (text.length > 12 ? `${text.slice(0, 12)}…` : text);

/** Reads what people paste as hex: 4869, "48 69", 48:69, 0x48,0x69, \x48\x69 or { 0x48, 0x69 }. */
export function decodeHex(text: string): Buffer {
  const prefixed = /0x|\\x/i.test(text);
  let tokens = text.replace(/0x|\\x/gi, ' ').split(/[\s,;:{}[\]"'-]+/).filter(Boolean);
  const wrong = tokens.find((t) => /[^0-9a-f]/i.test(t));
  if (wrong) throw new Error(`内容不是十六进制：无法识别「${show(wrong)}」`);
  if (prefixed) tokens = tokens.map((t) => (t.length === 1 ? `0${t}` : t));
  const hex = tokens.join('');
  // Lines may break in the middle of a byte, but then there is no telling whether a single digit is one byte
  if (hex.length % 2 !== 0) throw new Error('十六进制的位数是奇数，内容可能不完整');
  return Buffer.from(hex, 'hex');
}

/** Accepts line breaks, data URIs, PEM blocks and the URL-safe alphabet. */
export function decodeBase64(text: string): Buffer {
  const compact = text
    .trim()
    .replace(/^data:[^,]*;base64,/i, '')
    .replace(/^-----[^\n]*-----\s*$/gm, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const digits = compact.replace(/=+$/, '');
  const wrong = digits.match(/[^A-Za-z0-9+/]+/)?.[0];
  if (wrong) throw new Error(`内容不是 Base64：无法识别「${show(wrong)}」`);
  if (digits.length % 4 === 1) throw new Error('Base64 内容不完整，末尾缺少字符');
  return Buffer.from(digits, 'base64');
}

function decodedText(bytes: Buffer): string {
  const text = decodeText(bytes);
  if (/[\u0000-\u0008\u000e-\u001a]/.test(text)) {
    throw new Error('解码后是二进制数据（例如图片或压缩包），不是文本');
  }
  return text;
}

export async function convertEncodingOrUtility(
  inputPath: string,
  originalName: string,
  sourceFormat: string,
  sourceMime: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  onProgress?: (pct: number, msg: string) => void
): Promise<EncodeConvertResult> {
  onProgress?.(30, `读取字节流并执行 ${targetFormat.toUpperCase()} 编解码`);
  const rawBuf = await fs.readFile(inputPath);

  if (targetFormat === 'hash') {
    const report = {
      file: originalName,
      sizeBytes: rawBuf.length,
      generatedAt: new Date().toISOString(),
      digests: {
        md5: crypto.createHash('md5').update(rawBuf).digest('hex'),
        sha1: crypto.createHash('sha1').update(rawBuf).digest('hex'),
        sha256: crypto.createHash('sha256').update(rawBuf).digest('hex'),
        sha512: crypto.createHash('sha512').update(rawBuf).digest('hex'),
      },
    };
    const json = JSON.stringify(report, null, 2) + '\n';
    await fs.writeFile(outputPath, json, 'utf-8');
    onProgress?.(100, '密码学校验摘要已生成');
    return {
      outputPath,
      engineUsed: 'Node Crypto (MD5/SHA)',
      metadata: { chars: json.length, format: 'CHECKSUM' },
      textPreview: json,
      commandSummary: 'crypto hash md5+sha1+sha256+sha512',
    };
  }

  if (targetFormat === 'base64') {
    let encoded: string;
    if (sourceFormat === 'hex') {
      encoded = decodeHex(decodeText(rawBuf)).toString('base64');
    } else {
      encoded = rawBuf.toString('base64');
    }
    await fs.writeFile(outputPath, encoded, 'utf-8');
    onProgress?.(100, 'Base64 编码完成');
    return {
      outputPath,
      engineUsed: 'Mutabo RFC4648 Codec',
      metadata: { chars: encoded.length, format: 'BASE64' },
      textPreview: startOf(encoded, 8_000),
      commandSummary: `base64 encode (${rawBuf.length} bytes)`,
    };
  }

  if (targetFormat === 'datauri') {
    const mime = sourceMime || 'application/octet-stream';
    const uri = `data:${mime};base64,${rawBuf.toString('base64')}`;
    await fs.writeFile(outputPath, uri, 'utf-8');
    onProgress?.(100, 'Data URI 生成完成');
    return {
      outputPath,
      engineUsed: 'Mutabo RFC2397 Codec',
      metadata: { chars: uri.length, format: 'DATA URI' },
      textPreview: startOf(uri, 8_000),
      commandSummary: `data-uri mime=${mime}`,
    };
  }

  if (targetFormat === 'hex') {
    let hexStr: string;
    if (sourceFormat === 'base64') {
      hexStr = decodeBase64(decodeText(rawBuf)).toString('hex');
    } else {
      hexStr = rawBuf.toString('hex');
    }
    const formatted = options.pretty === false ? hexStr : hexStr.replace(/(.{2})/g, '$1 ').replace(/(.{48})/g, '$1\n').trim();
    await fs.writeFile(outputPath, formatted, 'utf-8');
    onProgress?.(100, '十六进制导出完成');
    return {
      outputPath,
      engineUsed: 'Mutabo Hex Codec',
      metadata: { chars: formatted.length, format: 'HEX' },
      textPreview: startOf(formatted, 8_000),
      commandSummary: `hex dump (${rawBuf.length} bytes)`,
    };
  }

  if (sourceFormat === 'base64' && (targetFormat === 'txt' || targetFormat === 'json')) {
    const decoded = decodedText(decodeBase64(decodeText(rawBuf)));
    const finalOut = targetFormat === 'json' ? toJson(parseJson(decoded), 2) : decoded;
    await fs.writeFile(outputPath, finalOut, 'utf-8');
    onProgress?.(100, 'Base64 解码完成');
    return {
      outputPath,
      engineUsed: 'Mutabo Base64 Decoder',
      metadata: { chars: finalOut.length, format: targetFormat.toUpperCase() },
      textPreview: startOf(finalOut, 8_000),
      commandSummary: `base64 decode -> ${targetFormat}`,
    };
  }

  if (sourceFormat === 'hex' && targetFormat === 'txt') {
    const decoded = decodedText(decodeHex(decodeText(rawBuf)));
    await fs.writeFile(outputPath, decoded, 'utf-8');
    onProgress?.(100, 'Hex 解码完成');
    return {
      outputPath,
      engineUsed: 'Mutabo Hex Decoder',
      metadata: { chars: decoded.length, format: 'TXT' },
      textPreview: startOf(decoded, 8_000),
      commandSummary: 'hex decode -> txt',
    };
  }

  if (sourceFormat === 'css') {
    const { text: out, balanced } = formatCss(decodeText(rawBuf), options.pretty === false ? null : options.indent ?? 2);
    await fs.writeFile(outputPath, out, 'utf-8');
    onProgress?.(100, options.pretty === false ? 'CSS 压缩完成' : 'CSS 格式化完成');
    return {
      outputPath,
      engineUsed: 'Mutabo CSS Formatter',
      metadata: { lines: countLines(out), chars: out.length, format: 'CSS' },
      textPreview: startOf(out, 8_000),
      warnings: balanced ? undefined : ['CSS 里的大括号不成对，请检查结果'],
      commandSummary: options.pretty === false ? 'css minify' : 'css beautify',
    };
  }

  throw new Error(`Unsupported encoding route: ${sourceFormat} -> ${targetFormat}`);
}
