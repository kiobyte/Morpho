import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import http from 'node:http';
import { nanoid } from 'nanoid';
import type {
  ConversionOptions,
  ConversionResult,
  EngineCapabilities,
  PdfCompressPreset,
  PdfImageEncoding,
  PdfImagePageSize,
  PdfSplitMode,
  SoughtTool,
} from '../shared/types.js';
import {
  CONVERSION_MAP,
  FORMAT_BY_ID,
  FORMAT_REGISTRY,
  SAMPLE_PRESETS,
  detectFormatFromFilename,
  detectFormatFromTextContent,
  getCategoryForFormat,
  groupSources,
  type SourceGroup,
  getDefaultTargetForSource,
} from './registry/formats.js';
import { sniffFileFormat, UnsupportedFileError } from './registry/fileSniffer.js';
import { ConversionManager, ConversionValidationError, type ProgressEvent, type StoredUpload } from './engines/router.js';
import { LockedFileError } from './engines/lockedFile.js';
import { estimateImageSizes } from './engines/estimate.js';
import { drawPdfPage, hasPicture, PictureStore, pdfPageSizes } from './engines/pictures.js';
import {
  ConversionCancelledError,
  detectFfmpeg,
  detectHardwareEncoders,
  ffmpegDetection,
  hwEncoderDetection,
  resetFfmpegCache,
} from './engines/mediaEngine.js';
import { MissingToolError } from './engines/missingTool.js';
import {
  configureFfmpegDirectories,
  ffmpegInstaller,
  ffmpegUpdate,
} from './engines/ffmpegLocator.js';
import {
  configureSevenZipDirectories,
  detectSevenZip,
  resetSevenZipCache,
  sevenZipDetection,
  sevenZipInstaller,
  sevenZipUpdate,
} from './engines/sevenZipLocator.js';
import { clearOldDownloads, InstallCancelledError } from './engines/toolInstaller.js';
import { configureDownloads } from './engines/pinnedDownload.js';
import type { Detection } from './engines/detection.js';
import { ocrDetection } from './engines/ocrEngine.js';
import { libreOfficeDetection } from './engines/officeLocator.js';
import { configureDocumentPrinter, findHeadlessBrowser, type DocumentPrinter } from './engines/docEngine.js';
import { generateSampleFile } from './engines/sampleFactory.js';
import { batchZip } from './engines/batchZip.js';
import { reasonOf, systemReason } from './engines/plainFailure.js';
import { PresetStore, PresetValidationError, type CreatePresetInput } from './engines/presetStore.js';
import {
  WatchFolderManager,
  WatchRuleValidationError,
  type CreateWatchRuleInput,
} from './engines/watchFolderEngine.js';
import { PipelineEngine, PipelineValidationError } from './engines/pipelineEngine.js';
import { copyWithoutOverwrite, replaceWithCopy } from './engines/safeFiles.js';
import { openFolders } from './engines/openFolders.js';
import { mapAtOnce } from './engines/mapAtOnce.js';
import { describeSkipped, type SkippedFile } from '../shared/skippedFiles.js';
import { LiveEvents, openEventStream } from './liveEvents.js';
import type { PipelineStep, PipelineStepEvent, WatchActivityEvent } from '../shared/types.js';

export interface MutaboServerHandle {
  app: express.Express;
  server: http.Server;
  port: number;
  url: string;
  authToken?: string;
  manager: ConversionManager;
  presetStore: PresetStore;
  watchManager: WatchFolderManager;
  pipelineEngine: PipelineEngine;
  defaultOutputDir: string;
  close: () => Promise<void>;
}

function decodeUploadedFilename(raw: string): string {
  try {
    const buf = Buffer.from(raw, 'latin1');
    const utf8 = buf.toString('utf8');
    if (utf8 && !utf8.includes('\uFFFD')) return utf8;
    return raw;
  } catch {
    return raw;
  }
}

async function sniffOrSkip(filePath: string, name: string, skipped: SkippedFile[], mimeType?: string) {
  try {
    return await sniffFileFormat(filePath, name, mimeType);
  } catch (err) {
    if (err instanceof UnsupportedFileError) skipped.push({ name, reason: err.message });
    else skipped.push(unreadable(name, err));
    return null;
  }
}

const unreadable = (name: string, err: unknown): SkippedFile => ({ name, reason: `无法读取（${describeWriteError(err)}）` });

/** Why a folder could not be written to, in the user's words. */
function describeWriteError(err: unknown): string {
  switch ((err as NodeJS.ErrnoException | undefined)?.code) {
    case 'EACCES':
    case 'EPERM':
      return '没有写入权限';
    case 'EROFS':
      return '该位置是只读的';
    case 'ENOSPC':
      return '磁盘空间不足';
    case 'EDQUOT':
      return '磁盘配额已用完';
    case 'ENOENT':
    case 'ENOTDIR':
    case 'EEXIST':
      return '文件夹不存在或无法创建';
    case 'ENAMETOOLONG':
      return '文件名或路径过长';
    default:
      return err instanceof Error ? err.message : String(err);
  }
}

function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(hostHeader.trim());
}

function isAllowedLocalOrigin(origin: string, boundPort: number): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:') return false;
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) return false;
    const p = Number(parsed.port || '80');
    return p === boundPort || p === 5173;
  } catch {
    return false;
  }
}

/** A browser cache would keep pictures of the user's files after the app has ended. */
const PRIVATE_CONTENT = 'private, no-store';

function applyPreviewSecurityHeaders(res: express.Response, mimeType: string): void {
  const lower = mimeType.toLowerCase();
  if (lower.includes('html') || lower.includes('svg') || lower.includes('xml')) {
    res.setHeader(
      'Content-Security-Policy',
      "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;"
    );
  }
}

/** The app loads everything from its own server, so nothing a document brings along can run or call out. */
const APP_CONTENT_POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Looking into a video or a sound takes a process of its own. More of them at once are hardly faster and hold up everything else. */
const FILES_READ_AT_ONCE = 8;

const TEMP_FILE_LIFETIME_MS = 24 * 60 * 60 * 1000;

interface RequestError extends Error {
  status?: number;
  type?: string;
  code?: string;
}

/** Errors raised outside the route handlers: unreadable request bodies, oversized uploads, broken URLs. */
function describeRequestError(err: RequestError): { status: number; error: string } {
  if (err.code === 'LIMIT_FILE_SIZE') return { status: 413, error: '文件超过 1 GB，请直接选择本地文件，不要用上传' };
  if (err.code?.startsWith('LIMIT_')) return { status: 400, error: '一次上传的文件过多，请分批添加' };
  if (err.type === 'entity.too.large') return { status: 413, error: '提交的内容过大' };
  if (err.type === 'entity.parse.failed') return { status: 400, error: '请求内容不是有效的 JSON' };
  const status = err.status !== undefined && err.status >= 400 && err.status < 500 ? err.status : 500;
  return { status, error: status === 404 ? '内容不存在' : status < 500 ? '请求无效' : (systemReason(err) ?? '本地引擎内部错误') };
}

