import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';
import { decodeText } from './textDecoding.js';

export interface EncodeConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
}

/**
 * Lexer-aware CSS minifier:
 * - Preserves string literals ("..." / '...') verbatim
 * - Preserves required whitespace around +/- inside calc()/min()/max()/clamp()
 * - Strips comments safely without touching strings
 */
function minifyCss(css: string): string {
  let out = '';
  let i = 0;
  const len = css.length;
  let parenDepth = 0;
  let mathFuncDepth = 0;
  const mathStack: boolean[] = [];

  while (i < len) {
    const ch = css[i];

    // String literals: preserve verbatim
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const c = css[i];
        out += c;
        i++;
        if (c === '\\' && i < len) {
          out += css[i++];
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }

    // Comments: strip
    if (ch === '/' && css[i + 1] === '*') {
      i += 2;
      while (i < len && !(css[i] === '*' && css[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // Track math function contexts (calc, min, max, clamp) where +/- require surrounding spaces
    if (ch === '(') {
      const isMath = /(?:^|[^a-zA-Z0-9_-])(?:calc|min|max|clamp)$/i.test(out);
      mathStack.push(isMath);
      if (isMath) mathFuncDepth++;
      parenDepth++;
      out += '(';
      i++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      const wasMath = mathStack.pop();
      if (wasMath && mathFuncDepth > 0) mathFuncDepth--;
      out = out.replace(/ +$/, '') + ')';
      i++;
      continue;
    }

    // Collapse whitespace
    if (/\s/.test(ch)) {
      while (i < len && /\s/.test(css[i])) i++;
      const prev = out[out.length - 1] || '';
      const next = css[i] || '';
      if (!prev || !next) continue;

      if (mathFuncDepth > 0 && (prev === '+' || prev === '-' || next === '+' || next === '-')) {
        out += ' ';
        continue;
      }

      const noSpaceBefore = '{}:;,>+~)';
      const noSpaceAfter = '{}:;,>+~(';
      if (noSpaceBefore.includes(next) || noSpaceAfter.includes(prev)) {
        // Keep space before '(' after at-rule keywords like `@media (min-width: ...)` or `and (`
        if (next === '(' && /[a-zA-Z0-9)]$/.test(prev)) {
          // Only preserve space for media/supports logical keywords
          if (/(?:^|[\s{;])(?:@media|@supports|@container|and|or|not)$/i.test(out)) {
            out += ' ';
          }
        }
        continue;
      }
      out += ' ';
      continue;
    }

    // Strip redundant semicolon right before '}'
    if (ch === ';') {
      let j = i + 1;
      while (j < len && /\s/.test(css[j])) j++;
      if (css[j] === '}') {
        i++;
        continue;
      }
    }

    // Inside math functions, keep space around '+' and '-' if present in source (handled above),
    // outside math functions trim space before combinators/delimiters
    if (mathFuncDepth === 0 && '{}:;,>+~'.includes(ch)) {
      out = out.replace(/ +$/, '') + ch;
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return out.trim();
}

function beautifyCss(css: string, indentSize = 2): string {
  const unit = ' '.repeat(indentSize);
  const clean = minifyCss(css);
  let out = '';
  let depth = 0;
  let i = 0;
  const len = clean.length;

  while (i < len) {
    const ch = clean[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const c = clean[i];
        out += c;
        i++;
        if (c === '\\' && i < len) out += clean[i++];
        else if (c === quote) break;
      }
      continue;
    }
    if (ch === '{') {
      depth++;
      out += ' {\n' + unit.repeat(depth);
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      out = out.replace(/[ \t]+$/, '');
      if (!out.endsWith('\n')) out += '\n';
      out += unit.repeat(depth) + '}\n';
      if (depth === 0) out += '\n';
      else out += unit.repeat(depth);
    } else if (ch === ';') {
      out += ';\n' + unit.repeat(depth);
    } else if (ch === ':' && depth > 0) {
      // Property separator vs pseudo-class inside nested selector
      const rest = clean.slice(i);
      const nextSemi = rest.indexOf(';');
      const nextBrace = rest.indexOf('{');
      const nextClose = rest.indexOf('}');
      const isDecl = (nextSemi !== -1 && (nextBrace === -1 || nextSemi < nextBrace)) ||
        (nextClose !== -1 && (nextBrace === -1 || nextClose < nextBrace));
      out += isDecl ? ': ' : ':';
    } else {
      out += ch;
    }
    i++;
  }

  return out.replace(/\n{3,}/g, '\n\n').trim() + '\n';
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
      const cleanHex = decodeText(rawBuf).replace(/[^0-9a-fA-F]/g, '');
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
      const cleanB64 = decodeText(rawBuf).replace(/\s+/g, '');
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
    const cleanB64 = decodeText(rawBuf).replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const decoded = decodeText(Buffer.from(cleanB64, 'base64'));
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
    const cleanHex = decodeText(rawBuf).replace(/[^0-9a-fA-F]/g, '');
    const decoded = decodeText(Buffer.from(cleanHex, 'hex'));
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
    const rawCss = decodeText(rawBuf);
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
