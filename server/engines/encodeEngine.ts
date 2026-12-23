import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';

export interface EncodeConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  commandSummary?: string;
}

function minifyCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>+~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

function beautifyCss(css: string, indentSize = 2): string {
  const pad = ' '.repeat(indentSize);
  const clean = minifyCss(css);
  return clean
    .replace(/\{/g, ' {\n' + pad)
    .replace(/;/g, ';\n' + pad)
    .replace(new RegExp(pad + '\\}', 'g'), '}\n\n')
    .replace(/\n\s*\n\s*\n/g, '\n\n')
    .trim() + '\n';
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
      const cleanHex = rawBuf.toString('utf-8').replace(/[^0-9a-fA-F]/g, '');
      encoded = Buffer.from(cleanHex, 'hex').toString('base64');
    } else {
      encoded = rawBuf.toString('base64');
    }
    await fs.writeFile(outputPath, encoded, 'utf-8');
    onProgress?.(100, 'Base64 编码完成');
    return {
      outputPath,
      engineUsed: 'Morpho RFC4648 Codec',
      metadata: { chars: encoded.length, format: 'BASE64' },
      textPreview: encoded.slice(0, 8000),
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
      engineUsed: 'Morpho RFC2397 Codec',
      metadata: { chars: uri.length, format: 'DATA URI' },
      textPreview: uri.slice(0, 8000),
      commandSummary: `data-uri mime=${mime}`,
    };
  }

  if (targetFormat === 'hex') {
    let hexStr: string;
    if (sourceFormat === 'base64') {
      const cleanB64 = rawBuf.toString('utf-8').replace(/\s+/g, '');
      hexStr = Buffer.from(cleanB64, 'base64').toString('hex');
    } else {
      hexStr = rawBuf.toString('hex');
    }
    const formatted = options.pretty === false ? hexStr : hexStr.replace(/(.{2})/g, '$1 ').replace(/(.{48})/g, '$1\n').trim();
    await fs.writeFile(outputPath, formatted, 'utf-8');
    onProgress?.(100, '十六进制导出完成');
    return {
      outputPath,
      engineUsed: 'Morpho Hex Codec',
      metadata: { chars: formatted.length, format: 'HEX' },
      textPreview: formatted.slice(0, 8000),
      commandSummary: `hex dump (${rawBuf.length} bytes)`,
    };
  }

  if (sourceFormat === 'base64' && (targetFormat === 'txt' || targetFormat === 'json')) {
    const cleanB64 = rawBuf.toString('utf-8').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const decoded = Buffer.from(cleanB64, 'base64').toString('utf-8');
    const finalOut = targetFormat === 'json' ? JSON.stringify(JSON.parse(decoded), null, 2) : decoded;
    await fs.writeFile(outputPath, finalOut, 'utf-8');
    onProgress?.(100, 'Base64 解码完成');
    return {
      outputPath,
      engineUsed: 'Morpho Base64 Decoder',
      metadata: { chars: finalOut.length, format: targetFormat.toUpperCase() },
      textPreview: finalOut.slice(0, 8000),
      commandSummary: `base64 decode -> ${targetFormat}`,
    };
  }

  if (sourceFormat === 'hex' && targetFormat === 'txt') {
    const cleanHex = rawBuf.toString('utf-8').replace(/[^0-9a-fA-F]/g, '');
    const decoded = Buffer.from(cleanHex, 'hex').toString('utf-8');
    await fs.writeFile(outputPath, decoded, 'utf-8');
    onProgress?.(100, 'Hex 解码完成');
    return {
      outputPath,
      engineUsed: 'Morpho Hex Decoder',
      metadata: { chars: decoded.length, format: 'TXT' },
      textPreview: decoded.slice(0, 8000),
      commandSummary: 'hex decode -> txt',
    };
  }

  if (sourceFormat === 'css') {
    const rawCss = rawBuf.toString('utf-8');
    const out = options.pretty === false ? minifyCss(rawCss) : beautifyCss(rawCss, options.indent ?? 2);
    await fs.writeFile(outputPath, out, 'utf-8');
    onProgress?.(100, options.pretty === false ? 'CSS 压缩完成' : 'CSS 格式化完成');
    return {
      outputPath,
      engineUsed: 'Morpho CSS Formatter',
      metadata: { lines: out.split(/\r?\n/).length, chars: out.length, format: 'CSS' },
      textPreview: out.slice(0, 8000),
      commandSummary: options.pretty === false ? 'css minify' : 'css beautify',
    };
  }

  throw new Error(`Unsupported encoding route: ${sourceFormat} -> ${targetFormat}`);
}
