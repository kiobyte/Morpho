import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, session, shell, Tray } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  BackgroundSettings,
  QuickConvertSettings,
  QuickInspectFile,
  QuickOverlayPayload,
  QuickTargetOption,
  QuickUserPreset,
} from './quickTypes';
import {
  WindowsExplorerBridge,
  acceleratorToVKeys,
  type ExplorerInspectResult,
} from './explorerBridge';
import { isAppPage, isPlainFolderName, isTrustedCaller } from './trust';

// Ensure local engine traffic never routes through system HTTP proxies / VPNs
app.commandLine.appendSwitch('proxy-bypass-list', '127.0.0.1;localhost;<local>');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.morpho.desktop');
}

/**
 * Settings, presets and the startup log are kept in a folder named after the app. Up to 2.0.1 it was named after the package,
 * where nobody would look for them. While an older Morpho is still running, its folder stays where it is.
 */
function useNamedDataFolder(): void {
  const folder = path.join(app.getPath('appData'), 'Morpho');
  const old = path.join(app.getPath('appData'), 'morpho-converter-factory');
  if (!existsSync(folder) && existsSync(old)) {
    try {
      renameSync(old, folder);
    } catch {
      app.setPath('userData', old);
      return;
    }
  }
  app.setPath('userData', folder);
}
useNamedDataFolder();

/** Follows the language chosen in the window; until that is known, the language of the system. */
let language: 'zh' | 'en' = 'en';
const say = (zh: string, en: string): string => (language === 'zh' ? zh : en);

const OVERLAY_SIZE = 540;
const defaultOutputDir = path.join(os.homedir(), 'Documents', 'Morpho Output');

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let appTray: Tray | null = null;
let overlayRendererReady = false;
let pendingOverlayPayload: QuickOverlayPayload | null = null;

let serverClose: (() => Promise<void>) | null = null;
let watchManager: { hasEnabledRules: () => boolean; outputFolders: () => string[] } | null = null;
let internalApiUrl = '';
let internalAuthToken = '';
let baseLoadUrl = '';

const explorerBridge = new WindowsExplorerBridge();

let quickSettings: QuickConvertSettings = {
  enabled: true,
  shortcut: 'Alt+Q',
  holdMode: 'smart',
  registered: false,
};

let overlayVisible = false;
let overlayLocked = false;
let overlayOpenedAt = 0;
let overlaySessionId = 0;
let triggeringQuick = false;
let keyPollTimer: NodeJS.Timeout | null = null;
let releaseGraceTimer: NodeJS.Timeout | null = null;

// Preserve native ESM dynamic import() when compiled to CommonJS
const nativeImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<{
  startMorphoServer: (opts: {
    projectRoot: string;
    port: number;
    serveDist: boolean;
    authToken?: string;
    managedBinDir?: string;
    userDataDir?: string;
  }) => Promise<{
    url: string;
    port: number;
    close: () => Promise<void>;
    watchManager: { hasEnabledRules: () => boolean; outputFolders: () => string[] };
  }>;
}>;

/** Login items start Morpho with this flag: only the tray icon shows up. */
const HIDDEN_START_FLAG = '--hidden';
let isQuitting = false;
let keepWatchingInBackground = true;
let explainedBackgroundMode = false;

function toUnpackedPath(p: string): string {
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

const startupLogPath = () => path.join(app.getPath('userData'), 'morpho-startup.log');

function logStartup(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    const logDir = app.getPath('userData');
    void fs
      .mkdir(logDir, { recursive: true })
      .then(() => fs.appendFile(startupLogPath(), line, 'utf-8'))
      .catch(() => {});
  } catch {
    // Ignore logging errors before app is ready
  }
}

function resolveProjectRoot(): string {
  const candidate = path.resolve(__dirname, '..');
  if (existsSync(path.join(candidate, 'package.json'))) return candidate;
  return app.getAppPath();
}

function resolveAppIconPath(): string | undefined {
  const projectRoot = resolveProjectRoot();
  const unpackedDir = toUnpackedPath(__dirname);
  const unpackedRoot = toUnpackedPath(projectRoot);
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(unpackedDir, 'icon.ico'),
          path.join(unpackedRoot, 'assets', 'icon.ico'),
          path.join(__dirname, 'icon.ico'),
          path.join(projectRoot, 'assets', 'icon.ico'),
          path.join(unpackedDir, 'icon.png'),
          path.join(unpackedRoot, 'assets', 'icon.png'),
          path.join(__dirname, 'icon.png'),
          path.join(projectRoot, 'assets', 'icon.png'),
        ]
      : [
          path.join(unpackedDir, 'icon.png'),
          path.join(unpackedRoot, 'assets', 'icon.png'),
          path.join(__dirname, 'icon.png'),
          path.join(projectRoot, 'assets', 'icon.png'),
          path.join(unpackedDir, 'icon.ico'),
          path.join(unpackedRoot, 'assets', 'icon.ico'),
          path.join(__dirname, 'icon.ico'),
          path.join(projectRoot, 'assets', 'icon.ico'),
        ];
  return candidates.find((p) => existsSync(p));
}

function showAndFocusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function refreshTrayMenu(): void {
  if (!appTray || appTray.isDestroyed()) return;
  const shortcut = quickSettings.enabled ? quickSettings.shortcut : null;
  appTray.setToolTip(shortcut ? say(`Morpho，按 ${shortcut} 打开快转盘`, `Morpho, ${shortcut} opens the quick wheel`) : 'Morpho');
  const menu = Menu.buildFromTemplate([
    {
      label: say('打开 Morpho', 'Open Morpho'),
      click: () => showAndFocusMainWindow(),
    },
    {
      label: say('试试快转盘', 'Try the quick wheel'),
      accelerator: shortcut ?? undefined,
      registerAccelerator: false,
      click: () => {
        void triggerPreviewQuickOverlay();
      },
    },
    {
      label: say('打开存放结果的文件夹', 'Open the folder with the results'),
      click: async () => {
        await fs.mkdir(defaultOutputDir, { recursive: true }).catch(() => {});
        await shell.openPath(defaultOutputDir);
      },
    },
    { type: 'separator' },
    {
      label: say('退出 Morpho', 'Quit Morpho'),
      click: () => {
        isQuitting = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.close();
        } else {
          app.quit();
        }
      },
    },
  ]);
  appTray.setContextMenu(menu);
}

function createAppTray(): void {
  if (appTray && !appTray.isDestroyed()) return;
  const iconPath = resolveAppIconPath();
  if (!iconPath) return;

  try {
    // Passing native .ico path directly lets Windows pick the exact crisp 16/20/24/32px DPI frame
    const trayIcon =
      process.platform === 'win32' && iconPath.endsWith('.ico')
        ? iconPath
        : nativeImage.createFromPath(iconPath);
    appTray = new Tray(trayIcon);
    appTray.on('click', () => {
      showAndFocusMainWindow();
    });
    appTray.on('double-click', () => {
      showAndFocusMainWindow();
    });
    refreshTrayMenu();
  } catch (err) {
    console.warn('[Morpho] Failed to create system tray:', err);
  }
}

function destroyAppTray(): void {
  if (appTray && !appTray.isDestroyed()) {
    appTray.destroy();
  }
  appTray = null;
}

function getQuickSettingsPath(): string {
  return path.join(app.getPath('userData'), 'morpho-quick-settings.json');
}

async function loadQuickSettings(): Promise<void> {
  try {
    const p = getQuickSettingsPath();
    if (!existsSync(p)) return;
    const raw = JSON.parse(await fs.readFile(p, 'utf-8')) as Partial<QuickConvertSettings>;
    if (typeof raw.enabled === 'boolean') quickSettings.enabled = raw.enabled;
    if (typeof raw.shortcut === 'string' && raw.shortcut.trim()) quickSettings.shortcut = raw.shortcut.trim();
    if (raw.holdMode === 'smart' || raw.holdMode === 'hold' || raw.holdMode === 'toggle') {
      quickSettings.holdMode = raw.holdMode;
    }
  } catch {
    // Keep defaults
  }
}

async function saveQuickSettings(): Promise<void> {
  try {
    const p = getQuickSettingsPath();
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(
      p,
      JSON.stringify(
        {
          enabled: quickSettings.enabled,
          shortcut: quickSettings.shortcut,
          holdMode: quickSettings.holdMode,
        },
        null,
        2
      ),
      'utf-8'
    );
  } catch {
    // Ignore write failure
  }
}

function getBackgroundSettingsPath(): string {
  return path.join(app.getPath('userData'), 'morpho-background-settings.json');
}

async function loadBackgroundSettings(): Promise<void> {
  try {
    const raw = JSON.parse(await fs.readFile(getBackgroundSettingsPath(), 'utf-8')) as Record<string, unknown>;
    if (typeof raw.keepWatching === 'boolean') keepWatchingInBackground = raw.keepWatching;
    explainedBackgroundMode = raw.explained === true;
  } catch {
    // Keep defaults
  }
}

async function saveBackgroundSettings(): Promise<void> {
  await fs
    .writeFile(
      getBackgroundSettingsPath(),
      JSON.stringify({ keepWatching: keepWatchingInBackground, explained: explainedBackgroundMode }, null, 2),
      'utf-8'
    )
    .catch(() => {});
}

/** The portable build unpacks to a temporary folder, so login has to start the original .exe. */
function loginItemQuery(): { path: string; args: string[] } {
  return { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: [HIDDEN_START_FLAG] };
}

function readBackgroundSettings(): BackgroundSettings {
  const canOpenAtLogin = app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin');
  return {
    keepWatching: keepWatchingInBackground,
    canOpenAtLogin,
    openAtLogin: canOpenAtLogin && app.getLoginItemSettings(loginItemQuery()).openAtLogin,
  };
}

/** Closing the window must not silently stop folder watching; quitting stays available from the tray. */
function shouldStayInTray(): boolean {
  return Boolean(
    !isQuitting && keepWatchingInBackground && appTray && !appTray.isDestroyed() && watchManager?.hasEnabledRules()
  );
}

