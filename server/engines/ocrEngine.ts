import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import type { ConversionOptions, FileMetadata, OcrLanguage } from '../../shared/types.js';
import { ConversionCancelledError } from './mediaEngine.js';

export type OcrEngineKind = 'windows-ocr' | 'tesseract' | 'none';

export interface OcrCapabilities {
  available: boolean;
  engine: OcrEngineKind;
  languages: string[];
}

export interface OcrRecognizeResult {
  text: string;
  lines: string[];
  engineUsed: string;
  languageUsed: string;
}

export interface OcrConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let cachedOcrCaps: OcrCapabilities | null = null;

function resolveWinOcrScriptPath(): string {
  const unpackedDir = __dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const candidates = [
    path.join(unpackedDir, 'win-ocr.ps1'),
    path.join(__dirname, 'win-ocr.ps1'),
    path.resolve(process.cwd(), 'server', 'engines', 'win-ocr.ps1'),
    path.resolve(process.cwd(), 'dist-server', 'server', 'engines', 'win-ocr.ps1'),
  ];
  return candidates.find((p) => existsSync(p)) || candidates[0];
}

function runSubprocess(
  command: string,
  args: string[],
  signal?: AbortSignal,
  timeoutMs = 45000
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ConversionCancelledError());
      return;
    }

    const proc = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        proc.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }, 300);
      reject(new ConversionCancelledError());
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        proc.kill();
      } catch {}
      resolve({ code: -1, stdout, stderr: `${stderr}\nOCR timeout (${timeoutMs}ms)` });
    }, timeoutMs);

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (d) => (stdout += d.toString('utf-8')));
    proc.stderr.on('data', (d) => (stderr += d.toString('utf-8')));
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code, stdout, stderr });
    });
  });
}

async function probeWindowsNativeOcr(): Promise<{ available: boolean; languages: string[] }> {
  if (process.platform !== 'win32') return { available: false, languages: [] };
  const scriptPath = resolveWinOcrScriptPath();
  if (!existsSync(scriptPath)) return { available: false, languages: [] };
  try {
    const res = await runSubprocess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Mode', 'probe'],
      undefined,
      12000
    );
    const line = res.stdout
      .trim()
      .split(/\r?\n/)
      .reverse()
      .find((l) => l.trim().startsWith('{'));
    if (!line) return { available: false, languages: [] };
    const parsed = JSON.parse(line) as { ok?: boolean; available?: boolean; languages?: string[] };
    const langs = Array.isArray(parsed.languages) ? parsed.languages.filter((s) => typeof s === 'string') : [];
    return { available: Boolean(parsed.available && langs.length > 0), languages: langs };
  } catch {
    return { available: false, languages: [] };
  }
}

async function probeTesseractOcr(): Promise<{ available: boolean; languages: string[] }> {
  try {
    const res = await runSubprocess('tesseract', ['--list-langs'], undefined, 6000);
    if (res.code !== 0) return { available: false, languages: [] };
    const combined = `${res.stdout}\n${res.stderr}`;
    const langs = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.toLowerCase().startsWith('list of available') && /^[a-zA-Z0-9_-]{2,20}$/.test(l))
      .filter((l) => l !== 'osd');
    return { available: langs.length > 0, languages: langs };
  } catch {
    return { available: false, languages: [] };
  }
}

export function resetOcrCapabilitiesCache(): void {
  cachedOcrCaps = null;
}

export async function detectOcrCapabilities(forceRefresh = false): Promise<OcrCapabilities> {
  if (cachedOcrCaps && !forceRefresh) return cachedOcrCaps;

  // Prefer zero-footprint native Windows 10/11 WinRT OCR on Windows
  if (process.platform === 'win32') {
    const win = await probeWindowsNativeOcr();
    if (win.available) {
      cachedOcrCaps = {
        available: true,
        engine: 'windows-ocr',
        languages: win.languages,
      };
      return cachedOcrCaps;
    }
  }

  // Fallback to locally installed Tesseract CLI (Linux/macOS/Windows Server)
  const tess = await probeTesseractOcr();
  if (tess.available) {
    cachedOcrCaps = {
      available: true,
      engine: 'tesseract',
      languages: tess.languages,
    };
    return cachedOcrCaps;
  }

  cachedOcrCaps = {
    available: false,
    engine: 'none',
    languages: [],
  };
  return cachedOcrCaps;
}

