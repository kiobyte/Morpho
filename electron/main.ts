import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, screen, session, shell, Tray } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  BackgroundSettings,
  QuickConvertSettings,
  QuickGroup,
  QuickInspectFile,
  QuickPlace,
  QuickOverlayPayload,
  QuickUserPreset,
} from './quickTypes';
import { printDocument } from './documentPrinter';
import {
  WindowsExplorerBridge,
  acceleratorToVKeys,
  isOfficeProgram,
} from './explorerBridge';
import { probeProfile } from './profile';
import { clearExpiredSelections, filesToOpen } from './explorerMenu';
import { setMenu, storeMenu, type Menu as ExplorerMenu } from './menuSettings';
import { startupTask } from './startupTask';
import { isAppPage, isPlainFolderName, isTrustedCaller } from './trust';
import { placeWheel, type Box } from './wheelPlacement';
import { leastSize, placeWindow, readWindowState, type WindowState } from './windowPlacement';

// File Explorer starts the installed version in the folder of the file that was clicked. Staying there would keep a USB stick from
// being ejected, and Windows would also look in it for the programs that Mutabo starts by name
if (app.isPackaged) {
  try {
    process.chdir(path.dirname(process.execPath));
  } catch {
    // Everything else works from there as well
  }
}

// Ensure local engine traffic never routes through system HTTP proxies / VPNs
app.commandLine.appendSwitch('proxy-bypass-list', '127.0.0.1;localhost;<local>');
if (process.platform === 'win32' && !process.windowsStore) {
  // The same as appId in package.json. Both stay as they were before the app got its new name: this is how the installer finds
  // the version to replace, and Windows the entry that opens the app at login. The version from the Store has an id of its own
  app.setAppUserModelId('com.morpho.desktop');
}

// The app goes online only when asked to. The spell checker fetches its word lists as soon as there is a session, even when it is
// switched off; without a language there is nothing to fetch
app.on('session-created', (created) => {
  created.setSpellCheckerLanguages([]);
  created.setSpellCheckerEnabled(false);
});

const QUICK_SETTINGS_FILE = 'quick-settings.json';
const BACKGROUND_SETTINGS_FILE = 'background-settings.json';
const WINDOW_SETTINGS_FILE = 'window-settings.json';

/**
 * Theme, language, history and more are kept by the page, and belong to its address. With another port on every start they
 * would be forgotten each time. Below the range Windows hands out by itself.
 */
const ENGINE_PORT = 38471;
/** Where the page comes from while working on it, see `pnpm dev`. A finished program only shows its own. */
const DEV_URL = app.isPackaged ? undefined : process.env.MUTABO_DEV_URL;
const PROJECT_PAGES = 'https://github.com/kiobyte/Mutabo/';

/**
 * Settings, presets and the startup log are kept in a folder named after the app. It moves along when the app gets another
 * name: up to 2.2.0 it was Morpho, and up to 2.0.1 the folder had the name of the package. While an older version is still
 * running, its folder stays where it is.
 */
function settleDataFolder(): void {
  const named = (name: string) => path.join(app.getPath('appData'), name);
  const folder = named('Mutabo');
  const old = ['Morpho', 'morpho-converter-factory'].map(named).find((dir) => existsSync(dir));
  if (old && !existsSync(folder)) {
    try {
      renameSync(old, folder);
    } catch {
      app.setPath('userData', old);
      return;
    }
    for (const name of [QUICK_SETTINGS_FILE, BACKGROUND_SETTINGS_FILE]) {
      const before = path.join(folder, `morpho-${name}`);
      if (existsSync(before)) renameSync(before, path.join(folder, name));
    }
    for (const name of ['morpho-runtime-tmp', 'morpho-startup.log']) rmSync(path.join(folder, name), { recursive: true, force: true });
  }
  app.setPath('userData', folder);
}
settleDataFolder();

/** Follows the language chosen in the window; until that is known, the language of the system. */
let language: 'zh' | 'en' = 'en';
const say = (zh: string, en: string): string => (language === 'zh' ? zh : en);

type Placement = ReturnType<typeof placeWheel>;
/** Asks Windows where the documents are: they may have been moved to OneDrive or another drive. */
function documentsFolder(): string {
  try {
    return app.getPath('documents');
  } catch {
    return path.join(os.homedir(), 'Documents');
  }
}
const defaultOutputDir = path.join(documentsFolder(), 'Mutabo Output');

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let appTray: Tray | null = null;
let overlayRendererReady = false;
let pendingOverlayPayload: QuickOverlayPayload | null = null;

let serverClose: (() => Promise<void>) | null = null;
let runningJobs: { readonly size: number } | null = null;
let watchManager: { hasEnabledRules: () => boolean; outputFolders: () => string[] } | null = null;
let internalApiUrl = '';
let internalAuthToken = '';
let baseLoadUrl = '';

const explorerBridge = new WindowsExplorerBridge();

let quickSettings: QuickConvertSettings = {
  enabled: false,
  shortcut: 'Alt+Q',
  holdMode: 'smart',
  registered: false,
};

let overlayVisible = false;
/** Something has been picked: from here on letting go of the keys must not close it. */
let overlayKept = false;
/** Files are being converted from it. That goes on after it has been closed, as long as its window is there. */
let overlayWorks = false;
let overlayOpenedAt = 0;
let overlaySessionId = 0;
/** The keys have been let go since it appeared, so pressing them again is meant to close it. */
let overlayReleased = false;
/** The shortcut has just closed the wheel. Keys that stay down repeat it, and that must not open the wheel again. */
let shortcutSpent = false;
let hideTimer: NodeJS.Timeout | null = null;
let triggeringQuick = false;
let keyPollTimer: NodeJS.Timeout | null = null;
let releaseGraceTimer: NodeJS.Timeout | null = null;

// Preserve native ESM dynamic import() when compiled to CommonJS
const nativeImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<{
  startMutaboServer: (opts: {
    projectRoot: string;
    port: number;
    anyPortIfTaken: boolean;
    serveDist: boolean;
    authToken?: string;
    managedBinDir?: string;
    userDataDir?: string;
    defaultOutputDir?: string;
    printDocument?: typeof printDocument;
    fetchOnline?: (url: string, init: RequestInit) => Promise<Response>;
  }) => Promise<{
    url: string;
    port: number;
    close: () => Promise<void>;
    watchManager: { hasEnabledRules: () => boolean; outputFolders: () => string[] };
    manager: { activeJobs: { readonly size: number } };
  }>;
}>;