function hideToTray(): void {
  hideOverlay();
  mainWindow?.hide();
  logStartup('main window hidden to tray: watch rules are active');
  if (explainedBackgroundMode || !Notification.isSupported()) return;
  explainedBackgroundMode = true;
  void saveBackgroundSettings();
  new Notification({
    title: say('Morpho 还在监控文件夹', 'Morpho keeps watching your folders'),
    body: say('点托盘图标可以重新打开。要完全退出，右键点它，选“退出 Morpho”。', 'Click the tray icon to open it again. To quit for good, right-click it and choose “Quit Morpho”.'),
  }).show();
}

function stopKeyHoldWatcher(): void {
  if (keyPollTimer) {
    clearInterval(keyPollTimer);
    keyPollTimer = null;
  }
  if (releaseGraceTimer) {
    clearTimeout(releaseGraceTimer);
    releaseGraceTimer = null;
  }
}

function hideOverlay(): void {
  stopKeyHoldWatcher();
  overlayVisible = false;
  overlayLocked = false;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.hide();
  }
}

function startKeyHoldWatcher(sessionId: number): void {
  stopKeyHoldWatcher();
  if (quickSettings.holdMode === 'toggle') return;

  const vkeys = acceleratorToVKeys(quickSettings.shortcut);
  if (vkeys.length === 0) return;

  let polling = false;
  keyPollTimer = setInterval(async () => {
    if (polling || !overlayVisible || overlaySessionId !== sessionId) return;
    if (overlayLocked) {
      stopKeyHoldWatcher();
      return;
    }
    polling = true;
    try {
      const state = await explorerBridge.getKeysState(vkeys);
      if (!overlayVisible || overlaySessionId !== sessionId || overlayLocked) {
        stopKeyHoldWatcher();
        return;
      }
      if (!state.anyDown) {
        const heldMs = Date.now() - overlayOpenedAt;
        stopKeyHoldWatcher();
        // In 'smart' mode: quick tap (< 340ms) pins open for casual click; hold (>= 340ms) dismisses on release!
        if (quickSettings.holdMode === 'hold' || (quickSettings.holdMode === 'smart' && heldMs >= 340)) {
          releaseGraceTimer = setTimeout(() => {
            if (overlayVisible && overlaySessionId === sessionId && !overlayLocked) {
              hideOverlay();
            }
          }, 95);
        }
      }
    } finally {
      polling = false;
    }
  }, 35);
}

function computeOverlayPlacement(inspected: ExplorerInspectResult | null): {
  winX: number;
  winY: number;
  anchorLocal: { x: number; y: number };
} {
  const cursorDip = screen.getCursorScreenPoint();
  let ax = cursorDip.x;
  let ay = cursorDip.y;

  if (inspected?.anchor) {
    const a = inspected.anchor;
    const tl = screen.screenToDipPoint({ x: Math.round(a.left), y: Math.round(a.top) });
    const br = screen.screenToDipPoint({
      x: Math.round(a.left + a.width),
      y: Math.round(a.top + a.height),
    });
    const rectW = Math.max(1, br.x - tl.x);
    const rectH = Math.max(1, br.y - tl.y);

    // Vertically align right on the selected file row/icon center
    ay = tl.y + rectH / 2;

    if (rectW <= 260) {
      // Icons / Thumbnails / Tiles view: center directly on the file icon
      ax = tl.x + rectW / 2;
    } else {
      // Wide Details-view row: anchor near cursor if over row, else over filename column
      if (cursorDip.x >= tl.x && cursorDip.x <= br.x) {
        ax = Math.max(tl.x + 70, Math.min(br.x - 70, cursorDip.x));
      } else {
        ax = tl.x + Math.min(180, rectW * 0.25);
      }
    }
  }

  const display = screen.getDisplayNearestPoint({ x: Math.round(ax), y: Math.round(ay) });
  const wa = display.workArea;

  const winX = Math.max(wa.x, Math.min(wa.x + wa.width - OVERLAY_SIZE, Math.round(ax - OVERLAY_SIZE / 2)));
  const winY = Math.max(wa.y, Math.min(wa.y + wa.height - OVERLAY_SIZE, Math.round(ay - OVERLAY_SIZE / 2)));

  const rawLocalX = Math.round(ax - winX);
  const rawLocalY = Math.round(ay - winY);

  // Clamp inner center so radial pills (radius 144 + half-pill 46 = 190) never clip off-window
  const anchorLocal = {
    x: Math.max(196, Math.min(OVERLAY_SIZE - 196, rawLocalX)),
    y: Math.max(196, Math.min(OVERLAY_SIZE - 210, rawLocalY)),
  };

  return { winX, winY, anchorLocal };
}