function mapLanguageForTesseract(requested: OcrLanguage | undefined, availableLangs: string[]): string {
  const has = (code: string) => availableLangs.includes(code);
  const pick = (preferred: string[]): string => {
    for (const p of preferred) {
      const parts = p.split('+');
      if (parts.every((part) => has(part))) return p;
    }
    return availableLangs[0] || 'eng';
  };

  switch (requested) {
    case 'zh-Hans':
      return pick(['chi_sim+eng', 'chi_sim', 'eng']);
    case 'zh-Hant':
      return pick(['chi_tra+eng', 'chi_tra', 'chi_sim', 'eng']);
    case 'en':
      return pick(['eng']);
    case 'ja':
      return pick(['jpn+eng', 'jpn', 'eng']);
    case 'zh+en':
    case 'auto':
    default:
      return pick(['chi_sim+eng', 'eng', 'chi_sim']);
  }
}

/**
 * Prepare any image for optimal OCR accuracy:
 * - Auto-orient EXIF
 * - Flatten alpha onto pure white so dark text on transparent PNG is legible
 * - Upscale small images (< 700px wide) to improve small-font glyph recognition
 */
async function prepareOcrBitmap(inputPath: string, tempDir: string): Promise<string> {
  const outPath = path.join(tempDir, `ocr-prep-${Date.now()}-${nanoid(6)}.png`);
  let pipe = sharp(inputPath).rotate().flatten({ background: '#ffffff' });
  const meta = await sharp(inputPath).metadata();
  if (meta.width && meta.width < 700) {
    pipe = pipe.resize({ width: Math.min(1800, meta.width * 2), kernel: 'lanczos3' });
  }
  await pipe.png({ compressionLevel: 2 }).toFile(outPath);
  return outPath;
}

export async function recognizeImageFile(
  imagePath: string,
  tempDir: string,
  language: OcrLanguage = 'auto',
  signal?: AbortSignal
): Promise<OcrRecognizeResult> {
  const caps = await detectOcrCapabilities();
  if (!caps.available) {
    throw new Error(
      process.platform === 'win32'
        ? '当前 Windows 系统未安装离线 OCR 语言包（可在 Windows 设置 → 时间和语言 → 语言 中添加中文/英文语言包），也未检测到 Tesseract'
        : '当前系统未检测到离线 OCR 引擎（Linux/macOS 请安装 tesseract-ocr；Windows 10/11 可直接使用原生 Windows.Media.Ocr）'
    );
  }

  const preparedPath = await prepareOcrBitmap(imagePath, tempDir);
  try {
    if (caps.engine === 'windows-ocr') {
      const scriptPath = resolveWinOcrScriptPath();
      const res = await runSubprocess(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          '-Mode',
          'recognize',
          '-ImagePath',
          preparedPath,
          '-Language',
          language || 'auto',
        ],
        signal,
        60000
      );
      const line = res.stdout
        .trim()
        .split(/\r?\n/)
        .reverse()
        .find((l) => l.trim().startsWith('{'));
      if (!line) {
        throw new Error(res.stderr.trim() || 'Windows 原生 OCR 未返回有效结果');
      }
      const parsed = JSON.parse(line) as {
        ok?: boolean;
        text?: string;
        lines?: string[];
        language?: string;
        error?: string;
      };
      if (!parsed.ok) {
        throw new Error(parsed.error || 'Windows 原生 OCR 识别失败');
      }
      const lines = Array.isArray(parsed.lines) ? parsed.lines : [];
      const text = (parsed.text ?? lines.join('\n')).trim();
      return {
        text,
        lines,
        engineUsed: 'Windows.Media.Ocr (Native Offline)',
        languageUsed: parsed.language || language,
      };
    }

    // Tesseract offline engine
    const tessLang = mapLanguageForTesseract(language, caps.languages);
    const res = await runSubprocess(
      'tesseract',
      [preparedPath, 'stdout', '-l', tessLang, '--psm', '3'],
      signal,
      60000
    );
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `Tesseract OCR 执行失败 (exit ${res.code})`);
    }
    const text = res.stdout.replace(/\r\n/g, '\n').replace(/\f/g, '\n').trim();
    const lines = text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return {
      text,
      lines,
      engineUsed: `Tesseract OCR (${tessLang})`,
      languageUsed: tessLang,
    };
  } finally {
    await fs.unlink(preparedPath).catch(() => {});
  }
}