/** Login items start Mutabo with this flag: only the tray icon shows up. */
const HIDDEN_START_FLAG = '--hidden';
let isQuitting = false;
/** Windows is shutting down, which must not wait for an answer. */
let isSessionEnding = false;
let keepsInBackground = true;
let explainedBackgroundMode = false;
let wantsExplorerMenu = true;

function toUnpackedPath(p: string): string {
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

const startupLogPath = () => path.join(app.getPath('userData'), 'startup.log');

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

/** Files that Mutabo was started with, one list for each start. The page gets them once it is there. */
let filesToAdd: string[][] = [];
let pageTakesFiles = false;
/** Started without a window at login, and nobody has asked for it since. */
let staysHidden = process.argv.includes(HIDDEN_START_FLAG);
let addTimer: NodeJS.Timeout | undefined;

function handOverFiles(): void {
  if (!pageTakesFiles || filesToAdd.length === 0 || !mainWindow || mainWindow.isDestroyed()) return;
  const files = filesToAdd.flat();
  // Windows does not start them in any order
  if (filesToAdd.length > 1) files.sort(new Intl.Collator(undefined, { numeric: true }).compare);
  filesToAdd = [];
  showAndFocusMainWindow(); // it may have been started without one at login
  mainWindow.webContents.send('mutabo:load-native-paths', files);
}

/** The installed version is started once for each file that was selected, so this waits until no more are coming. */
function addFilesTogether(files: string[]): void {
  if (files.length === 0) return;
  filesToAdd.push(files);
  clearTimeout(addTimer);
  addTimer = setTimeout(handOverFiles, 300);
}

function refreshTrayMenu(): void {
  if (!appTray || appTray.isDestroyed()) return;
  const shortcut = quickSettings.enabled ? quickSettings.shortcut : null;
  appTray.setToolTip(shortcut ? say(`Mutabo，按 ${shortcut} 打开快转盘`, `Mutabo, ${shortcut} opens the quick wheel`) : 'Mutabo');
  const menu = Menu.buildFromTemplate([
    {
      label: say('打开 Mutabo', 'Open Mutabo'),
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
      label: say('退出 Mutabo', 'Quit Mutabo'),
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
    console.warn('[Mutabo] Failed to create system tray:', err);
  }
}

function destroyAppTray(): void {
  if (appTray && !appTray.isDestroyed()) {
    appTray.destroy();
  }
  appTray = null;
}

function getQuickSettingsPath(): string {
  return path.join(app.getPath('userData'), QUICK_SETTINGS_FILE);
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
  } catch (error) {
    quickSettings.enabled = false;
    logStartup(`Cannot read quick wheel settings: ${(error as Error).message}`);
    dialog.showErrorBox('Mutabo', say('快转盘设置无法读取，快捷键已停用。', 'Could not read quick wheel settings. The shortcut is disabled.'));
  }
}

async function writeSettings(file: string, value: object): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function getBackgroundSettingsPath(): string {
  return path.join(app.getPath('userData'), BACKGROUND_SETTINGS_FILE);
}

async function loadBackgroundSettings(): Promise<void> {
  try {
    const raw = JSON.parse(await fs.readFile(getBackgroundSettingsPath(), 'utf-8')) as Record<string, unknown>;
    if (typeof raw.keepWatching === 'boolean') keepsInBackground = raw.keepWatching;
    explainedBackgroundMode = raw.explained === true;
    if (typeof raw.explorerMenu === 'boolean') wantsExplorerMenu = raw.explorerMenu;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      wantsExplorerMenu = false;
      logStartup(`Cannot read background settings: ${(err as Error).message}`);
    }
  }
}

async function saveBackgroundSettings(explorerMenu = wantsExplorerMenu, keepWatching = keepsInBackground): Promise<void> {
  await writeSettings(getBackgroundSettingsPath(), { keepWatching, explained: explainedBackgroundMode, explorerMenu });
}

/** The portable build unpacks to a temporary folder, so login has to start the original .exe. */
function loginItemQuery(): { path: string; args: string[] } {
  return { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: [HIDDEN_START_FLAG] };
}

/** Opening at login was set up for Morpho.exe, which an update has replaced with Mutabo.exe. */
function renewLoginItem(): void {
  if (!app.isPackaged || process.platform !== 'win32' || process.windowsStore) return;
  const before = { ...loginItemQuery(), path: path.join(path.dirname(process.execPath), 'Morpho.exe') };
  if (app.getLoginItemSettings(before).openAtLogin) app.setLoginItemSettings({ ...loginItemQuery(), openAtLogin: true });
}

const startupTaskProgram = () => path.join(toUnpackedPath(__dirname), 'startup-task.exe');

/** Other copies may be deleted or moved at any time, and would leave an entry behind that does nothing. */
const wasInstalled = () => app.isPackaged && process.platform === 'win32' && existsSync(path.join(path.dirname(process.execPath), 'Uninstall Mutabo.exe'));

async function explorerMenuControl(): Promise<ExplorerMenu | undefined> {
  if (process.windowsStore) return storeMenu(path.join(app.getPath('userData'), 'no-explorer-menu'));
  if (!wasInstalled()) return undefined;
  const { addToMenu, isInMenu, removeFromMenu } = await import('./installedMenu');
  return {
    read: isInMenu,
    write: (enabled) => enabled ? addToMenu(process.execPath, say('用 Mutabo 转换', 'Convert with Mutabo')) : removeFromMenu(),
  };
}

let explorerMenuChange: Promise<void> = Promise.resolve();
function changeExplorerMenu(desired?: boolean): Promise<void> {
  const apply = async () => {
    const menu = await explorerMenuControl();
    if (!menu) return;
    const enabled = desired ?? wantsExplorerMenu;
    const before = await menu.read();
    if (enabled || before !== enabled) await setMenu(menu, enabled);
    if (desired !== undefined) {
      try {
        await saveBackgroundSettings(enabled);
        wantsExplorerMenu = enabled;
      } catch (error) {
        if (before !== enabled) await setMenu(menu, before);
        throw error;
      }
    }
  };
  explorerMenuChange = explorerMenuChange.then(apply, apply);
  return explorerMenuChange;
}

async function readBackgroundSettings(change?: 'on' | 'off'): Promise<BackgroundSettings> {
  const explorerMenu = await (await explorerMenuControl())?.read();
  if (process.windowsStore) {
    const task = await startupTask(startupTaskProgram(), change ?? 'read');
    return { explorerMenu, keepWatching: keepsInBackground, canOpenAtLogin: true, openAtLogin: task.on, loginLocked: task.locked };
  }
  const canOpenAtLogin = app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin');
  if (change && canOpenAtLogin) app.setLoginItemSettings({ ...loginItemQuery(), openAtLogin: change === 'on' });
  const openAtLogin = canOpenAtLogin && app.getLoginItemSettings(loginItemQuery()).openAtLogin;
  if (change && (!canOpenAtLogin || openAtLogin !== (change === 'on'))) throw new Error('Could not apply login item setting');
  return {
    explorerMenu,
    keepWatching: keepsInBackground,
    canOpenAtLogin,
    openAtLogin,
  };
}

/** Closing the window must not silently end folder watching and the quick wheel; quitting stays available from the tray. */
function shouldStayInTray(): boolean {
  if (isQuitting || !keepsInBackground || !appTray || appTray.isDestroyed()) return false;
  const hasWheel = process.platform === 'win32' && quickSettings.enabled && quickSettings.registered === true;
  return hasWheel || watchManager?.hasEnabledRules() === true;
}

function hideToTray(): void {
  hideOverlay();
  mainWindow?.hide();
  logStartup('main window hidden to tray');
  if (explainedBackgroundMode || !Notification.isSupported()) return;
  explainedBackgroundMode = true;
  void saveBackgroundSettings().catch((error) => logStartup(`Background settings: ${error.message}`));
  const { enabled, registered, shortcut } = quickSettings;
  new Notification({
    title: watchManager?.hasEnabledRules()
      ? say('Mutabo 还在监控文件夹', 'Mutabo keeps watching your folders')
      : enabled && registered
        ? say(`按 ${shortcut} 仍然可以打开快转盘`, `${shortcut} still opens the quick wheel`)
        : say('Mutabo 还在后台', 'Mutabo is still there'),
    body: say('点托盘图标可以重新打开。要完全退出，右键点它，选“退出 Mutabo”。', 'Click the tray icon to open it again. To quit for good, right-click it and choose “Quit Mutabo”.'),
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

/** `cancelled`: with Esc or the shortcut, which also ends a conversion that is under way. */
function hideOverlay(cancelled = false): void {
  if (!overlayVisible) return; // the keys may still be watched for something else
  stopKeyHoldWatcher();
  overlayVisible = false;
  pendingOverlayPayload = null;
  globalShortcut.unregister('Escape');
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  // Nothing left to click on while it shrinks away. An empty window also means that the old wheel cannot flash up next time
  overlayWindow.setIgnoreMouseEvents(true);
  overlayWindow.webContents.send('mutabo:quick-overlay-data', null, cancelled);
  hideTimer = setTimeout(() => {
    if (overlayVisible || !overlayWindow || overlayWindow.isDestroyed()) return;
    overlayWindow.hide();
    if (!quickSettings.enabled) readyWheel(); // it was only shown as a preview
  }, 150);
}

const VK_ESCAPE = 0x1b;

/** Calls back once the keys of the shortcut are up. */
function onShortcutReleased(then: () => void): void {
  stopKeyHoldWatcher();
  const vkeys = acceleratorToVKeys(quickSettings.shortcut);
  let polling = false;
  const timer = setInterval(async () => {
    if (polling) return;
    polling = true;
    const { ok, down, error } = await explorerBridge.getKeysState([...vkeys, VK_ESCAPE]);
    polling = false;
    if (keyPollTimer !== timer) return;
    if (!ok) {
      stopKeyHoldWatcher();
      logStartup(`Quick wheel key check failed: ${error}`);
      shortcutSpent = false;
      if (overlayVisible) pinOverlay(); // leave the decision to an explicit click
      else if (quickSettings.enabled) registerQuickShortcut();
      return;
    }
    // With Alt still held it is Alt+Esc, which never arrives as Esc
    if (overlayVisible && down.includes(VK_ESCAPE)) return hideOverlay(true);
    if (vkeys.some((key) => down.includes(key))) return;
    stopKeyHoldWatcher();
    then();
  }, 35);
  keyPollTimer = timer;
}

/** From here on the wheel stays without the keys. It takes the focus now, so that clicking anywhere else closes it. */
function pinOverlay(): void {
  overlayReleased = true;
  if (overlayVisible && overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.focus();
}

/** Letting go closes the wheel if the keys were held for a while; after a short press it stays. */
function followShortcutKeys(closesOnRelease: boolean): void {
  const { holdMode } = quickSettings;
  onShortcutReleased(() => {
    const held = holdMode === 'hold' || (holdMode === 'smart' && Date.now() - overlayOpenedAt >= 340);
    if (!closesOnRelease || !held) return pinOverlay();
    // A click at the same moment still counts
    releaseGraceTimer = setTimeout(() => (overlayKept ? pinOverlay() : hideOverlay()), 95);
  });
}

/** Around the selected files if it is known where they are, otherwise at the pointer. */
function placeOverlay(rects: number[], pointer = screen.getCursorScreenPoint()): Placement {
  const files: Box[] = [];
  for (let i = 0; i + 3 < rects.length; i += 4) {
    const [left, top, width, height] = rects.slice(i, i + 4);
    const from = screen.screenToDipPoint({ x: Math.round(left), y: Math.round(top) });
    const to = screen.screenToDipPoint({ x: Math.round(left + width), y: Math.round(top + height) });
    files.push({ x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y });
  }
  const { workArea } = files.length > 0 ? screen.getDisplayMatching(files[0]) : screen.getDisplayNearestPoint(pointer);
  return placeWheel(files, pointer, workArea);
}

function presentOverlay(
  payload: QuickOverlayPayload,
  { window: bounds }: Placement,
  closesOnRelease: boolean,
  preview = false
): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;

  if (hideTimer) clearTimeout(hideTimer);
  overlayVisible = true;
  overlayKept = false;
  overlayReleased = false;
  shortcutSpent = false;
  overlayOpenedAt = Date.now();

  overlayWindow.setBounds(bounds);

  if (overlayRendererReady) {
    overlayWindow.webContents.send('mutabo:quick-overlay-data', payload);
  } else {
    pendingOverlayPayload = payload;
  }

  // Show above Explorer without ripping away Explorer's active selection highlight
  overlayWindow.setIgnoreMouseEvents(false);
  overlayWindow.showInactive();
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');

  if (preview) return pinOverlay();
  // The window has no focus yet, so Esc would go to Explorer
  if (!globalShortcut.isRegistered('Escape')) globalShortcut.register('Escape', () => hideOverlay(true));
  followShortcutKeys(closesOnRelease);
}

const NOTHING = { files: [], together: null, apart: [], unusable: 0 };

async function buildPayloadFromPaths(
  paths: string[],
  folderPath: string,
  source: 'explorer' | 'desktop' | 'none',
  place: QuickPlace,
  sessionId: number
): Promise<QuickOverlayPayload> {
  const base = {
    sessionId,
    source,
    folderPath,
    shortcut: quickSettings.shortcut,
    holdMode: quickSettings.holdMode,
    place,
  };

  const resp = await fetch(`${internalApiUrl}/api/quick-inspect`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(internalAuthToken ? { 'X-Mutabo-Token': internalAuthToken } : {}),
    },
    body: JSON.stringify({ paths }),
  });

  if (!resp.ok) {
    const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
    return {
      ...base,
      status: 'error',
      messageZh: errBody.error || '这些文件读不了',
      ...NOTHING,
    };
  }

  const data = (await resp.json()) as {
    files: QuickInspectFile[];
    skipped: unknown[];
    folderPath: string;
    together: QuickGroup | null;
    apart: QuickGroup[];
    matchingPresets?: QuickUserPreset[];
  };

  if (data.apart.length === 0) {
    return {
      ...base,
      ...NOTHING,
      status: 'incompatible',
      messageZh: '这种文件还转不了',
      messageEn: 'This kind of file cannot be converted yet',
      folderPath: data.folderPath || folderPath,
      files: data.files,
    };
  }

  return {
    ...base,
    status: 'ready',
    folderPath: data.folderPath || folderPath,
    files: data.files,
    together: data.together,
    apart: data.apart,
    matchingPresets: Array.isArray(data.matchingPresets) ? data.matchingPresets : [],
    unusable: data.skipped.length + data.files.length - data.apart.reduce((sum, group) => sum + group.uploadIds.length, 0),
  };
}

async function handleQuickShortcutTriggered(): Promise<void> {
  if (!quickSettings.enabled || !internalApiUrl) return;

  // Pressing the shortcut again closes it, however it was opened
  if (overlayVisible) {
    if (!overlayReleased) return;
    hideOverlay(true);
    shortcutSpent = true;
    onShortcutReleased(() => {
      shortcutSpent = false;
    });
    return;
  }

  if (triggeringQuick || shortcutSpent) return;
  triggeringQuick = true;

  try {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      await createOverlayWindow();
    }

    const inspected = await explorerBridge.inspectSelection();
    if (!quickSettings.enabled) return;
    const placement = placeOverlay(inspected.rects);
    const sessionId = ++overlaySessionId;

    const base = {
      sessionId,
      source: inspected.source,
      folderPath: inspected.folderPath || '',
      shortcut: quickSettings.shortcut,
      holdMode: quickSettings.holdMode,
      place: placement.place,
    };

    if (!inspected.ok) {
      const [messageZh, messageEn] =
        inspected.trouble === 'starting'
          ? ['快转盘还在准备，过几秒再按一次', 'The quick wheel is still getting ready. Try again in a few seconds']
          : inspected.trouble === 'blocked'
            ? ['这台电脑不让 Mutabo 看选中了哪些文件，请把文件拖进 Mutabo 的窗口', 'This computer does not let Mutabo see which files are selected. Drag them into the Mutabo window instead']
            : ['没读到选中的文件，再按一次试试', 'The selected files could not be read. Try again'];
      logStartup(`quick wheel: ${inspected.error}`);
      presentOverlay({ ...base, status: 'error', messageZh, messageEn, ...NOTHING }, placement, false);
      return;
    }

    if (inspected.source === 'none' && isOfficeProgram(inspected.program)) return await passShortcutOn();

    if (inspected.source === 'none') {
      presentOverlay(
        {
          ...base,
          status: 'not_explorer',
          messageZh: '先在文件夹或桌面上选中文件',
          messageEn: 'Select files in a folder or on the desktop first',
          ...NOTHING,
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
          ...NOTHING,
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
          ...NOTHING,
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
      placement.place,
      sessionId
    );
    if (!quickSettings.enabled || sessionId !== overlaySessionId) return;
    presentOverlay(payload, placement, payload.status === 'ready');
  } catch (err) {
    console.error('[Mutabo QuickConvert] trigger error:', err);
  } finally {
    triggeringQuick = false;
  }
}

/** There are no files to select in Word, so there the shortcut does what it does without Mutabo. */
async function passShortcutOn(): Promise<void> {
  globalShortcut.unregister(quickSettings.shortcut);
  try {
    await explorerBridge.typeKeys(acceleratorToVKeys(quickSettings.shortcut));
  } catch (error) {
    logStartup(`Could not hand the shortcut back: ${(error as Error).message}`);
  }
  if (!quickSettings.enabled) return;
  // Held keys repeat, and would come back here
  onShortcutReleased(() => void registerQuickShortcut());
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
  } catch (error) {
    logStartup(`Quick wheel shortcut registration failed: ${(error as Error).message}`);
    quickSettings.registered = false;
    return false;
  }
}

async function bootLocalEngine(): Promise<{ url: string; port: number }> {
  const projectRoot = resolveProjectRoot();
  const isDev = Boolean(DEV_URL);
  const serverModulePath = path.join(projectRoot, 'dist-server', 'server', 'createApp.js');
  const mod = await nativeImport(pathToFileURL(serverModulePath).href);
  internalAuthToken = crypto.randomBytes(24).toString('hex');
  const handle = await mod.startMutaboServer({
    projectRoot,
    port: isDev ? 3847 : ENGINE_PORT,
    anyPortIfTaken: !isDev,
    serveDist: !isDev,
    authToken: internalAuthToken,
    managedBinDir: path.join(app.getPath('userData'), 'bin'),
    userDataDir: app.getPath('userData'),
    defaultOutputDir,
    printDocument,
    fetchOnline: (url: string, init: RequestInit) => net.fetch(url, init),
  });
  serverClose = handle.close;
  watchManager = handle.watchManager;
  runningJobs = handle.manager.activeJobs;
  internalApiUrl = handle.url;
  // Another program has the port. The page stays at its address all the same, where its history and settings are kept
  const movedFrom = !isDev && handle.port !== ENGINE_PORT ? `http://127.0.0.1:${ENGINE_PORT}` : undefined;
  if (movedFrom) answerInPlaceOf(movedFrom, handle.url);

  // Automatically inject the per-session local engine token for Electron renderer requests (fetch/SSE/img/audio/iframe)
  const localOrigins = [
    `http://127.0.0.1:${handle.port}/*`,
    `http://localhost:${handle.port}/*`,
    ...(isDev ? ['http://127.0.0.1:5173/*', 'http://localhost:5173/*'] : []),
  ];
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: localOrigins },
    (details, callback) => {
      details.requestHeaders['X-Mutabo-Token'] = internalAuthToken;
      callback({ requestHeaders: details.requestHeaders });
    }
  );

  return { url: movedFrom ?? handle.url, port: handle.port };
}