function presentOverlay(
  payload: QuickOverlayPayload,
  placement: { winX: number; winY: number },
  watchHoldKeys: boolean
): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;

  overlayVisible = true;
  overlayLocked = false;
  overlayOpenedAt = Date.now();

  overlayWindow.setBounds({
    x: placement.winX,
    y: placement.winY,
    width: OVERLAY_SIZE,
    height: OVERLAY_SIZE,
  });

  if (overlayRendererReady) {
    overlayWindow.webContents.send('morpho:quick-overlay-data', payload);
  } else {
    pendingOverlayPayload = payload;
  }

  // Show above Explorer without ripping away Explorer's active selection highlight
  overlayWindow.showInactive();
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');

  if (watchHoldKeys && payload.status === 'ready') {
    startKeyHoldWatcher(payload.sessionId);
  } else {
    stopKeyHoldWatcher();
  }
}

async function buildPayloadFromPaths(
  paths: string[],
  folderPath: string,
  source: 'explorer' | 'desktop' | 'none',
  anchorLocal: { x: number; y: number },
  sessionId: number
): Promise<QuickOverlayPayload> {
  const base = {
    sessionId,
    source,
    folderPath,
    shortcut: quickSettings.shortcut,
    holdMode: quickSettings.holdMode,
    anchorLocal,
    windowSize: { width: OVERLAY_SIZE, height: OVERLAY_SIZE },
  };

  const resp = await fetch(`${internalApiUrl}/api/quick-inspect`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(internalAuthToken ? { 'X-Morpho-Token': internalAuthToken } : {}),
    },
    body: JSON.stringify({ paths }),
  });

  if (!resp.ok) {
    const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
    return {
      ...base,
      status: 'error',
      messageZh: errBody.error || '这些文件读不了',
      files: [],
      commonTargets: [],
      totalValidTargetCount: 0,
    };
  }

  const data = (await resp.json()) as {
    files: QuickInspectFile[];
    folderPath: string;
    commonTargets: QuickTargetOption[];
    matchingPresets?: QuickUserPreset[];
    totalValidTargetCount: number;
  };

  if (data.commonTargets.length === 0) {
    return {
      ...base,
      status: 'incompatible',
      messageZh: '这些文件没有共同能变成的格式',
      messageEn: 'These files have no format in common',
      folderPath: data.folderPath || folderPath,
      files: data.files,
      commonTargets: [],
      matchingPresets: [],
      totalValidTargetCount: 0,
    };
  }

  return {
    ...base,
    status: 'ready',
    folderPath: data.folderPath || folderPath,
    files: data.files,
    commonTargets: data.commonTargets,
    matchingPresets: Array.isArray(data.matchingPresets) ? data.matchingPresets : [],
    totalValidTargetCount: data.totalValidTargetCount,
  };
}

async function handleQuickShortcutTriggered(): Promise<void> {
  if (!quickSettings.enabled || !internalApiUrl) return;

  // Toggle mode: pressing shortcut again while open cleanly dismisses
  if (overlayVisible && !overlayLocked) {
    if (quickSettings.holdMode === 'toggle' && Date.now() - overlayOpenedAt > 250) {
      hideOverlay();
    }
    return;
  }

  if (triggeringQuick) return;
  triggeringQuick = true;

  try {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      await createOverlayWindow();
    }

    const inspected = await explorerBridge.inspectSelection();
    const placement = computeOverlayPlacement(inspected);
    const sessionId = ++overlaySessionId;

    const base = {
      sessionId,
      source: inspected.source,
      folderPath: inspected.folderPath || '',
      shortcut: quickSettings.shortcut,
      holdMode: quickSettings.holdMode,
      anchorLocal: placement.anchorLocal,
      windowSize: { width: OVERLAY_SIZE, height: OVERLAY_SIZE },
    };

    if (inspected.source === 'none') {
      presentOverlay(
        {
          ...base,
          status: 'not_explorer',
          messageZh: '先在文件夹或桌面上选中文件',
          messageEn: 'Select files in a folder or on the desktop first',
          files: [],
          commonTargets: [],
          totalValidTargetCount: 0,
        },
        placement,
        false
      );
      return;
    }

    if (inspected.hasFoldersOnly) {
      presentOverlay(
        {
          ...base,
          status: 'folders_only',
          messageZh: '这是文件夹，要选里面的文件',
          messageEn: 'That is a folder. Select the files in it',
          files: [],
          commonTargets: [],
          totalValidTargetCount: 0,
        },
        placement,
        false
      );
      return;
    }

    if (!inspected.files || inspected.files.length === 0) {
      presentOverlay(
        {
          ...base,
          status: 'empty',
          messageZh: '先选中一个或多个文件',
          messageEn: 'Select one or more files first',
          files: [],
          commonTargets: [],
          totalValidTargetCount: 0,
        },
        placement,
        false
      );
      return;
    }

    const payload = await buildPayloadFromPaths(
      inspected.files,
      inspected.folderPath,
      inspected.source,
      placement.anchorLocal,
      sessionId
    );
    presentOverlay(payload, placement, payload.status === 'ready');
  } catch (err) {
    console.error('[Morpho QuickConvert] trigger error:', err);
  } finally {
    triggeringQuick = false;
  }
}