/** What Mutabo uses if this computer has it. */
const SOUGHT: Record<SoughtTool, Pick<Detection<unknown>, 'known' | 'open' | 'get'>> = {
  ffmpeg: ffmpegDetection,
  gpu: hwEncoderDetection,
  '7zip': sevenZipDetection,
  ocr: ocrDetection,
  libreoffice: libreOfficeDetection,
};

export async function startMutaboServer(options: {
  projectRoot: string;
  port?: number;
  /** Take whatever port is free when another program has this one. */
  anyPortIfTaken?: boolean;
  serveDist?: boolean;
  authToken?: string;
  managedBinDir?: string;
  userDataDir?: string;
  /** Where results go that have no place of their own. */
  defaultOutputDir?: string;
  /** Prints pages with the browser that the app itself runs in. */
  printDocument?: DocumentPrinter;
  /** Goes online the way the app's browser does, with the proxy that is set in Windows. */
  fetchOnline?: typeof fetch;
}): Promise<MutaboServerHandle> {
  const { projectRoot, port = 3847, anyPortIfTaken = false, serveDist = true, authToken, managedBinDir, userDataDir, printDocument } = options;
  const defaultOutputDir = options.defaultOutputDir ?? path.join(os.homedir(), 'Documents', 'Mutabo Output');
  configureDocumentPrinter(printDocument);
  configureDownloads(options.fetchOnline);
  if (managedBinDir) {
    configureFfmpegDirectories({ managedDir: managedBinDir });
    configureSevenZipDirectories({ managedDir: managedBinDir });
    resetFfmpegCache();
    resetSevenZipCache();
    void clearOldDownloads(managedBinDir);
  }
  // Now, while there is no window yet: starting programs would hold up its first picture
  for (const tool of Object.values(SOUGHT)) void tool.get();
  const app = express();
  let activePort = port;

  // Hardened Local-Only Security Boundary:
  // 1) Block DNS Rebinding via strict Host check
  // 2) Block cross-site browser requests & reject untrusted Origins (no wildcard CORS!)
  // 3) Enforce per-session X-Mutabo-Token when configured (Electron desktop mode)
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (!isAllowedLocalHost(req.headers.host)) {
      res.status(403).json({ error: 'Forbidden host' });
      return;
    }

    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowedLocalOrigin(origin, activePort)) {
        res.status(403).json({ error: 'Cross-origin access denied' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Mutabo-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    }

    next();
  });
  // Hung on the path as the routes below are, so that whatever reaches one of them, "/API/…" included, has been checked
  app.use('/api', (req, res, next) => {
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      res.status(403).json({ error: 'Cross-site API request denied' });
      return;
    }
    if (authToken && req.method !== 'OPTIONS' && req.headers['x-mutabo-token'] !== authToken) {
      res.status(401).json({ error: 'Unauthorized local engine request' });
      return;
    }
    res.setHeader('Cache-Control', PRIVATE_CONTENT);
    next();
  });
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS') res.status(204).end();
    else next();
  });

  app.use(express.json({ limit: '50mb' }));
  app.use((req, _res, next) => {
    req.body ??= {}; // requests without a JSON body
    next();
  });

  const resolvedUserDataDir = userDataDir || path.join(projectRoot, '.mutabo-data');
  const presetStore = new PresetStore(resolvedUserDataDir);
  const manager = new ConversionManager(userDataDir || projectRoot);
  await manager.init();
  const watchManager = new WatchFolderManager(resolvedUserDataDir, manager, presetStore);
  await watchManager.init();
  const pipelineEngine = new PipelineEngine(resolvedUserDataDir, manager);
  await Promise.all([presetStore.list(), pipelineEngine.list()]); // finds out about damaged files right away
  // The app can stay in the tray for weeks, so waiting for the next start is not enough
  const housekeeping = setInterval(() => void manager.releaseOldFiles(TEMP_FILE_LIFETIME_MS), 60 * 60 * 1000);
  housekeeping.unref();

  // Track original native source paths for desktop files so we can save right next to them!
  const nativeSourcePaths = new Map<string, string>();
  const savedDiskPaths = new Map<string, string>();
  /** The same files as they were written, to tell whether somebody has changed them since. */
  const savedFiles = new Map<string, { path: string; name: string; size: number; mtimeMs: number }>();

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, manager.uploadsDir),
    filename: (_req, file, cb) => {
      const safeExt = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
      cb(null, `up-${Date.now()}-${nanoid(8)}${safeExt}`);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: 1024 * 1024 * 1024 }, // 1GB local desktop limit
  });

  function serializeUpload(u: StoredUpload, nativePath?: string) {
    const defaultTarget = getDefaultTargetForSource(u.sourceFormat);
    return {
      id: u.id,
      originalName: u.originalName,
      sourceFormat: u.sourceFormat,
      category: getCategoryForFormat(u.sourceFormat),
      size: u.size,
      mimeType: u.mimeType,
      detection: u.detection,
      metadata: u.metadata,
      previewUrl: u.locked ? undefined : `/api/preview/upload/${u.id}`,
      textSnippet: u.textSnippet,
      locked: u.locked,
      targetFormat: defaultTarget,
      nativePath,
      createdAt: u.createdAt,
    };
  }

  /** Takes in files where they are. What can be used and what cannot are both in the order of `paths`. */
  async function registerPaths(paths: string[]) {
    const read = await mapAtOnce(paths, FILES_READ_AT_ONCE, async (filePath) => {
      const skipped: SkippedFile[] = [];
      const st = filePath ? await fs.stat(filePath).catch(() => null) : null;
      if (!st?.isFile()) return { skipped };
      const name = path.basename(filePath);
      const sniffed = await sniffOrSkip(filePath, name, skipped);
      if (!sniffed) return { skipped };
      const mime = FORMAT_BY_ID[sniffed.formatId]?.mimeTypes[0] || 'application/octet-stream';
      try {
        const record = await manager.registerUpload(filePath, name, sniffed.formatId, mime, sniffed.detection);
        nativeSourcePaths.set(record.id, filePath);
        return { record, skipped };
      } catch (err) {
        // Gone since it was looked at: the other files are still there
        return { skipped: [unreadable(name, err)] };
      }
    });
    return { records: read.flatMap((r) => r.record ?? []), skipped: read.flatMap((r) => r.skipped) };
  }

  // 1. Capabilities (FFmpeg + GPU, 7-Zip, Native/Offline OCR, LibreOffice Bridge, Headless PDF)
  /** What is known by now about the programs on this computer. */
  function foundSoFar() {
    const ff = ffmpegDetection.known;
    const sz = sevenZipDetection.known;
    const ocr = ocrDetection.known;
    const lo = libreOfficeDetection.known;
    return {
      ffmpegAvailable: ff?.available ?? false,
      ffmpegVersion: ff?.version,
      ffmpegSource: ff?.source,
      ffmpegPath: ff?.ffmpegPath,
      sevenZipAvailable: sz?.available ?? false,
      sevenZipVersion: sz?.version,
      sevenZipSource: sz?.source,
      updates: { ffmpeg: ffmpegUpdate(ff?.source, ff?.version), '7zip': sz && sevenZipUpdate(sz) },
      sevenZipPath: sz?.available ? sz.command : undefined,
      ocrAvailable: ocr?.available ?? false,
      ocrEngine: ocr?.engine,
      ocrLanguages: ocr?.languages,
      libreOfficeAvailable: lo?.available ?? false,
      libreOfficeVersion: lo?.version,
      libreOfficePath: lo?.command,
      hwEncoders: hwEncoderDetection.known ?? [],
      chromePdfAvailable: Boolean(printDocument ?? findHeadlessBrowser()),
      notices: [presetStore.notice, pipelineEngine.notice, watchManager.notice].filter((n) => n !== undefined),
    };
  }

  let windows = 0;
  /**
   * Waits until every program has been looked for. The window does not want to: with an empty `waiting` it gets at once
   * what is known, and with the names of programs in it, what changed as soon as one of them is known.
   */
  app.get('/api/capabilities', async (req, res) => {
    const { waiting } = req.query;
    const all = Object.values(SOUGHT);
    if (waiting === undefined) {
      do {
        await Promise.all(all.map((tool) => tool.get()));
      } while (all.some((tool) => tool.known === undefined)); // one was installed meanwhile
    } else if (waiting === '') {
      // Later windows look again for what was missing
      if (windows++ > 0) for (const tool of all) void tool.get();
    } else {
      const names = String(waiting).split(',');
      const named = Object.entries(SOUGHT).flatMap(([name, tool]) => (names.includes(name) ? [tool] : []));
      if (named.length > 0 && named.every((tool) => tool.open)) await Promise.race(named.map((tool) => tool.get()));
    }

    const looking = (Object.keys(SOUGHT) as SoughtTool[]).filter((name) => SOUGHT[name].open);
    const found = { ...foundSoFar(), looking: waiting === undefined ? undefined : looking };
    if (waiting) {
      res.json(found);
      return;
    }
    const payload: EngineCapabilities = {
      ...found,
      totalFormats: FORMAT_REGISTRY.length,
      totalPaths: Object.values(CONVERSION_MAP).reduce((acc, list) => acc + list.length, 0),
      formats: FORMAT_REGISTRY,
      conversionMap: CONVERSION_MAP,
      samples: SAMPLE_PRESETS,
    };
    res.json(payload);
  });

  // 1b. Fetching FFmpeg and 7-Zip on demand
  const INSTALLABLE = {
    ffmpeg: {
      installer: ffmpegInstaller,
      async lookAgain() {
        resetFfmpegCache();
        if ((await detectFfmpeg()).available) await detectHardwareEncoders();
      },
    },
    '7zip': { installer: sevenZipInstaller, lookAgain: () => detectSevenZip(true) },
  };
  for (const [tool, { installer, lookAgain }] of Object.entries(INSTALLABLE)) {
    app.get(`/api/engines/install-${tool}/status`, (_req, res) => {
      res.json(installer.state);
    });
    app.delete(`/api/engines/install-${tool}`, (_req, res) => {
      installer.cancel();
      res.json({ ok: true });
    });
    app.post(`/api/engines/install-${tool}`, async (_req, res) => {
      try {
        await installer.start();
        await lookAgain();
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof InstallCancelledError) res.json({ ok: false, cancelled: true });
        else res.status(500).json({ error: reasonOf(err, tool === 'ffmpeg' ? 'FFmpeg 自动安装失败' : '7-Zip 自动安装失败') });
      }
    });
  }

  // 2. Register Native Desktop File Paths directly (Zero HTTP copy overhead!)
  app.post('/api/register-paths', async (req, res) => {
    try {
      const { paths } = req.body as { paths?: string[] };
      if (!Array.isArray(paths) || paths.length === 0) {
        res.status(400).json({ error: '未选择任何本地文件路径' });
        return;
      }
      const { records, skipped } = await registerPaths(paths);
      if (records.length === 0) {
        res.status(400).json({ error: describeSkipped(skipped) ?? '所选路径中不包含可读取的文件', skipped });
        return;
      }
      res.json({ files: records.map((record) => serializeUpload(record, record.filePath)), skipped });
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '本地路径装载失败') });
    }
  });

  /** Dropped folders become the files in them. */
  app.post('/api/open-folders', async (req, res) => {
    const { paths } = req.body as { paths?: unknown };
    if (!Array.isArray(paths) || !paths.every((p): p is string => typeof p === 'string' && path.isAbsolute(p))) {
      res.status(400).json({ error: '未选择任何本地文件路径' });
      return;
    }
    const opened = await openFolders(paths);
    if (opened.paths.length === 0) res.status(400).json({ error: describeSkipped(opened.skipped) ?? '文件夹里没有文件' });
    else res.json(opened);
  });

  // 2a. The password of a file. Those that come together often share one, so it is tried on the `others` as well
  app.post('/api/unlock', async (req, res) => {
    const { uploadId, others = [], password } = (req.body ?? {}) as { uploadId?: unknown; others?: unknown; password?: unknown };
    if (typeof uploadId !== 'string' || typeof password !== 'string' || !password || /[\0\r\n]/.test(password) || !Array.isArray(others)) {
      res.status(400).json({ error: '请输入密码' });
      return;
    }
    const opened = (record: StoredUpload) => serializeUpload(record, nativeSourcePaths.get(record.id));
    try {
      const record = await manager.unlock(uploadId, password);
      if (!record) {
        res.json({ files: [] });
        return;
      }
      const more = await mapAtOnce(others.map(String), FILES_READ_AT_ONCE, (id) => manager.unlock(id, password).catch(() => null));
      res.json({ files: [record, ...more].flatMap((r) => (r ? [opened(r)] : [])) });
    } catch (err) {
      handleJobError(res, err, '打不开这个文件');
    }
  });

  // 2b. Fast Explorer Quick-Inspect (magic-byte sniff + register native paths + top common valid targets)
  app.post('/api/quick-inspect', async (req, res) => {
    try {
      const { paths } = req.body as { paths?: string[] };
      if (!Array.isArray(paths) || paths.length === 0) {
        res.status(400).json({ error: '未选中任何有效文件' });
        return;
      }

      const { records, skipped } = await registerPaths(paths);
      const inspected = records.map(({ id, filePath, originalName, sourceFormat, size, detection }) => ({
        uploadId: id,
        nativePath: filePath,
        originalName,
        sourceFormat,
        sourceLabel: FORMAT_BY_ID[sourceFormat]?.label || sourceFormat.toUpperCase(),
        category: getCategoryForFormat(sourceFormat),
        size,
        detection,
        folderPath: path.dirname(filePath),
      }));

      if (inspected.length === 0) {
        res.status(400).json({ error: describeSkipped(skipped) ?? '所选路径中不包含可读取的文件' });
        return;
      }

      const matchingPresets = await presetStore.findMatchingForSources(
        inspected.map((f) => ({ sourceFormat: f.sourceFormat, category: f.category })),
        { pinnedOnly: true, limit: 4 }
      );

      const { together, apart } = groupSources(inspected.map((f) => f.sourceFormat));
      const describe = ({ formats, targets, totalValidCount }: SourceGroup) => ({
        uploadIds: inspected.filter((f) => formats.includes(f.sourceFormat)).map((f) => f.uploadId),
        totalTargets: totalValidCount,
        targets: targets.map(({ id, label, category, descriptionZh, descriptionEn }) => ({ id, label, category, descriptionZh, descriptionEn })),
      });
      res.json({
        files: inspected,
        skipped,
        folderPath: inspected[0].folderPath,
        matchingPresets,
        together: together && describe(together),
        apart: apart.map(describe),
      });
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '快速识别失败') });
    }
  });

  // 2c. User Custom Presets CRUD (shared by Main Window & Alt+Q QuickOverlay)
  app.get('/api/presets', async (_req, res) => {
    try {
      const presets = await presetStore.list();
      res.json({ presets });
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '读取自定义预设失败') });
    }
  });

  app.post('/api/presets', async (req, res) => {
    try {
      const preset = await presetStore.create(req.body as CreatePresetInput);
      res.status(201).json({ preset });
    } catch (err) {
      const status = err instanceof PresetValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '创建预设失败') });
    }
  });

  app.put('/api/presets/:id', async (req, res) => {
    try {
      const preset = await presetStore.update(req.params.id, req.body as Partial<CreatePresetInput>);
      res.json({ preset });
    } catch (err) {
      const status = err instanceof PresetValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '更新预设失败') });
    }
  });

  app.delete('/api/presets/:id', async (req, res) => {
    try {
      const deleted = await presetStore.delete(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: '预设不存在' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      const status = err instanceof PresetValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '删除预设失败') });
    }
  });

  app.post('/api/presets/import', async (req, res) => {
    try {
      const body = req.body as { presets?: unknown[] };
      if (!Array.isArray(body?.presets)) {
        res.status(400).json({ error: '缺少 presets 数组' });
        return;
      }
      const result = await presetStore.importMany(body.presets);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '导入预设失败') });
    }
  });

  // 3. Multipart Upload (Drag/drop fallback or clipboard image paste)
  app.post('/api/upload', upload.array('files', 100), async (req, res) => {
    try {
      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: '未接收到任何文件' });
        return;
      }
      const results = [];
      const skipped: SkippedFile[] = [];
      for (const f of files) {
        const cleanName = decodeUploadedFilename(f.originalname);
        const sniffed = await sniffOrSkip(f.path, cleanName, skipped, f.mimetype);
        if (!sniffed) {
          await fs.unlink(f.path).catch(() => {});
          continue;
        }
        const sourceFormat = sniffed.formatId;
        const mime = FORMAT_BY_ID[sourceFormat]?.mimeTypes[0] || f.mimetype;
        const record = await manager.registerUpload(f.path, cleanName, sourceFormat, mime, sniffed.detection);
        results.push(serializeUpload(record));
      }
      if (results.length === 0) {
        res.status(400).json({ error: describeSkipped(skipped) });
        return;
      }
      res.json({ files: results, skipped });
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '上传处理失败') });
    }
  });

  // 4. Raw Text / Pasted Code
  app.post('/api/upload-text', async (req, res) => {
    try {
      const { content, filename, formatHint } = req.body as {
        content?: string;
        filename?: string;
        formatHint?: string;
      };
      if (typeof content !== 'string' || content.trim().length === 0) {
        res.status(400).json({ error: '请输入或粘贴有效文本内容' });
        return;
      }
      let detected: string | undefined;
      if (formatHint && FORMAT_BY_ID[formatHint]) {
        detected = formatHint;
      } else if (filename && path.extname(filename.trim())) {
        const extFmt = detectFormatFromFilename(filename.trim());
        detected = extFmt !== 'txt' || filename.trim().toLowerCase().endsWith('.txt')
          ? extFmt
          : detectFormatFromTextContent(content);
      } else {
        detected = detectFormatFromTextContent(content);
      }
      const ext = FORMAT_BY_ID[detected]?.ext || 'txt';
      const cleanName = filename?.trim() || `clipboard-${Date.now().toString().slice(-4)}.${ext}`;
      const filePath = path.join(manager.uploadsDir, `txt-${Date.now()}-${nanoid(6)}.${ext}`);
      await fs.writeFile(filePath, content, 'utf-8');
      const mime = FORMAT_BY_ID[detected]?.mimeTypes[0] || 'text/plain';
      const record = await manager.registerUpload(filePath, cleanName, detected, mime, {
        method: 'content',
        detailZh: `文本内容语法识别 (${detected.toUpperCase()})`,
        detailEn: `Detected from content syntax (${detected.toUpperCase()})`,
      });
      res.json({ file: serializeUpload(record) });
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '文本装载失败') });
    }
  });

  // 5. Generate Live Sample Asset
  app.post('/api/sample/:sampleId', async (req, res) => {
    try {
      const { sampleId } = req.params;
      const preset = SAMPLE_PRESETS.find((s) => s.id === sampleId);
      if (!preset) {
        res.status(404).json({ error: '样本不存在' });
        return;
      }
      const generated = await generateSampleFile(sampleId, manager.uploadsDir);
      const sniffed = await sniffFileFormat(generated.filePath, generated.originalName, generated.mimeType);
      const record = await manager.registerUpload(
        generated.filePath,
        generated.originalName,
        sniffed.formatId,
        generated.mimeType,
        sniffed.detection
      );
      const serialized = serializeUpload(record);
      serialized.targetFormat = preset.suggestedTarget;
      res.json({ file: serialized });
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '样本生成失败') });
    }
  });

  // 6. Chain Output back as new Input
  app.post('/api/chain/:jobId', async (req, res) => {
    try {
      const record = await manager.registerOutputAsNewUpload(req.params.jobId);
      res.json({ file: serializeUpload(record) });
    } catch (err) {
      res.status(404).json({ error: reasonOf(err, '没能继续转换') });
    }
  });

  // 7. Everything that goes on in one stream, and the answers of jobs that did not wait for them
  const live = new LiveEvents();
  watchManager.events.on('activity', (activity: WatchActivityEvent) => live.send({ type: 'watch', activity }));
  app.get('/api/events', live.stream);
  app.get('/api/answers/:jobId', live.answer);

  // 7b. SSE Progress Stream of a single job
  app.get('/api/progress/:jobId', (req, res) => {
    const { jobId } = req.params;
    const send = openEventStream(res);

    const existing = manager.outputs.get(jobId);
    if (existing) {
      const ev: ProgressEvent = {
        jobId,
        progress: 100,
        stageMessage: `完成 (${existing.result.durationMs} ms)`,
        status: 'done',
        result: existing.result,
      };
      send(ev);
      res.end();
      return;
    }

    const listener = (ev: ProgressEvent) => {
      send(ev);
      if (ev.status === 'done' || ev.status === 'error') {
        manager.events.off(jobId, listener);
        res.end();
      }
    };

    manager.events.on(jobId, listener);
    req.on('close', () => manager.events.off(jobId, listener));
  });

  /** `replaces` is the job whose file this result takes the place of. Returns whether it did. */
  async function persistOutputToDisk(
    result: ConversionResult,
    primaryUploadId: string,
    outputMode?: 'source' | 'custom' | 'default',
    customOutputDir?: string,
    replaces?: string
  ): Promise<boolean> {
    const storedOut = manager.outputs.get(result.jobId);
    if (!storedOut) return false;

    const srcNative = nativeSourcePaths.get(primaryUploadId);
    let destDir = defaultOutputDir;
    if (outputMode === 'custom' && customOutputDir) {
      destDir = customOutputDir;
    } else if (outputMode === 'source' && srcNative) {
      destDir = path.dirname(srcNative);
    }
    const keep = async (savedPath: string): Promise<void> => {
      savedDiskPaths.set(result.jobId, savedPath);
      result.savedPath = savedPath;
      const written = await fs.stat(savedPath).catch(() => null);
      if (written) savedFiles.set(result.jobId, { path: savedPath, name: result.outputName, size: written.size, mtimeMs: written.mtimeMs });
    };
    const save = async (dir: string): Promise<void> => keep(await copyWithoutOverwrite(storedOut.outputPath, dir, result.outputName));
    const warn = (message: string): void => {
      result.warnings = [...(result.warnings ?? []), message];
    };
    const earlier = replaces === undefined ? undefined : savedFiles.get(replaces);
    /** Whoever has worked on the file since keeps it. */
    const isAsWritten = async (): Promise<boolean> => {
      const now = await fs.lstat(earlier!.path).catch(() => null);
      return Boolean(now?.isFile() && now.size === earlier!.size && now.mtimeMs === earlier!.mtimeMs);
    };
    const forget = (): void => {
      savedFiles.delete(replaces!);
      savedDiskPaths.delete(replaces!);
    };
    try {
      if (earlier && earlier.name === result.outputName && path.dirname(earlier.path) === path.resolve(destDir) && (await isAsWritten())) {
        // Another program may have it open. The new one goes next to it then
        if (await replaceWithCopy(storedOut.outputPath, earlier.path, isAsWritten).catch(() => false)) {
          forget();
          await keep(earlier.path);
          return true;
        }
      }
      await save(destDir);
      if (earlier && (await isAsWritten())) {
        await fs.unlink(earlier.path);
        forget();
        return true;
      }
    } catch (err) {
      if (result.savedPath) return false; // only the earlier file could not be removed
      const reason = `无法保存到 ${destDir}（${describeWriteError(err)}）`;
      if (path.resolve(destDir) === path.resolve(defaultOutputDir)) {
        warn(`${reason}，请用「另存为」保存到其他位置`);
        return false;
      }
      try {
        await save(defaultOutputDir);
        warn(`${reason}，已改存到 ${defaultOutputDir}`);
      } catch (fallbackErr) {
        warn(`${reason}，默认输出目录也无法写入（${describeWriteError(fallbackErr)}），请用「另存为」保存到其他位置`);
      }
    }
    return false;
  }

  function handleJobError(res: express.Response, err: unknown, fallbackMessage: string): void {
    if (err instanceof ConversionCancelledError) {
      res.status(499).json({ error: err.message, cancelled: true });
      return;
    }
    if (err instanceof MissingToolError) {
      res.status(err.statusCode).json({ error: err.message, needs: err.tool });
      return;
    }
    if (err instanceof LockedFileError) {
      res.status(err.statusCode).json({ error: err.message, locked: true });
      return;
    }
    const isExpected = err instanceof ConversionValidationError || err instanceof PipelineValidationError;
    if (err instanceof Error && /^Input (file|buffer) (has corrupt|contains unsupported|is missing)|premature end|libspng|VipsJpeg/i.test(err.message)) {
      res.status(422).json({ error: '图片已损坏或不完整，打不开' });
      return;
    }
    res.status(isExpected ? err.statusCode : 500).json({ error: reasonOf(err, fallbackMessage) });
  }

  // 8. Convert + Automatic Native Desktop Disk Save!
  app.post('/api/convert', live.job(manager.events), async (req, res) => {
    try {
      const {
        uploadId,
        targetFormat,
        options: convOpts,
        jobId,
        outputMode,
        customOutputDir,
        namingTemplate,
        batchSeq,
        replaces,
      } = req.body as {
        uploadId: string;
        targetFormat: string;
        options?: ConversionOptions;
        jobId?: string;
        outputMode?: 'source' | 'custom' | 'default';
        customOutputDir?: string;
        namingTemplate?: string;
        batchSeq?: number;
        replaces?: string;
      };
      if (!uploadId || !targetFormat) {
        res.status(400).json({ error: '缺少 uploadId 或 targetFormat' });
        return;
      }
      if (jobId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(jobId)) {
        res.status(400).json({ error: '非法 jobId 参数' });
        return;
      }
      if (customOutputDir && customOutputDir.includes('\0')) {
        res.status(400).json({ error: '非法输出目录路径' });
        return;
      }

      const mergedOptions: ConversionOptions = {
        ...(convOpts || {}),
        ...(typeof namingTemplate === 'string' && namingTemplate.trim() ? { namingTemplate } : {}),
        ...(typeof batchSeq === 'number' && Number.isFinite(batchSeq) ? { batchSeq } : {}),
      };

      const result = await manager.runConversion(uploadId, targetFormat, mergedOptions, jobId);
      const replaced = await persistOutputToDisk(result, uploadId, outputMode, customOutputDir, typeof replaces === 'string' ? replaces : undefined);
      res.json({ result, replaced });
    } catch (err) {
      handleJobError(res, err, '转换失败');
    }
  });

  // How large a picture is likely to become, for the formats next to the chosen one
  app.post('/api/estimate/:uploadId', async (req, res) => {
    const upload = manager.uploads.get(req.params.uploadId);
    const { targets, options } = (req.body ?? {}) as { targets?: unknown; options?: ConversionOptions };
    if (!upload || !existsSync(upload.filePath) || !Array.isArray(targets)) {
      res.status(404).json({ error: '文件已过期或不存在' });
      return;
    }
    const wanted = targets.filter((t): t is string => typeof t === 'string').slice(0, 4);
    try {
      res.json({ sizes: await estimateImageSizes(upload.filePath, upload.sourceFormat, wanted, options ?? {}, manager.tempRoot) });
    } catch {
      res.json({ sizes: {} }); // it is only a hint
    }
  });

  // 8b. Cancel an active conversion job immediately (kills underlying FFmpeg/Chromium child process)
  app.post('/api/cancel/:jobId', (req, res) => {
    const { jobId } = req.params;
    const cancelled = manager.cancelJob(jobId);
    res.json({ cancelled, jobId });
  });

  // 8c. PDF Toolbox — Merge multiple PDFs in order
  app.post('/api/pdf/merge', async (req, res) => {
    try {
      const { uploadIds, outputName, jobId, outputMode, customOutputDir } = req.body as {
        uploadIds?: string[];
        outputName?: string;
        jobId?: string;
        outputMode?: 'source' | 'custom' | 'default';
        customOutputDir?: string;
      };
      if (!Array.isArray(uploadIds) || uploadIds.length < 2) {
        res.status(400).json({ error: '合并 PDF 至少需要提供 2 个 PDF 文件的 uploadIds' });
        return;
      }
      if (jobId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(jobId)) {
        res.status(400).json({ error: '非法 jobId 参数' });
        return;
      }
      if (customOutputDir && customOutputDir.includes('\0')) {
        res.status(400).json({ error: '非法输出目录路径' });
        return;
      }

      const result = await manager.runPdfMerge(uploadIds, { outputName }, jobId);
      await persistOutputToDisk(result, uploadIds[0], outputMode, customOutputDir);
      res.json({ result });
    } catch (err) {
      handleJobError(res, err, 'PDF 合并失败');
    }
  });

  // Several videos or sound files one after another
  app.post('/api/media/merge', live.job(manager.events), async (req, res) => {
    try {
      const { uploadIds, target, quality, outputName, jobId, outputMode, customOutputDir } = req.body as {
        uploadIds?: string[];
        target?: string;
        quality?: 'high' | 'compact';
        outputName?: string;
        jobId?: string;
        outputMode?: 'source' | 'custom' | 'default';
        customOutputDir?: string;
      };
      if (!Array.isArray(uploadIds) || uploadIds.length < 2 || typeof target !== 'string') {
        res.status(400).json({ error: '至少要有 2 个文件才能合并' });
        return;
      }
      if (customOutputDir && customOutputDir.includes('\0')) {
        res.status(400).json({ error: '非法输出目录路径' });
        return;
      }
      const result = await manager.runMediaMerge(uploadIds, { target, quality, outputName }, jobId);
      await persistOutputToDisk(result, uploadIds[0], outputMode, customOutputDir);
      res.json({ result });
    } catch (err) {
      handleJobError(res, err, '没能合并');
    }
  });

  // 8d. PDF Toolbox — Combine multiple images into a single multi-page PDF
  app.post('/api/pdf/images-to-pdf', async (req, res) => {
    try {
      const {
        uploadIds,
        pageSize,
        margin,
        quality,
        imageEncoding,
        outputName,
        jobId,
        outputMode,
        customOutputDir,
      } = req.body as {
        uploadIds?: string[];
        pageSize?: PdfImagePageSize;
        margin?: number;
        quality?: number;
        imageEncoding?: PdfImageEncoding;
        outputName?: string;
        jobId?: string;
        outputMode?: 'source' | 'custom' | 'default';
        customOutputDir?: string;
      };
      if (!Array.isArray(uploadIds) || uploadIds.length < 1) {
        res.status(400).json({ error: '请至少提供 1 张图片的 uploadIds' });
        return;
      }
      if (jobId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(jobId)) {
        res.status(400).json({ error: '非法 jobId 参数' });
        return;
      }
      if (customOutputDir && customOutputDir.includes('\0')) {
        res.status(400).json({ error: '非法输出目录路径' });
        return;
      }

      const result = await manager.runPdfImagesToPdf(
        uploadIds,
        { pageSize, margin, quality, imageEncoding, outputName },
        jobId
      );
      await persistOutputToDisk(result, uploadIds[0], outputMode, customOutputDir);
      res.json({ result });
    } catch (err) {
      handleJobError(res, err, '多图合 PDF 失败');
    }
  });

  // 8e. PDF Toolbox — Split / extract pages by range expression (PDF or ZIP)
  app.post('/api/pdf/split', live.job(manager.events), async (req, res) => {
    try {
      const {
        uploadId,
        pageRange,
        splitMode,
        outputName,
        namingTemplate,
        batchSeq,
        jobId,
        outputMode,
        customOutputDir,
      } = req.body as {
        uploadId?: string;
        pageRange?: string;
        splitMode?: PdfSplitMode;
        outputName?: string;
        namingTemplate?: string;
        batchSeq?: number;
        jobId?: string;
        outputMode?: 'source' | 'custom' | 'default';
        customOutputDir?: string;
      };
      if (!uploadId) {
        res.status(400).json({ error: '缺少 uploadId 参数' });
        return;
      }
      if (jobId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(jobId)) {
        res.status(400).json({ error: '非法 jobId 参数' });
        return;
      }
      if (customOutputDir && customOutputDir.includes('\0')) {
        res.status(400).json({ error: '非法输出目录路径' });
        return;
      }

      const result = await manager.runPdfSplit(
        uploadId,
        { pageRange, splitMode, outputName, namingTemplate, batchSeq },
        jobId
      );
      await persistOutputToDisk(result, uploadId, outputMode, customOutputDir);
      res.json({ result });
    } catch (err) {
      handleJobError(res, err, 'PDF 拆分失败');
    }
  });

  // 8f. PDF Toolbox — Compress PDF via PDFium resampling + MozJPEG / structural deflate
  app.post('/api/pdf/compress', live.job(manager.events), async (req, res) => {
    try {
      const {
        uploadId,
        preset,
        dpi,
        quality,
        grayscale,
        rasterize,
        outputName,
        namingTemplate,
        batchSeq,
        jobId,
        outputMode,
        customOutputDir,
      } = req.body as {
        uploadId?: string;
        preset?: PdfCompressPreset;
        dpi?: number;
        quality?: number;
        grayscale?: boolean;
        rasterize?: boolean;
        outputName?: string;
        namingTemplate?: string;
        batchSeq?: number;
        jobId?: string;
        outputMode?: 'source' | 'custom' | 'default';
        customOutputDir?: string;
      };
      if (!uploadId) {
        res.status(400).json({ error: '缺少 uploadId 参数' });
        return;
      }
      if (jobId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(jobId)) {
        res.status(400).json({ error: '非法 jobId 参数' });
        return;
      }
      if (customOutputDir && customOutputDir.includes('\0')) {
        res.status(400).json({ error: '非法输出目录路径' });
        return;
      }

      const result = await manager.runPdfCompress(
        uploadId,
        { preset, dpi, quality, grayscale, rasterize, outputName, namingTemplate, batchSeq },
        jobId
      );
      await persistOutputToDisk(result, uploadId, outputMode, customOutputDir);
      res.json({ result });
    } catch (err) {
      handleJobError(res, err, 'PDF 压缩失败');
    }
  });

  // 9. Resolve native output path for Electron IPC
  app.get('/api/output-path/:jobId', (req, res) => {
    const saved = savedDiskPaths.get(req.params.jobId);
    const out = manager.outputs.get(req.params.jobId);
    const resolved = saved && existsSync(saved) ? saved : out?.outputPath;
    if (!resolved || !existsSync(resolved)) {
      res.status(404).json({ error: '输出文件不存在' });
      return;
    }
    res.json({ filePath: resolved, outputName: out?.outputName });
  });

  // The history outlives this process, the results it lists may not
  app.post('/api/results/check', (req, res) => {
    const { results } = req.body as { results?: Array<{ jobId?: unknown; savedPath?: unknown }> };
    if (!Array.isArray(results)) {
      res.status(400).json({ error: '缺少 results' });
      return;
    }
    const states: Record<string, 'ready' | 'saved' | 'gone'> = {};
    for (const { jobId, savedPath } of results.slice(0, 1000)) {
      if (typeof jobId !== 'string') continue;
      const out = manager.outputs.get(jobId);
      states[jobId] =
        out && existsSync(out.outputPath)
          ? 'ready'
          : typeof savedPath === 'string' && existsSync(savedPath)
            ? 'saved'
            : 'gone';
    }
    res.json({ states });
  });

  // 10. Inline Previews
  app.get('/api/preview/upload/:uploadId', (req, res) => {
    const rec = manager.uploads.get(req.params.uploadId);
    if (!rec || !existsSync(rec.filePath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', rec.mimeType);
    applyPreviewSecurityHeaders(res, rec.mimeType);
    res.sendFile(rec.filePath, { dotfiles: 'allow' });
  });

  app.get('/api/preview/output/:jobId', (req, res) => {
    const out = manager.outputs.get(req.params.jobId);
    if (!out || !existsSync(out.outputPath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', out.mimeType);
    applyPreviewSecurityHeaders(res, out.mimeType);
    res.sendFile(out.outputPath, { dotfiles: 'allow' });
  });

  // What a file looks like, whether or not the browser can draw its format
  const pictures = new PictureStore(path.join(manager.tempRoot, 'pictures'));
  app.get('/api/picture/:kind/:id', async (req, res) => {
    const { kind, id } = req.params;
    const upload = kind === 'upload' ? manager.uploads.get(id) : undefined;
    const output = kind === 'output' ? manager.outputs.get(id) : undefined;
    const filePath = upload?.filePath ?? output?.outputPath;
    const format = upload?.sourceFormat ?? output?.outputFormat;
    if (!filePath || !format || !hasPicture(format) || !existsSync(filePath)) {
      res.status(404).end();
      return;
    }
    try {
      const picture = await pictures.pictureOf(id, filePath, format, req.query.full === '1' ? 'full' : req.query.wide === '1' ? 'wide' : 'small');
        res.sendFile(picture, { dotfiles: 'allow' });
    } catch {
      // A broken or locked file: the interface shows its plain form
      res.status(404).end();
    }
  });

  app.get('/api/pages/:jobId', async (req, res) => {
    const out = manager.outputs.get(req.params.jobId);
    if (out?.outputFormat !== 'pdf' || !existsSync(out.outputPath)) {
      res.status(404).json({ error: '找不到这份 PDF' });
      return;
    }
    try {
      res.json({ pages: await pdfPageSizes(out.outputPath) });
    } catch (err) {
      res.status(422).json({ error: reasonOf(err, '无法读取这份 PDF') });
    }
  });

  app.get('/api/pages/:jobId/:index', async (req, res) => {
    const out = manager.outputs.get(req.params.jobId);
    const page =
      out?.outputFormat === 'pdf' && existsSync(out.outputPath)
        ? await drawPdfPage(out.outputPath, Number(req.params.index), Number(req.query.width)).catch(() => null)
        : null;
    if (!page) {
      res.status(404).end();
      return;
    }
    res.type('webp').send(page);
  });

  // 11. Download Single Output
  app.get('/api/download/:jobId', (req, res) => {
    const out = manager.outputs.get(req.params.jobId);
    if (!out || !existsSync(out.outputPath)) {
      res.status(404).json({ error: '文件已过期或不存在' });
      return;
    }
    const encodedName = encodeURIComponent(out.outputName);
    res.setHeader('Content-Type', out.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="mutabo-output.${out.outputFormat}"; filename*=UTF-8''${encodedName}`
    );
    res.sendFile(out.outputPath, { dotfiles: 'allow' });
  });

  // 12. Batch Download ZIP (and save copy to disk if desired)
  app.post('/api/download-batch', async (req, res) => {
    try {
      const { jobIds } = req.body as { jobIds?: string[] };
      if (!Array.isArray(jobIds) || jobIds.length === 0) {
        res.status(400).json({ error: '未选择任何已转换文件' });
        return;
      }
      const items: Array<{ filePath: string; name: string }> = [];
      for (const id of jobIds) {
        const out = manager.outputs.get(id);
        if (out && existsSync(out.outputPath)) {
          items.push({ filePath: out.outputPath, name: out.outputName });
        }
      }
      if (items.length === 0) {
        res.status(404).json({ error: '没有可打包的有效文件' });
        return;
      }
      if (items.length !== jobIds.length) {
        res.status(404).json({ error: `有 ${jobIds.length - items.length} 个结果已过期或不存在，未生成压缩包` });
        return;
      }
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      const zip = batchZip(items, gone.signal);
      // Taken before anything is sent, so that a failure at the start can still be told
      const start = await zip.next();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="mutabo-batch-${items.length}-files.zip"`);
      res.write(start.value);
      await pipeline(zip, res);
    } catch (err) {
      if (res.headersSent) {
        // Only a broken connection tells that the rest is missing; a proper end would make half an archive look complete
        res.destroy();
        return;
      }
      res.status(500).json({ error: reasonOf(err, '批量打包失败') });
    }
  });

  // 13. Watch Folder Automation REST + SSE API
  app.get('/api/watch/rules', async (_req, res) => {
    try {
      const data = await watchManager.list();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '读取监控规则失败') });
    }
  });

  app.post('/api/watch/rules', async (req, res) => {
    try {
      const rule = await watchManager.create(req.body as CreateWatchRuleInput);
      res.status(201).json({ rule });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '创建监控规则失败') });
    }
  });

  app.put('/api/watch/rules/:id', async (req, res) => {
    try {
      const rule = await watchManager.update(req.params.id, req.body as Partial<CreateWatchRuleInput>);
      res.json({ rule });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '更新监控规则失败') });
    }
  });

  app.delete('/api/watch/rules/:id', async (req, res) => {
    try {
      const deleted = await watchManager.delete(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: '监控规则不存在' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '删除监控规则失败') });
    }
  });

  app.post('/api/watch/rules/:id/scan', live.job<{ id: string }>(), async (req, res) => {
    try {
      const events = await watchManager.scanRuleNow(req.params.id);
      res.json({ events });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '手动扫描监控目录失败') });
    }
  });

  app.get('/api/watch/events', (req, res) => {
    const send = openEventStream(res);

    watchManager.events.on('activity', send);
    req.on('close', () => watchManager.events.off('activity', send));
  });

  // 14. Visual Multi-Step Pipeline REST + SSE API
  app.get('/api/pipelines', async (_req, res) => {
    try {
      const data = await pipelineEngine.list();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '读取流水线失败') });
    }
  });

  app.post('/api/pipelines', async (req, res) => {
    try {
      const body = req.body as {
        name?: string;
        description?: string;
        steps?: PipelineStep[];
        namingTemplate?: string;
      };
      const pipeline = await pipelineEngine.create({
        name: body.name || '',
        description: body.description,
        steps: body.steps || [],
        namingTemplate: body.namingTemplate,
      });
      res.status(201).json({ pipeline });
    } catch (err) {
      const status = err instanceof PipelineValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '保存流水线失败') });
    }
  });

  app.put('/api/pipelines/:id', async (req, res) => {
    try {
      const body = req.body as Partial<{
        name: string;
        description?: string;
        steps: PipelineStep[];
        namingTemplate?: string;
      }>;
      const pipeline = await pipelineEngine.update(req.params.id, body);
      res.json({ pipeline });
    } catch (err) {
      const status = err instanceof PipelineValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '更新流水线失败') });
    }
  });

  app.delete('/api/pipelines/:id', async (req, res) => {
    try {
      const deleted = await pipelineEngine.delete(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: '流水线不存在' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      const status = err instanceof PipelineValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '删除流水线失败') });
    }
  });

  app.get('/api/pipelines/progress/:runId', (req, res) => {
    const { runId } = req.params;
    const send = openEventStream(res);

    const listener = (ev: PipelineStepEvent) => {
      send(ev);
      if (ev.status === 'error' || (ev.status !== 'running' && ev.stepIndex >= ev.totalSteps - 1)) {
        pipelineEngine.events.off(runId, listener);
        res.end();
      }
    };
    pipelineEngine.events.on(runId, listener);
    req.on('close', () => pipelineEngine.events.off(runId, listener));
  });

  app.post('/api/pipelines/run', live.job(pipelineEngine.events), async (req, res) => {
    try {
      const {
        uploadIds,
        steps,
        pipelineName,
        namingTemplate,
        runId,
        outputMode,
        customOutputDir,
      } = req.body as {
        uploadIds?: string[];
        steps?: PipelineStep[];
        pipelineName?: string;
        namingTemplate?: string;
        runId?: string;
        outputMode?: 'source' | 'custom' | 'default';
        customOutputDir?: string;
      };
      if (!Array.isArray(uploadIds) || uploadIds.length === 0) {
        res.status(400).json({ error: '请至少选择 1 个输入文件' });
        return;
      }
      if (!Array.isArray(steps) || steps.length === 0) {
        res.status(400).json({ error: '请至少配置 1 个流水线步骤' });
        return;
      }
      if (runId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(runId)) {
        res.status(400).json({ error: '非法 runId 参数' });
        return;
      }
      if (customOutputDir && customOutputDir.includes('\0')) {
        res.status(400).json({ error: '非法输出目录路径' });
        return;
      }

      const run = await pipelineEngine.runPipeline({
        uploadIds,
        steps,
        pipelineName,
        namingTemplate,
        runId,
      });

      for (const out of run.outputs) {
        const sourceId = manager.outputs.get(out.jobId)?.uploadId ?? uploadIds[0];
        await persistOutputToDisk(out, sourceId, outputMode, customOutputDir);
      }

      res.json({ run });
    } catch (err) {
      handleJobError(res, err, '流水线执行失败');
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '接口不存在' });
  });

  // Serve built SPA bundle inside Electron / standalone mode
  const distDir = path.join(projectRoot, 'dist');
  if (serveDist && existsSync(distDir)) {
    app.use((_req, res, next) => {
      res.setHeader('Content-Security-Policy', APP_CONTENT_POLICY);
      next();
    });
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Express recognizes an error handler by its four parameters
  app.use((err: RequestError, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const { status, error } = describeRequestError(err);
    if (status >= 500) console.error(`[Mutabo] ${req.method} ${req.path}`, err);
    res.status(status).json({ error });
  });

  return new Promise<MutaboServerHandle>((resolve, reject) => {
    const server = http.createServer(app);
    server.on('listening', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      activePort = boundPort;
      resolve({
        app,
        server,
        port: boundPort,
        url: `http://127.0.0.1:${boundPort}`,
        authToken,
        manager,
        presetStore,
        watchManager,
        pipelineEngine,
        defaultOutputDir,
        close: async () => {
          clearInterval(housekeeping);
          await watchManager.dispose();
          const closed = new Promise<void>((done) => server.close(() => done()));
          server.closeAllConnections(); // open event streams would keep the server alive for good
          await closed;
          await manager.dispose();
        },
      });
    });
    server.on('error', (err: NodeJS.ErrnoException) => {
      const taken = err.code === 'EADDRINUSE' || err.code === 'EACCES'; // Windows also keeps ports for itself
      if (taken && anyPortIfTaken && activePort !== 0) {
        activePort = 0;
        server.listen(0, '127.0.0.1');
      } else {
        reject(err);
      }
    });
    server.listen(port, '127.0.0.1');
  });
}