/** What the page asks for at `address` is fetched from the engine. Nothing goes to the program that listens there. */
function answerInPlaceOf(address: string, engineUrl: string): void {
  session.defaultSession.protocol.handle('http', (request) => {
    const to = request.url.startsWith(`${address}/`) ? engineUrl + request.url.slice(address.length) : request.url;
    const headers = new Headers(request.headers);
    if (to !== request.url) {
      headers.set('X-Mutabo-Token', internalAuthToken);
      if (headers.get('origin') === address) headers.set('origin', engineUrl);
    }
    const { method, body, signal } = request;
    return net.fetch(to, { method, headers, signal, bypassCustomProtocolHandlers: true, ...(body ? { body, duplex: 'half' } : {}) } as RequestInit);
  });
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
    width: 640,
    height: 640,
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
      // Otherwise it stands still while hidden, and comes back with what was shrinking away the last time
      backgroundThrottling: false,
      // The main window may be zoomed, and pages of one address share that. The wheel has its place among the pixels of the screen
      zoomMode: 'isolated',
    },
  });

  overlayWindow.on('blur', () => {
    // Clicking somewhere else puts it away. What has been started goes on
    if (overlayVisible && Date.now() - overlayOpenedAt > 300) {
      hideOverlay();
    }
  });

  overlayWindow.on('closed', () => {
    overlayWindow = null;
    overlayRendererReady = false;
    overlayWorks = false;
  });

  // The next press of the shortcut makes a new one
  const wheel = overlayWindow;
  wheel.webContents.on('render-process-gone', (_ev, details) => {
    logStartup(`quick wheel: render-process-gone reason=${details.reason} exitCode=${details.exitCode}`);
    hideOverlay();
    setImmediate(() => wheel.destroy());
  });

  keepOnAppPages(overlayWindow);

  const sep = baseLoadUrl.includes('?') ? '&' : '?';
  await overlayWindow.loadURL(`${baseLoadUrl}${sep}mode=quick-overlay`);
}