function registerQuickShortcut(): boolean {
  globalShortcut.unregisterAll();
  quickSettings.registered = false;

  if (!quickSettings.enabled || !quickSettings.shortcut) {
    return false;
  }

  try {
    const ok = globalShortcut.register(quickSettings.shortcut, () => {
      void handleQuickShortcutTriggered();
    });
    quickSettings.registered = ok;
    return ok;
  } catch {
    quickSettings.registered = false;
    return false;
  }
}

async function bootLocalEngine(): Promise<{ url: string; port: number }> {
  const projectRoot = resolveProjectRoot();
  const isDev = Boolean(process.env.MORPHO_DEV_URL);
  const serverModulePath = path.join(projectRoot, 'dist-server', 'server', 'createApp.js');
  const mod = await nativeImport(pathToFileURL(serverModulePath).href);
  internalAuthToken = crypto.randomBytes(24).toString('hex');
  const handle = await mod.startMorphoServer({
    projectRoot,
    port: isDev ? 3847 : 0,
    serveDist: !isDev,
    authToken: internalAuthToken,
    managedBinDir: path.join(app.getPath('userData'), 'bin'),
    userDataDir: app.getPath('userData'),
  });
  serverClose = handle.close;
  watchManager = handle.watchManager;
  internalApiUrl = handle.url;

  // Automatically inject the per-session local engine token for Electron renderer requests (fetch/SSE/img/audio/iframe)
  const localOrigins = [
    `http://127.0.0.1:${handle.port}/*`,
    `http://localhost:${handle.port}/*`,
    ...(isDev ? ['http://127.0.0.1:5173/*', 'http://localhost:5173/*'] : []),
  ];
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: localOrigins },
    (details, callback) => {
      details.requestHeaders['X-Morpho-Token'] = internalAuthToken;
      callback({ requestHeaders: details.requestHeaders });
    }
  );

  return { url: handle.url, port: handle.port };
}

function keepOnAppPages({ webContents }: BrowserWindow): void {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const block = (ev: Electron.Event, url: string) => {
    if (!isAppPage(url, baseLoadUrl)) ev.preventDefault();
  };
  webContents.on('will-navigate', block);
  webContents.on('will-redirect', block);
}