export async function writeOcrOutputDocument(
  pages: Array<{ pageNumber: number; text: string }>,
  targetFormat: string,
  outputPath: string,
  engineUsed: string,
  languageUsed: string
): Promise<OcrConvertResult> {
  const isMultiPage = pages.length > 1;
  const plainJoined = isMultiPage
    ? pages.map((p) => `--- Page ${p.pageNumber} ---\n${p.text}`).join('\n\n').trim()
    : (pages[0]?.text || '').trim();

  if (targetFormat === 'txt') {
    await fs.writeFile(outputPath, plainJoined, 'utf-8');
    return {
      outputPath,
      engineUsed,
      metadata: {
        chars: plainJoined.length,
        lines: plainJoined ? plainJoined.split(/\r?\n/).length : 0,
        pages: pages.length,
        format: 'TXT',
      },
      textPreview: plainJoined.slice(0, 12000),
      commandSummary: `ocr (${languageUsed}) -> txt (${plainJoined.length} chars)`,
    };
  }

  if (targetFormat === 'md') {
    const mdBlocks = [
      `# OCR 文字识别结果`,
      '',
      `> 识别引擎：${engineUsed} · 语言：${languageUsed}${isMultiPage ? ` · 共 ${pages.length} 页` : ''}`,
      '',
      ...(isMultiPage
        ? pages.flatMap((p) => [`## 第 ${p.pageNumber} 页`, '', p.text || '*(本页未识别到文字)*', ''])
        : [pages[0]?.text || '*(未识别到文字)*']),
    ];
    const mdText = mdBlocks.join('\n').trim() + '\n';
    await fs.writeFile(outputPath, mdText, 'utf-8');
    return {
      outputPath,
      engineUsed,
      metadata: {
        chars: mdText.length,
        lines: mdText.split(/\r?\n/).length,
        pages: pages.length,
        format: 'MD',
      },
      textPreview: mdText.slice(0, 12000),
      commandSummary: `ocr (${languageUsed}) -> md (${plainJoined.length} chars)`,
    };
  }

  // DOCX output
  const children: Paragraph[] = [
    new Paragraph({
      text: 'OCR 文字识别结果',
      heading: HeadingLevel.HEADING_1,
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `识别引擎：${engineUsed} · 语言：${languageUsed}${isMultiPage ? ` · 共 ${pages.length} 页` : ''}`,
          italics: true,
          size: 20,
          color: '666666',
        }),
      ],
    }),
  ];

  for (const p of pages) {
    if (isMultiPage) {
      children.push(
        new Paragraph({
          text: `第 ${p.pageNumber} 页`,
          heading: HeadingLevel.HEADING_2,
        })
      );
    }
    const paraLines = (p.text || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (paraLines.length === 0) {
      children.push(new Paragraph({ text: '(未识别到文字)' }));
    } else {
      for (const line of paraLines) {
        children.push(new Paragraph({ text: line }));
      }
    }
  }

  const doc = new Document({ sections: [{ children }] });
  const buf = await Packer.toBuffer(doc);
  await fs.writeFile(outputPath, buf);

  return {
    outputPath,
    engineUsed,
    metadata: {
      chars: plainJoined.length,
      pages: pages.length,
      format: 'DOCX',
    },
    textPreview: plainJoined.slice(0, 12000),
    commandSummary: `ocr (${languageUsed}) -> docx (${plainJoined.length} chars)`,
  };
}

export async function ocrImageToDocument(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<OcrConvertResult> {
  onProgress?.(20, `正在预处理 ${sourceFormat.toUpperCase()} 图像以提升离线 OCR 精度`);
  const lang: OcrLanguage = options.ocrLanguage || 'auto';
  onProgress?.(45, '正在调用本地离线 OCR 识别引擎...');
  const rec = await recognizeImageFile(inputPath, tempDir, lang, signal);
  onProgress?.(85, `已识别 ${rec.text.length} 个字符，正在生成 ${targetFormat.toUpperCase()} 文档`);
  const result = await writeOcrOutputDocument(
    [{ pageNumber: 1, text: rec.text }],
    targetFormat,
    outputPath,
    rec.engineUsed,
    rec.languageUsed
  );
  onProgress?.(100, `离线 OCR 完成 (${rec.text.length} 字符)`);
  return result;
}