let windowState: WindowState = {};
let mainWindowShown = false;
const windowSettingsPath = () => path.join(app.getPath('userData'), WINDOW_SETTINGS_FILE);

async function loadWindowState(): Promise<void> {
  const saved = await fs.readFile(windowSettingsPath(), 'utf-8').catch(() => null);
  windowState = readWindowState(saved);
  // Up to 2.3.0, previews of the user's files were kept in the cache of the browser. This runs once, as the file exists from then on
  if (saved === null) {
    await session.defaultSession.clearCache().catch(() => {});
    await fs.writeFile(windowSettingsPath(), '{}', 'utf-8').catch(() => {});
  }
}

/** Right away, as the app may be about to end. */
function saveWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // One that stayed hidden since it started is not maximized yet
  const maximized = mainWindowShown ? mainWindow.isMaximized() : windowState.maximized;
  windowState = { ...mainWindow.getNormalBounds(), maximized, zoom: wantedZoom };
  try {
    writeFileSync(windowSettingsPath(), JSON.stringify(windowState), 'utf-8');
  } catch {
    // It opens in its usual place then
  }
}

/** When the page has stopped by itself, to tell a single mishap from a page that does not run on this computer. */
let pageStops: number[] = [];
const MANY_STOPS_MS = 5 * 60_000;