async function createOverlayWindow(): Promise<void> {
  if (overlayWindow && !overlayWindow.isDestroyed()) return;
  overlayRendererReady = false;

  overlayWindow = new BrowserWindow({
    width: OVERLAY_SIZE,
    height: OVERLAY_SIZE,
    icon: resolveAppIconPath(),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  overlayWindow.on('blur', () => {
    // Clicking another window dismisses the radial picker cleanly (unless actively converting!)
    if (overlayVisible && !overlayLocked && Date.now() - overlayOpenedAt > 300) {
      hideOverlay();
    }
  });

  overlayWindow.on('closed', () => {
    overlayWindow = null;
    overlayRendererReady = false;
  });

  keepOnAppPages(overlayWindow);

  const sep = baseLoadUrl.includes('?') ? '&' : '?';
  await overlayWindow.loadURL(`${baseLoadUrl}${sep}mode=quick-overlay`);
}

async function createMainWindow() {
  logStartup('bootLocalEngine() starting');
  const engine = await bootLocalEngine();
  logStartup(`bootLocalEngine() ready at ${engine.url}`);
  baseLoadUrl = process.env.MORPHO_DEV_URL || engine.url;

  const appIconPath = resolveAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1340,
    height: 840,
    minWidth: 980,
    minHeight: 640,
    icon: appIconPath,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#050506' : '#eceef2',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (appIconPath && process.platform === 'win32') {
    mainWindow.setIcon(appIconPath);
  }

  let revealed = process.argv.includes(HIDDEN_START_FLAG);
  const revealMainWindow = (reason: string) => {
    if (revealed || !mainWindow || mainWindow.isDestroyed()) return;
    revealed = true;
    logStartup(`revealing mainWindow (${reason})`);
    showAndFocusMainWindow();
  };

  // Safety net: never leave the main window stuck hidden in Task Manager if ready-to-show is delayed
  const revealFallbackTimer = setTimeout(() => {
    revealMainWindow('fallback-timer');
  }, 3500);

  mainWindow.webContents.on('did-change-theme-color', (_event, color) => {
    if (color && mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(color);
  });
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('morpho:maximize-changed', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('morpho:maximize-changed', false);
  });
  mainWindow.once('ready-to-show', () => {
    clearTimeout(revealFallbackTimer);
    revealMainWindow('ready-to-show');
  });
  mainWindow.webContents.once('did-finish-load', () => {
    clearTimeout(revealFallbackTimer);
    revealMainWindow('did-finish-load');
  });
  mainWindow.webContents.on('did-fail-load', (_ev, errorCode, errorDescription, validatedURL) => {
    logStartup(`did-fail-load code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
    clearTimeout(revealFallbackTimer);
    revealMainWindow('did-fail-load');
  });
  mainWindow.webContents.on('render-process-gone', (_ev, details) => {
    logStartup(`render-process-gone reason=${details.reason} exitCode=${details.exitCode}`);
    dialog.showErrorBox(
      say('Morpho 的窗口意外关闭了', 'The Morpho window stopped unexpectedly'),
      say(
        `原因：${details.reason}（${details.exitCode}）。\n请重新打开 Morpho。如果一再出现，日志在这里：${startupLogPath()}`,
        `Reason: ${details.reason} (${details.exitCode}).\nPlease open Morpho again. If it keeps happening, the log is here: ${startupLogPath()}`
      )
    );
  });
  mainWindow.on('close', (ev) => {
    if (!shouldStayInTray()) return;
    ev.preventDefault();
    hideToTray();
  });
  mainWindow.on('query-session-end', () => {
    isQuitting = true;
  });
  mainWindow.on('closed', () => {
    clearTimeout(revealFallbackTimer);
    mainWindow = null;
    // Destroy companion overlay window so closing the main app exits cleanly
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.destroy();
      overlayWindow = null;
    }
  });

  keepOnAppPages(mainWindow);

  await mainWindow.loadURL(baseLoadUrl);
  revealMainWindow('post-loadURL');

  // Optional CI packaged-GUI smoke hook (only active when MORPHO_SMOKE_PING_FILE env var is explicitly set)
  const smokePingFile = process.env.MORPHO_SMOKE_PING_FILE;
  if (smokePingFile && mainWindow && !mainWindow.isDestroyed()) {
    try {
      const probe = (await mainWindow.webContents.executeJavaScript(`
        (async () => {
          for (let i = 0; i < 40; i++) {
            const root = document.getElementById('root');
            if (root && root.childElementCount > 0) break;
            await new Promise((r) => setTimeout(r, 100));
          }
          const capResp = await fetch('/api/capabilities');
          const caps = capResp.ok ? await capResp.json() : null;
          const smpResp = await fetch('/api/sample/sample-poster-png', { method: 'POST' });
          const smp = smpResp.ok ? await smpResp.json() : null;
          let webpSize = 0;
          let pdfSize = 0;
          if (smp && smp.file && smp.file.id) {
            const outDir = ${JSON.stringify(path.join(os.tmpdir(), 'morpho-gui-smoke-out'))};
            const convResp = await fetch('/api/convert', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                uploadId: smp.file.id,
                targetFormat: 'webp',
                outputMode: 'custom',
                customOutputDir: outDir,
              }),
            });
            if (convResp.ok) {
              const conv = await convResp.json();
              webpSize = conv?.result?.outputSize || 0;
            }
            const pdfResp = await fetch('/api/convert', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                uploadId: smp.file.id,
                targetFormat: 'pdf',
                outputMode: 'custom',
                customOutputDir: outDir,
              }),
            });
            if (pdfResp.ok) {
              const pdfConv = await pdfResp.json();
              pdfSize = pdfConv?.result?.outputSize || 0;
            }
          }
          return {
            title: document.title,
            rootChildren: document.getElementById('root')?.childElementCount || 0,
            totalFormats: caps?.totalFormats || 0,
            webpSize,
            pdfSize,
          };
        })()
      `)) as { title: string; rootChildren: number; totalFormats: number; webpSize: number; pdfSize: number };
      const payload = {
        pid: process.pid,
        appVersion: app.getVersion(),
        visible: mainWindow.isVisible(),
        url: engine.url,
        port: engine.port,
        ...probe,
      };
      await fs.writeFile(smokePingFile, JSON.stringify(payload, null, 2), 'utf-8');
      logStartup(`smoke ping written to ${smokePingFile}: ${JSON.stringify(payload)}`);
      if (process.env.MORPHO_SMOKE_AUTO_QUIT === '1') {
        setTimeout(() => {
          mainWindow?.close();
        }, 250);
        return;
      }
    } catch (err) {
      logStartup(`smoke probe error: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    }
  }

  // Pre-warm transparent Explorer Quick-Convert overlay + resident Win32 bridge in background
  void createOverlayWindow().catch((err) => {
    console.warn('[Morpho] Overlay pre-warm failed:', err);
  });
  void explorerBridge.start().catch((err) => {
    console.warn('[Morpho] Explorer bridge pre-warm failed:', err);
  });
}

// ==================== Native Desktop IPC Handlers ====================

function handleFromApp<Args extends unknown[]>(
  channel: string,
  handler: (ev: Electron.IpcMainInvokeEvent, ...args: Args) => unknown
): void {
  ipcMain.handle(channel, (ev, ...args) => {
    if (!isTrustedCaller(ev.senderFrame, baseLoadUrl)) throw new Error(`${channel} is only available to Morpho's own page`);
    return handler(ev, ...(args as Args));
  });
}

function listenToApp<Args extends unknown[]>(channel: string, listener: (ev: Electron.IpcMainEvent, ...args: Args) => void): void {
  ipcMain.on(channel, (ev, ...args) => {
    if (isTrustedCaller(ev.senderFrame, baseLoadUrl)) listener(ev, ...(args as Args));
  });
}

