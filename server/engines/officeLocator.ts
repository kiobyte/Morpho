import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ChildProcess, spawn } from 'node:child_process';
import { XMLValidator } from 'fast-xml-parser';
import JSZip from 'jszip';
import { nanoid } from 'nanoid';
import { Detection } from './detection.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { withPdfDocument } from './pdfiumEngine.js';
import { assertSoundZip } from './zipCheck.js';

export interface LibreOfficeDetection {
  available: boolean;
  version?: string;
  command?: string;
}

/** Upper bound for a single headless LibreOffice conversion before terminating a stuck worker. */
export const libreOfficeTimeout = { ms: 120_000 };

export class LibreOfficeTimeoutError extends Error {
  public readonly code = 'ETIMEDOUT';
  constructor() {
    super('LibreOffice 转换超时');
    this.name = 'LibreOfficeTimeoutError';
  }
}

// A negative result does not last: the user may install LibreOffice while Mutabo is running
export const libreOfficeDetection = new Detection<LibreOfficeDetection>(findLibreOffice, { available: false }, (found) => found.available);
export const detectLibreOffice = () => libreOfficeDetection.get();

function getOfficeCandidates(): string[] {
  const candidates: string[] = [];
  const override = process.env.MUTABO_SOFFICE_PATH;
  if (override) {
    candidates.push(process.platform === 'win32' ? override.replace(/soffice\.exe$/i, 'soffice.com') : override);
  }
  if (process.platform === 'win32') {
    // soffice.exe is a GUI-subsystem launcher that never reports back to the calling process;
    // soffice.com is its console twin and the one meant for command line use.
    const programDirs = [
      process.env.ProgramW6432,
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      'C:\\Program Files',
      'C:\\Program Files (x86)',
    ];
    for (const dir of programDirs) {
      if (dir) candidates.push(path.join(dir, 'LibreOffice', 'program', 'soffice.com'));
    }
    candidates.push('soffice.com');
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

function probeSoffice(cmd: string): Promise<{ ok: boolean; timedOut?: boolean; version?: string }> {
  return new Promise((resolve) => {
    try {
      const proc = spawn(cmd, ['--version'], { windowsHide: true, detached: process.platform !== 'win32' });
      let out = '';
      let settled = false;
      const done = (result: { ok: boolean; timedOut?: boolean; version?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      proc.stdout.on('data', (d) => {
        if (out.length < 4096) out += d.toString('utf-8');
      });
      proc.stderr.on('data', (d) => {
        if (out.length < 4096) out += d.toString('utf-8');
      });
      const timer = setTimeout(() => {
        killProcessTree(proc);
        done({ ok: false, timedOut: true });
      }, 8000);
      proc.on('error', () => done({ ok: false }));
      proc.on('close', (code) => {
        if (code === 0) {
          done({ ok: true, version: out.trim().split(/\r?\n/)[0]?.slice(0, 80) });
        } else {
          done({ ok: false });
        }
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

async function findLibreOffice(): Promise<LibreOfficeDetection> {
  const tried = new Set<string>();
  for (const cmd of getOfficeCandidates()) {
    if (tried.has(cmd)) continue;
    tried.add(cmd);
    const isExplicitPath = cmd.includes('/') || cmd.includes('\\');
    if (isExplicitPath && !existsSync(cmd)) continue;
    const res = await probeSoffice(cmd);
    // An installed LibreOffice can be slow to answer on its first start; its presence on disk is proof enough
    if (res.ok || (isExplicitPath && res.timedOut)) {
      return { available: true, version: res.version, command: cmd };
    }
  }

  return { available: false };
}

/** soffice only launches the real worker process, so the whole process group/tree has to be terminated. */
function killProcessTree(proc: ChildProcess): void {
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => proc.kill());
    } else {
      const isRealChild = proc instanceof ChildProcess;
      if (isRealChild && proc.pid) {
        const pid = proc.pid;
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {}
        setTimeout(() => {
          if (proc.exitCode != null || proc.signalCode != null) return;
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {}
          try {
            proc.kill('SIGKILL');
          } catch {}
        }, 300).unref();
      }
      if (proc.exitCode == null && proc.signalCode == null) proc.kill();
    }
  } catch {}
}

async function assertLibreOfficeOutput(filePath: string, targetExt: 'pdf' | 'docx' | 'html' | 'txt'): Promise<void> {
  const bytes = await fs.readFile(filePath);
  if (bytes.length === 0) {
    throw new Error('LibreOffice 生成的结果文件为空，转换未完成');
  }
  if (targetExt === 'pdf') {
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-' || !bytes.subarray(-1024).includes('%%EOF')) {
      throw new Error('LibreOffice 生成的结果文件不完整或已损坏');
    }
    try {
      await withPdfDocument(bytes, (doc) => {
        if (doc.pageCount < 1) throw new Error('empty');
        for (let i = 0; i < doc.pageCount; i++) {
          const size = doc.getPageSize(i);
          if (!(size.width > 0 && size.height > 0)) throw new Error('invalid page');
        }
      });
    } catch (cause) {
      throw new Error('LibreOffice 生成的结果文件不完整或已损坏', { cause });
    }
  } else if (targetExt === 'docx') {
    if (bytes.subarray(0, 2).toString('latin1') !== 'PK') {
      throw new Error('LibreOffice 生成的结果文件不完整或已损坏');
    }
    try {
      assertSoundZip(bytes);
      const zip = await JSZip.loadAsync(bytes);
      const docEntry = zip.file('word/document.xml');
      if (!docEntry) throw new Error('missing document.xml');
      const docXml = await docEntry.async('string');
      if (!docXml.trim() || XMLValidator.validate(docXml) !== true) throw new Error('invalid document.xml');
    } catch (cause) {
      throw new Error('LibreOffice 生成的结果文件不完整或已损坏', { cause });
    }
  }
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
  signal?: AbortSignal,
  timeoutMs = libreOfficeTimeout.ms
): Promise<string> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const det = await detectLibreOffice();
  if (!det.available || !det.command) {
    throw new Error(
      '该办公文档格式（PPTX / DOC / ODT）需要本机安装 LibreOffice。装好后重新打开 Mutabo 就能用。'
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
        { windowsHide: true, detached: process.platform !== 'win32' }
      );
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        killProcessTree(proc);
        reject(new LibreOfficeTimeoutError());
      }, timeoutMs);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        killProcessTree(proc);
        reject(new ConversionCancelledError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      proc.stderr.on('data', (d) => (stderr += d.toString('utf-8')));
      proc.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else reject(new Error(`LibreOffice 转换失败 (exit ${code})`, { cause: stderr.trim() }));
      });
    });

    const generated = (await fs.readdir(outDir)).find((f) => f.toLowerCase().endsWith(`.${targetExt}`));
    if (!generated) {
      throw new Error('LibreOffice 打不开这个文件。它可能已经损坏，或者设置了密码');
    }
    const generatedPath = path.join(outDir, generated);
    await assertLibreOfficeOutput(generatedPath, targetExt);
    await fs.copyFile(generatedPath, outputPath);
    return det.version || 'LibreOffice Headless';
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}