/** Without its page the window stays empty, and opening Mutabo again would only bring the empty window back. */
async function openPageAgain(reason: string): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const now = Date.now();
  pageStops = [...pageStops.filter((at) => now - at < MANY_STOPS_MS), now];
  if (pageStops.length > 2) {
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: say('Mutabo 的窗口一再意外关闭', 'The Mutabo window keeps stopping'),
      detail: say(
        `原因：${reason}。\n更新显卡驱动或重启电脑，往往就好了。日志在这里：${startupLogPath()}`,
        `Reason: ${reason}.\nUpdating the graphics driver or restarting the computer often helps. The log is here: ${startupLogPath()}`
      ),
      buttons: [say('再打开一次', 'Open it again'), say('退出 Mutabo', 'Quit Mutabo')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 1) {
      isQuitting = true;
      return app.quit();
    }
    pageStops = [];
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    await mainWindow.loadURL(baseLoadUrl);
  } catch (err) {
    return logStartup(`the page did not open again: ${err instanceof Error ? err.message : String(err)}`);
  }
  logStartup('the page is open again');
  if (pageStops.length === 0 || !mainWindow.isVisible()) return;
  void dialog.showMessageBox(mainWindow, {
    type: 'info',
    message: say('Mutabo 的窗口刚才意外关闭，已经重新打开', 'The Mutabo window stopped unexpectedly and has been opened again'),
    detail: say('已经转好的文件都还在。没转完的请重新添加。', 'Files that were done are still there. Please add the others again.'),
    noLink: true,
  });
}

