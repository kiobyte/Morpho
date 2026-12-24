import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { nanoid } from 'nanoid';
import { ConversionCancelledError } from './mediaEngine.js';

export interface LibreOfficeDetection {
  available: boolean;
  version?: string;
  command?: string;
}

let cachedOffice: LibreOfficeDetection | null = null;

function getOfficeCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.MORPHO_SOFFICE_PATH) {
    candidates.push(process.env.MORPHO_SOFFICE_PATH);
  }
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
      'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
      'soffice.exe',
      'soffice'
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/LibreOffice.app/Contents/MacOS/soffice',
      'soffice',
      'libreoffice'
    );
  } else {
    candidates.push('/usr/bin/soffice', '/usr/bin/libreoffice', 'soffice', 'libreoffice');
  }
  return candidates;
}

function probeSoffice(cmd: string): Promise<{ ok: boolean; version?: string }> {
  return new Promise((resolve) => {
    try {
      const proc = spawn(cmd, ['--version'], { windowsHide: true });
      let out = '';
      proc.stdout.on('data', (d) => (out += d.toString('utf-8')));
      proc.stderr.on('data', (d) => (out += d.toString('utf-8')));
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {}
        resolve({ ok: false });
      }, 4000);
      proc.on('error', () => {
        clearTimeout(timer);
        resolve({ ok: false });
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({ ok: true, version: out.trim().split(/\r?\n/)[0]?.slice(0, 80) });
        } else {
          resolve({ ok: false });
        }
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

export function resetLibreOfficeCache(): void {
  cachedOffice = null;
}

export async function detectLibreOffice(forceRefresh = false): Promise<LibreOfficeDetection> {
  if (cachedOffice && !forceRefresh) return cachedOffice;

  const tried = new Set<string>();
  for (const cmd of getOfficeCandidates()) {
    if (tried.has(cmd)) continue;
    tried.add(cmd);
    if ((cmd.includes('/') || cmd.includes('\\')) && !existsSync(cmd)) continue;
    const res = await probeSoffice(cmd);
    if (res.ok) {
      cachedOffice = { available: true, version: res.version, command: cmd };
      return cachedOffice;
    }
  }

  cachedOffice = { available: false };
  return cachedOffice;
}

/**
 * Headless LibreOffice conversion with per-job isolated UserInstallation profile
 * so concurrent conversions never collide on LibreOffice's .lock file.
 */
export async function convertOfficeViaLibreOffice(
  inputPath: string,
  targetExt: 'pdf' | 'docx' | 'html' | 'txt',
  outputPath: string,
  tempDir: string,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const det = await detectLibreOffice();
  if (!det.available || !det.command) {
    throw new Error(
      '该办公文档格式（PPTX / DOC / ODT）需要本机安装 LibreOffice。安装 LibreOffice 后 Morpho 将自动探测解锁无头转换。'
    );
  }

  const jobDir = path.join(tempDir, `lo-${Date.now()}-${nanoid(6)}`);
  const profileDir = path.join(jobDir, 'profile');
  const outDir = path.join(jobDir, 'out');
  await fs.mkdir(profileDir, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });

  try {
    const profileUri = pathToFileURL(profileDir).href;
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new ConversionCancelledError());
        return;
      }
      const proc = spawn(
        det.command!,
        [
          '--headless',
          '--nologo',
          '--nodefault',
          '--nofirststartwizard',
          `-env:UserInstallation=${profileUri}`,
          '--convert-to',
          targetExt,
          '--outdir',
          outDir,
          inputPath,
        ],
        { windowsHide: true }
      );
      let stderr = '';
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        try {
          proc.kill();
        } catch {}
        reject(new ConversionCancelledError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      proc.stderr.on('data', (d) => (stderr += d.toString('utf-8')));
      proc.on('error', (err) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `LibreOffice 转换失败 (exit ${code})`));
      });
    });

    const generated = (await fs.readdir(outDir)).find((f) => f.toLowerCase().endsWith(`.${targetExt}`));
    if (!generated) {
      throw new Error(`LibreOffice 未产出预期的 .${targetExt} 文件`);
    }
    await fs.copyFile(path.join(outDir, generated), outputPath);
    return det.version || 'LibreOffice Headless';
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Pure TypeScript lightweight RTF-to-plain-text extractor so RTF files convert cleanly
 * even on machines without LibreOffice installed.
 */
export function stripRtfToPlainText(rawRtf: string): string {
  // Remove header groups like fonttbl, colortbl, stylesheet, info
  let s = rawRtf.replace(/\{\\\*?[^{}]*(?:fonttbl|colortbl|stylesheet|info|pict)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/gi, '');
  // Convert Unicode escapes \uNNNN?
  s = s.replace(/\\u(-?\d+)\??/g, (_m, codeStr: string) => {
    let code = Number(codeStr);
    if (code < 0) code += 65536;
    return Number.isFinite(code) ? String.fromCharCode(code) : '';
  });
  // Convert hex escapes \'hh
  s = s.replace(/\\'([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  // Line & paragraph breaks
  s = s.replace(/\\(?:par|line)\b\s?/g, '\n');
  s = s.replace(/\\tab\b\s?/g, '\t');
  // Remove remaining control words & braces
  s = s.replace(/\\[a-z]+-?\d*\s?/gi, '');
  s = s.replace(/\\[{}\\]/g, (m) => m[1]);
  s = s.replace(/[{}]/g, '');
  return s
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