handleFromApp('morpho:get-info', () => ({
  isElectron: true,
  platform: process.platform,
  defaultOutputDir,
  appVersion: app.getVersion(),
}));

handleFromApp('morpho:window-minimize', () => {
  mainWindow?.minimize();
});

handleFromApp('morpho:window-toggle-maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
    return false;
  }
  mainWindow.maximize();
  return true;
});

handleFromApp('morpho:window-is-maximized', () => mainWindow?.isMaximized() ?? false);

handleFromApp('morpho:window-close', () => {
  mainWindow?.close();
});

handleFromApp('morpho:open-files', async (_ev, filters?: Array<{ name: string; extensions: string[] }>) => {
  if (!mainWindow) return [];
  const res = await dialog.showOpenDialog(mainWindow, {
    title: say('选择要转换的文件', 'Choose files to convert'),
    properties: ['openFile', 'multiSelections'],
    filters: filters && filters.length > 0 ? [...filters, { name: say('所有文件', 'All files'), extensions: ['*'] }] : undefined,
  });
  return res.canceled ? [] : res.filePaths;
});

handleFromApp('morpho:open-folder', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: say('选择文件夹', 'Choose a folder'),
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? null : res.filePaths[0] || null;
});

handleFromApp('morpho:reveal-in-folder', async (_ev, filePath: string) => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !existsSync(filePath)) return false;
  shell.showItemInFolder(path.resolve(filePath));
  return true;
});

/** Opens folders only: anything else handed to the system could start a program. */
handleFromApp('morpho:open-path', async (_ev, targetPath: string) => {
  if (typeof targetPath !== 'string' || !isPlainFolderName(targetPath)) return false;
  const folder = path.resolve(targetPath);
  if ([defaultOutputDir, ...(watchManager?.outputFolders() ?? [])].includes(folder)) {
    await fs.mkdir(folder, { recursive: true }).catch(() => {}); // nothing has been converted yet
  }
  const isFolder = await fs.stat(folder).then((st) => st.isDirectory(), () => false);
  // The trailing separator keeps Windows from preferring a "folder.exe" next to the folder
  return isFolder && (await shell.openPath(folder.endsWith(path.sep) ? folder : folder + path.sep)) === '';
});

handleFromApp('morpho:save-as', async (_ev, jobId: string, suggestedName: string) => {
  if (!mainWindow || !internalApiUrl) return null;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: say('另存为', 'Save as'),
    defaultPath: path.join(defaultOutputDir, suggestedName),
  });
  if (res.canceled || !res.filePath) return null;

  const infoResp = await fetch(`${internalApiUrl}/api/output-path/${encodeURIComponent(jobId)}`, {
    headers: internalAuthToken ? { 'X-Morpho-Token': internalAuthToken } : undefined,
  });
  if (!infoResp.ok) return null;
  const info = (await infoResp.json()) as { filePath: string };
  await fs.copyFile(info.filePath, res.filePath);
  return res.filePath;
});

listenToApp('morpho:set-language', (_ev, next: unknown) => {
  if ((next !== 'zh' && next !== 'en') || next === language) return;
  language = next;
  refreshTrayMenu();
});

handleFromApp('morpho:background-get-settings', () => readBackgroundSettings());

handleFromApp('morpho:background-update-settings', async (_ev, patch: Partial<BackgroundSettings>) => {
  if (typeof patch?.keepWatching === 'boolean') {
    keepWatchingInBackground = patch.keepWatching;
    await saveBackgroundSettings();
  }
  if (typeof patch?.openAtLogin === 'boolean' && readBackgroundSettings().canOpenAtLogin) {
    app.setLoginItemSettings({ ...loginItemQuery(), openAtLogin: patch.openAtLogin });
  }
  return readBackgroundSettings();
});

// ==================== Explorer Quick-Convert IPC Handlers ====================

handleFromApp('morpho:quick-get-settings', () => ({ ...quickSettings }));

handleFromApp('morpho:quick-update-settings', async (_ev, patch: Partial<QuickConvertSettings>) => {
  if (typeof patch.enabled === 'boolean') quickSettings.enabled = patch.enabled;
  if (typeof patch.shortcut === 'string' && patch.shortcut.trim()) {
    quickSettings.shortcut = patch.shortcut.trim();
  }
  if (patch.holdMode === 'smart' || patch.holdMode === 'hold' || patch.holdMode === 'toggle') {
    quickSettings.holdMode = patch.holdMode;
  }
  registerQuickShortcut();
  refreshTrayMenu();
  await saveQuickSettings();
  return { ...quickSettings };
});