async function createMainWindow() {
  logStartup('bootLocalEngine() starting');
  const engine = await bootLocalEngine();
  logStartup(`bootLocalEngine() ready at ${engine.url}`);
  baseLoadUrl = DEV_URL || engine.url;

  const appIconPath = resolveAppIconPath();
  const areas = screen.getAllDisplays().map((display) => display.workArea);
  const { bounds, maximized } = placeWindow(windowState, screen.getPrimaryDisplay().workArea, areas);
  const [minWidth, minHeight] = leastSize(areas);
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth,
    minHeight,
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

  // Maximizing also shows the window, which may start hidden
  mainWindowShown = false;
  mainWindow.once('show', () => {
    mainWindowShown = true;
    if (maximized) mainWindow?.maximize();
  });

  let revealed = staysHidden;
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

  // Only for the page itself: comparing HTML files loads pages inside of it
  mainWindow.webContents.on('did-navigate', () => (pageTakesFiles = false));
  mainWindow.webContents.on('did-change-theme-color', (_event, color) => {
    if (color && mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(color);
  });
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('mutabo:maximize-changed', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('mutabo:maximize-changed', false);
  });
  mainWindow.once('ready-to-show', () => {
    clearTimeout(revealFallbackTimer);
    revealMainWindow('ready-to-show');
  });
  // What the page is zoomed to may only be what the window has room for. When it grows, so does the page
  const fitZoom = () => wantedZoom !== undefined && zoomTo(wantedZoom);
  mainWindow.on('resize', fitZoom);
  mainWindow.webContents.once('did-finish-load', () => {
    wantedZoom = windowState.zoom ?? mainWindow?.webContents.getZoomLevel();
    fitZoom();
    clearTimeout(revealFallbackTimer);
    revealMainWindow('did-finish-load');
  });
  mainWindow.webContents.on('did-fail-load', (_ev, errorCode, errorDescription, validatedURL) => {
    logStartup(`did-fail-load code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
    clearTimeout(revealFallbackTimer);
    revealMainWindow('did-fail-load');
  });
  mainWindow.webContents.on('render-process-gone', (_ev, details) => {
    pageTakesFiles = false;
    logStartup(`render-process-gone reason=${details.reason} exitCode=${details.exitCode}`);
    // Electron is still cleaning up behind the page that is gone
    if (!isQuitting && details.reason !== 'clean-exit') setImmediate(() => void openPageAgain(`${details.reason} (${details.exitCode})`));
  });
  let mayStopJobs = false;
  const askToStopJobs = (): boolean => {
    const question: Electron.MessageBoxSyncOptions = {
      type: 'question',
      message: say('还有文件正在转换', 'Files are still being converted'),
      detail: say('现在离开的话，没转完的会停下来。已经转好的不受影响。', 'If you leave now, those that are not done yet stop. Finished ones stay.'),
      buttons: [say('继续转换', 'Keep converting'), say('停止并离开', 'Stop and leave')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    mayStopJobs = (mainWindow?.isVisible() ? dialog.showMessageBoxSync(mainWindow, question) : dialog.showMessageBoxSync(question)) === 1;
    if (!mayStopJobs) isQuitting = false;
    return mayStopJobs;
  };
  mainWindow.on('close', (ev) => {
    saveWindowState();
    if (shouldStayInTray()) {
      ev.preventDefault();
      hideToTray();
    } else if (runningJobs?.size && !isSessionEnding && !askToStopJobs()) {
      ev.preventDefault(); // the page does not know about those of the wheel and of watched folders
    }
  });
  mainWindow.on('query-session-end', () => {
    saveWindowState();
    isQuitting = true;
    isSessionEnding = true;
  });
  // The page holds on to its window while something is being converted. Preventing that lets it go
  mainWindow.webContents.on('will-prevent-unload', (ev) => {
    if (isSessionEnding || mayStopJobs || !mainWindow || askToStopJobs()) ev.preventDefault();
    mayStopJobs = false;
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

  readyWheel();
}

/** The wheel has to appear at once, so its window and its helper wait in the background. Together they take some 100 MB. */
function readyWheel(): void {
  if (!quickSettings.enabled) {
    explorerBridge.dispose();
    if (overlayWindow && !overlayWindow.isDestroyed() && !overlayVisible && !overlayWorks) overlayWindow.destroy();
    return;
  }
  void createOverlayWindow().catch((err) => logStartup(`quick wheel: no window: ${err instanceof Error ? err.message : String(err)}`));
  void explorerBridge.start().catch((err) => logStartup(`quick wheel: ${err instanceof Error ? err.message : String(err)}`));
}

// ==================== Native Desktop IPC Handlers ====================

function handleFromApp<Args extends unknown[]>(
  channel: string,
  handler: (ev: Electron.IpcMainInvokeEvent, ...args: Args) => unknown
): void {
  ipcMain.handle(channel, (ev, ...args) => {
    if (!isTrustedCaller(ev.senderFrame, baseLoadUrl)) throw new Error(`${channel} is only available to Mutabo's own page`);
    return handler(ev, ...(args as Args));
  });
}

function listenToApp<Args extends unknown[]>(channel: string, listener: (ev: Electron.IpcMainEvent, ...args: Args) => void): void {
  ipcMain.on(channel, (ev, ...args) => {
    if (isTrustedCaller(ev.senderFrame, baseLoadUrl)) listener(ev, ...(args as Args));
  });
}

// This belongs to the running app, even if the renderer crashes or the window is recreated.
// Reply synchronously so the renderer knows the policy before accepting any finished jobs.
let historyPaused = false;
ipcMain.on('mutabo:history-paused', (ev, next: unknown) => {
  if (ev.sender !== mainWindow?.webContents || !isTrustedCaller(ev.senderFrame, baseLoadUrl)) {
    ev.returnValue = true;
    return;
  }
  if (typeof next === 'boolean') historyPaused = next;
  ev.returnValue = historyPaused;
});

handleFromApp('mutabo:get-info', () => ({
  isElectron: true,
  platform: process.platform,
  defaultOutputDir,
  appVersion: app.getVersion(),
  fromStore: Boolean(process.windowsStore),
}));

handleFromApp('mutabo:window-minimize', () => {
  mainWindow?.minimize();
});

handleFromApp('mutabo:window-toggle-maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
    return false;
  }
  mainWindow.maximize();
  return true;
});

handleFromApp('mutabo:window-is-maximized', () => mainWindow?.isMaximized() ?? false);

handleFromApp('mutabo:window-close', () => {
  mainWindow?.close();
});

handleFromApp('mutabo:open-files', async (_ev, filters?: Array<{ name: string; extensions: string[] }>) => {
  if (!mainWindow) return [];
  const res = await dialog.showOpenDialog(mainWindow, {
    title: say('选择要转换的文件', 'Choose files to convert'),
    properties: ['openFile', 'multiSelections'],
    filters: filters && filters.length > 0 ? [...filters, { name: say('所有文件', 'All files'), extensions: ['*'] }] : undefined,
  });
  return res.canceled ? [] : res.filePaths;
});

handleFromApp('mutabo:open-folder', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: say('选择文件夹', 'Choose a folder'),
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? null : res.filePaths[0] || null;
});

handleFromApp('mutabo:reveal-in-folder', async (_ev, filePath: string) => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !existsSync(filePath)) return false;
  shell.showItemInFolder(path.resolve(filePath));
  return true;
});

/** Opens folders only: anything else handed to the system could start a program. */
handleFromApp('mutabo:open-path', async (_ev, targetPath: string) => {
  if (typeof targetPath !== 'string' || !isPlainFolderName(targetPath)) return false;
  const folder = path.resolve(targetPath);
  if ([defaultOutputDir, ...(watchManager?.outputFolders() ?? [])].includes(folder)) {
    await fs.mkdir(folder, { recursive: true }).catch(() => {}); // nothing has been converted yet
  }
  const isFolder = await fs.stat(folder).then((st) => st.isDirectory(), () => false);
  // The trailing separator keeps Windows from preferring a "folder.exe" next to the folder
  return isFolder && (await shell.openPath(folder.endsWith(path.sep) ? folder : folder + path.sep)) === '';
});

/** The licences of everything that comes with Mutabo lie next to the program. */
handleFromApp('mutabo:open-licences', async () => {
  const folder = app.isPackaged ? path.dirname(process.execPath) : resolveProjectRoot();
  return (await shell.openPath(path.join(folder, 'THIRD_PARTY_NOTICES.txt'))) === '';
});

/** Only pages of the project itself, in the browser of the user. */
handleFromApp('mutabo:open-project-page', async (_ev, page: string) => {
  const url = new URL(page, PROJECT_PAGES);
  if (!url.href.startsWith(PROJECT_PAGES)) return false;
  await shell.openExternal(url.href);
  return true;
});

handleFromApp('mutabo:save-as', async (_ev, jobId: string, suggestedName: string) => {
  if (!mainWindow || !internalApiUrl) return null;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: say('另存为', 'Save as'),
    defaultPath: path.join(defaultOutputDir, suggestedName),
  });
  if (res.canceled || !res.filePath) return null;

  try {
    const infoResp = await fetch(`${internalApiUrl}/api/output-path/${encodeURIComponent(jobId)}`, {
      headers: internalAuthToken ? { 'X-Mutabo-Token': internalAuthToken } : undefined,
    });
    if (!infoResp.ok) throw new Error(say('这个结果已经不在了，请重新转换一次。', 'This result is no longer there. Convert the file again.'));
    const { filePath } = (await infoResp.json()) as { filePath: string };
    if (path.resolve(filePath) !== path.resolve(res.filePath)) await fs.copyFile(filePath, res.filePath);
    return res.filePath;
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    const reasons: Record<string, string> = {
      ENOSPC: say('磁盘满了，换一个位置再试。', 'The disk is full. Try another place.'),
      EBUSY: say('同名的文件正被别的程序打开，先关掉它，或者换一个名字。', 'Another program has the file with this name open. Close it there or choose another name.'),
      EPERM: say('这个位置不允许保存，换一个文件夹再试。', 'Saving is not allowed there. Try another folder.'),
      ENOENT: existsSync(path.dirname(res.filePath))
        ? say('这个结果已经不在了，请重新转换一次。', 'This result is no longer there. Convert the file again.')
        : say('要保存到的文件夹不见了，可能是 U 盘拔掉了。换一个位置再试。', 'The folder to save to is gone. Maybe the USB drive was unplugged. Try another place.'),
    };
    reasons.EACCES = reasons.EPERM;
    await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      message: say('没有存成', 'It was not saved'),
      detail: (code && reasons[code]) || message,
      buttons: [say('知道了', 'OK')],
      noLink: true,
    });
    return null;
  }
});

listenToApp('mutabo:set-language', (_ev, next: unknown) => {
  if (next !== 'zh' && next !== 'en') return;
  if (next !== language) {
    language = next;
    refreshTrayMenu();
  }
  void changeExplorerMenu().catch((error) => logStartup(`Explorer menu: ${error.message}`));
});

handleFromApp('mutabo:background-get-settings', () => readBackgroundSettings());

handleFromApp('mutabo:background-update-settings', async (_ev, patch: Partial<BackgroundSettings>) => {
  if (typeof patch?.keepWatching === 'boolean') {
    await saveBackgroundSettings(wantsExplorerMenu, patch.keepWatching);
    keepsInBackground = patch.keepWatching;
  }
  if (typeof patch?.explorerMenu === 'boolean') {
    await changeExplorerMenu(patch.explorerMenu);
  }
  return readBackgroundSettings(typeof patch?.openAtLogin === 'boolean' ? (patch.openAtLogin ? 'on' : 'off') : undefined);
});

// ==================== Explorer Quick-Convert IPC Handlers ====================

handleFromApp('mutabo:quick-get-settings', () => ({ ...quickSettings }));

handleFromApp('mutabo:quick-update-settings', async (_ev, patch: Partial<QuickConvertSettings>) => {
  const next = { ...quickSettings };
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (typeof patch.shortcut === 'string' && patch.shortcut.trim()) {
    next.shortcut = patch.shortcut.trim();
  }
  if (patch.holdMode === 'smart' || patch.holdMode === 'hold' || patch.holdMode === 'toggle') {
    next.holdMode = patch.holdMode;
  }
  await writeSettings(getQuickSettingsPath(), { enabled: next.enabled, shortcut: next.shortcut, holdMode: next.holdMode });
  quickSettings = next;
  if (!next.enabled) {
    ++overlaySessionId;
    shortcutSpent = false;
    stopKeyHoldWatcher();
    hideOverlay();
  }
  registerQuickShortcut();
  readyWheel();
  refreshTrayMenu();
  return { ...quickSettings };
});

async function triggerPreviewQuickOverlay(customPaths?: string[]): Promise<boolean> {
  if (!internalApiUrl) return false;

  let targetPaths = Array.isArray(customPaths) ? customPaths.filter((p) => p && existsSync(p)) : [];
  if (targetPaths.length === 0) {
    await fs.mkdir(defaultOutputDir, { recursive: true }).catch(() => {});
    const demoPath = path.join(defaultOutputDir, say('Mutabo-快转盘演示.md', 'Mutabo quick wheel demo.md'));
    if (!existsSync(demoPath)) {
      await fs.writeFile(
        demoPath,
        say(
          '# Mutabo 快转盘演示\n\n点一个格式，结果就会放在同一个文件夹里。\n',
          '# Trying the quick wheel of Mutabo\n\nClick a format, and the result appears in the same folder.\n'
        ),
        'utf-8'
      );
    }
    targetPaths = [demoPath];
  }

  let pointer = screen.getCursorScreenPoint();
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    const b = mainWindow.getBounds();
    pointer = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  }
  const placement = placeOverlay([], pointer);

  const sessionId = ++overlaySessionId;
  const payload = await buildPayloadFromPaths(
    targetPaths,
    path.dirname(targetPaths[0]),
    'explorer',
    placement.place,
    sessionId
  );

  // Last, because with the wheel turned off its window goes away a moment after it was closed
  await createOverlayWindow();
  presentOverlay(payload, placement, false, true);
  return true;
}

handleFromApp('mutabo:quick-test-overlay', async (_ev, customPaths?: string[]) => {
  return triggerPreviewQuickOverlay(customPaths);
});