async function triggerPreviewQuickOverlay(customPaths?: string[]): Promise<boolean> {
  if (!internalApiUrl) return false;
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    await createOverlayWindow();
  }

  let targetPaths = Array.isArray(customPaths) ? customPaths.filter((p) => p && existsSync(p)) : [];
  if (targetPaths.length === 0) {
    await fs.mkdir(defaultOutputDir, { recursive: true }).catch(() => {});
    const demoPath = path.join(defaultOutputDir, 'Morpho-快捷转盘演示.md');
    if (!existsSync(demoPath)) {
      await fs.writeFile(
        demoPath,
        '# Morpho 资源管理器快捷转盘演示\n\n点击任意目标格式，转换结果会直接保存在同一文件夹下。\n',
        'utf-8'
      );
    }
    targetPaths = [demoPath];
  }

  let cx = screen.getCursorScreenPoint().x;
  let cy = screen.getCursorScreenPoint().y;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    const b = mainWindow.getBounds();
    cx = Math.round(b.x + b.width / 2);
    cy = Math.round(b.y + b.height / 2);
  }
  const display = screen.getDisplayNearestPoint({ x: cx, y: cy });
  const wa = display.workArea;
  const winX = Math.max(wa.x, Math.min(wa.x + wa.width - OVERLAY_SIZE, Math.round(cx - OVERLAY_SIZE / 2)));
  const winY = Math.max(wa.y, Math.min(wa.y + wa.height - OVERLAY_SIZE, Math.round(cy - OVERLAY_SIZE / 2)));
  const anchorLocal = { x: Math.round(OVERLAY_SIZE / 2), y: Math.round(OVERLAY_SIZE / 2) };

  const sessionId = ++overlaySessionId;
  const payload = await buildPayloadFromPaths(
    targetPaths,
    path.dirname(targetPaths[0]),
    'explorer',
    anchorLocal,
    sessionId
  );

  presentOverlay(payload, { winX, winY }, false);
  return true;
}

handleFromApp('morpho:quick-test-overlay', async (_ev, customPaths?: string[]) => {
  return triggerPreviewQuickOverlay(customPaths);
});

listenToApp('morpho:quick-overlay-ready', () => {
  overlayRendererReady = true;
  if (pendingOverlayPayload && overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('morpho:quick-overlay-data', pendingOverlayPayload);
    pendingOverlayPayload = null;
  }
});

listenToApp('morpho:quick-overlay-dismiss', () => {
  hideOverlay();
});

listenToApp('morpho:quick-overlay-lock', (_ev, locked: boolean) => {
  overlayLocked = Boolean(locked);
  if (overlayLocked) {
    stopKeyHoldWatcher();
  }
});

listenToApp('morpho:quick-overlay-open-in-main', (_ev, paths: string[]) => {
  hideOverlay();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (Array.isArray(paths) && paths.length > 0) {
      mainWindow.webContents.send('morpho:load-native-paths', paths);
    }
  }
});

listenToApp('morpho:quick-overlay-converted', (_ev, data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('morpho:quick-converted', data);
  }
});

// ==================== App Lifecycle ====================

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    logStartup('second-instance activated; focusing existing window');
    showAndFocusMainWindow();
  });

  app.whenReady()
    .then(async () => {
      language = app.getPreferredSystemLanguages()[0]?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
      logStartup(`app ready (v${app.getVersion()}, exec=${process.execPath}, root=${resolveProjectRoot()})`);
      await fs.mkdir(defaultOutputDir, { recursive: true }).catch(() => {});
      await loadQuickSettings();
      await loadBackgroundSettings();
      await createMainWindow();
      registerQuickShortcut();
      createAppTray();
      if (!appTray) showAndFocusMainWindow(); // a hidden start without a tray icon would be unreachable

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createMainWindow().catch((err) => {
            console.error('[Morpho Main] Failed to recreate window:', err);
          });
        }
      });
    })
    .catch((err) => {
      const detail = err instanceof Error ? err.stack || err.message : String(err);
      logStartup(`FATAL startup error: ${detail}`);
      console.error('[Morpho Main] Fatal startup error:', err);
      if (!process.env.MORPHO_SMOKE_PING_FILE) {
        try {
          dialog.showErrorBox(
            say('Morpho 没能启动', 'Morpho could not start'),
            `${err instanceof Error ? err.message : String(err)}\n\n${say('日志在这里：', 'The log is here: ')}${startupLogPath()}`
          );
        } catch {
          // Ignore dialog error if Electron GUI is unavailable
        }
      }
      app.exit(1);
    });
}

app.on('before-quit', () => {
  isQuitting = true;
});

/** Lets the engine save its state and remove temporary files; a hanging step must not keep the app from quitting. */
async function shutDownEngine(): Promise<void> {
  const close = serverClose;
  serverClose = null;
  if (close) await Promise.race([close().catch(() => {}), new Promise((done) => setTimeout(done, 3000))]);
}

app.on('will-quit', (event) => {
  stopKeyHoldWatcher();
  globalShortcut.unregisterAll();
  destroyAppTray();
  explorerBridge.dispose();
  if (serverClose) {
    event.preventDefault();
    // Shutting down can finish before Electron has noted that this quit was held back, and it ignores a quit until then
    void shutDownEngine().then(() => setTimeout(() => app.quit(), 0));
  }
});

app.on('window-all-closed', async () => {
  stopKeyHoldWatcher();
  globalShortcut.unregisterAll();
  destroyAppTray();
  explorerBridge.dispose();
  await shutDownEngine();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