listenToApp('mutabo:quick-overlay-ready', () => {
  overlayRendererReady = true;
  if (pendingOverlayPayload && overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('mutabo:quick-overlay-data', pendingOverlayPayload);
    pendingOverlayPayload = null;
  }
});

listenToApp('mutabo:quick-overlay-dismiss', () => {
  hideOverlay();
});

listenToApp('mutabo:quick-overlay-keep', () => {
  overlayKept = true;
});

listenToApp('mutabo:quick-overlay-works', (_ev, works: boolean) => {
  overlayWorks = works === true;
  // It may have been turned off in the meantime. What the window says about the end has to be seen first
  if (!overlayWorks) setTimeout(() => !quickSettings.enabled && readyWheel(), 10_000);
});

listenToApp('mutabo:takes-files', (ev) => {
  if (ev.sender !== mainWindow?.webContents) return;
  pageTakesFiles = true;
  handOverFiles();
});

listenToApp('mutabo:quick-overlay-open-in-main', (_ev, paths: string[]) => {
  hideOverlay();
  showAndFocusMainWindow();
  if (Array.isArray(paths) && paths.length > 0) {
    filesToAdd.push(paths);
    handOverFiles();
  }
});

listenToApp('mutabo:quick-overlay-converted', (_ev, data) => {
  if (!historyPaused && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mutabo:quick-converted', data);
  }
});

// ==================== App Lifecycle ====================

/** The menu that Electron comes with is out of sight, but its keys work: Ctrl+R empties the list and Ctrl+W closes the window. */
function setShortcuts(): void {
  if (process.platform === 'darwin' || !app.isPackaged) return;
  const zoom = (by: number, ...keys: string[]) =>
    keys.map((key) => ({ label: key, accelerator: `Ctrl+${key}`, click: () => zoomTo((wantedZoom = by && mainWindow ? mainWindow.webContents.getZoomLevel() + by : 0)) }));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Mutabo',
        submenu: [
          ...zoom(0, '0', 'num0'),
          ...zoom(0.5, 'Plus', '=', 'numadd'),
          ...zoom(-0.5, '-', 'numsub'),
          { role: 'togglefullscreen' },
        ],
      },
    ])
  );
}

/** The narrowest page, in its own pixels, that has room for everything in the top bar. */
const NARROWEST_PAGE = 800;

/** The lowest one that has room for the list of files, the formats and the button below them. */
const LOWEST_PAGE = 600;

/** What the user chose last, which a smaller window may not have room for. 0 stands for no choice. */
let wantedZoom: number | undefined;

/**
 * Makes the page larger or smaller, but never so large that the buttons of the window leave the screen. On a small screen a
 * page whose size nobody has chosen gets smaller, so that all of it can be seen.
 */
function zoomTo(level: number): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [width, height] = mainWindow.getContentSize();
  const room = level === 0 ? Math.min(width / NARROWEST_PAGE, height / LOWEST_PAGE) : width / NARROWEST_PAGE;
  const largest = Math.log(room) / Math.log(1.2);
  mainWindow.webContents.setZoomLevel(Math.max(-3, Math.min(level, largest)));
}

function startupFiles(): string[] {
  try {
    return filesToOpen(process.argv.slice(app.isPackaged ? 1 : 2), process.windowsStore ? app.getPath('userData') : undefined);
  } catch (error) {
    logStartup(`Explorer handoff: ${(error as Error).message}`);
    dialog.showErrorBox('Mutabo', app.getLocale().startsWith('zh') ? '未能读取右键菜单中的文件，请重新选择。' : 'Could not read the selection. Select the files again.');
    return [];
  }
}
const startedWith = startupFiles();
const gotSingleInstanceLock = app.requestSingleInstanceLock({ files: startedWith });
if (!gotSingleInstanceLock) {
  // Mutabo is running already and comes to the front. Or its folder cannot be written to, which would go unnoticed
  const folder = app.getPath('userData');
  try {
    probeProfile(folder);
  } catch (err) {
    language = app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en';
    dialog.showErrorBox(
      say('Mutabo 没能启动', 'Mutabo could not start'),
      `${say('它放设置的文件夹写不进去，看看是不是磁盘满了，或者没有权限：', 'It cannot write to the folder with its settings. The disk may be full, or you may lack the permission: ')}\n${folder}\n\n${(err as Error).message}`
    );
    app.exit(1);
  }
  app.quit();
} else {
  app.on('second-instance', (_ev, _args, _folder, data) => {
    logStartup('second-instance activated; focusing existing window');
    staysHidden = false; // the window may not be there yet
    showAndFocusMainWindow();
    addFilesTogether((data as { files?: string[] } | null)?.files ?? []);
  });

  app.whenReady()
    .then(async () => {
      language = app.getPreferredSystemLanguages()[0]?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
      logStartup(`app ready (v${app.getVersion()}, exec=${process.execPath}, root=${resolveProjectRoot()})`);
      await fs.mkdir(defaultOutputDir, { recursive: true }).catch(() => {});
      if (process.windowsStore) {
        try { clearExpiredSelections(app.getPath('userData')); }
        catch (error) { logStartup(`Explorer inbox cleanup: ${(error as Error).message}`); }
      }
      await loadQuickSettings();
      await loadBackgroundSettings();
      await loadWindowState();
      renewLoginItem();
      setShortcuts();
      addFilesTogether(startedWith);
      await createMainWindow();
      registerQuickShortcut();
      createAppTray();
      for (const change of ['display-added', 'display-removed', 'display-metrics-changed'] as const) {
        screen.on(change as 'display-added', () => {
          mainWindow?.setMinimumSize(...leastSize(screen.getAllDisplays().map((display) => display.workArea)));
        });
      }
      if (!appTray) showAndFocusMainWindow(); // a hidden start without a tray icon would be unreachable

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createMainWindow().catch((err) => {
            console.error('[Mutabo Main] Failed to recreate window:', err);
          });
        }
      });
    })
    .catch((err) => {
      const detail = err instanceof Error ? err.stack || err.message : String(err);
      logStartup(`FATAL startup error: ${detail}`);
      console.error('[Mutabo Main] Fatal startup error:', err);
      try {
        dialog.showErrorBox(
          say('Mutabo 没能启动', 'Mutabo could not start'),
          `${err instanceof Error ? err.message : String(err)}\n\n${say('日志在这里：', 'The log is here: ')}${startupLogPath()}`
        );
      } catch {
        // Ignore dialog error if Electron GUI is unavailable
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
