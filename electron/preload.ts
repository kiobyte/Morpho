import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  BackgroundSettings,
  QuickConvertSettings,
  QuickInspectFile,
  QuickOverlayPayload,
} from './quickTypes';

export interface MutaboDesktopAPI {
  historyPaused: (next?: boolean) => boolean;
  getInfo: () => Promise<{
    isElectron: boolean;
    platform: string;
    defaultOutputDir: string;
    appVersion: string;
    /** The Microsoft Store keeps it up to date. */
    fromStore: boolean;
  }>;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  onMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
  openFiles: (filters?: Array<{ name: string; extensions: string[] }>) => Promise<string[]>;
  openFolder: () => Promise<string | null>;
  revealInFolder: (filePath: string) => Promise<boolean>;
  openPath: (targetPath: string) => Promise<boolean>;
  openLicences: () => Promise<boolean>;
  /** Such as 'issues'. Opens in the browser. */
  openProjectPage: (page: string) => Promise<boolean>;
  saveAs: (jobId: string, suggestedName: string) => Promise<string | null>;
  getPathForFile: (file: File) => string;
  /** The tray menu and the system's dialogs speak the language of the window. */
  setLanguage: (lang: 'zh' | 'en') => void;

  // Folder watching while the window is closed
  getBackgroundSettings: () => Promise<BackgroundSettings>;
  updateBackgroundSettings: (patch: Partial<BackgroundSettings>) => Promise<BackgroundSettings>;

  // Explorer Quick-Convert Radial Overlay APIs
  getQuickSettings: () => Promise<QuickConvertSettings>;
  updateQuickSettings: (patch: Partial<QuickConvertSettings>) => Promise<QuickConvertSettings>;
  testQuickOverlay: (samplePaths?: string[]) => Promise<boolean>;
  onQuickOverlayData: (cb: (payload: QuickOverlayPayload | null, cancelled?: boolean) => void) => () => void;
  quickOverlayReady: () => void;
  quickOverlayDismiss: () => void;
  quickOverlayKeep: () => void;
  quickOverlayWorks: (works: boolean) => void;
  quickOverlayOpenInMain: (paths: string[]) => void;
  quickOverlayNotifyConverted: (data: {
    files: QuickInspectFile[];
    results: unknown[];
  }) => void;
  onLoadNativePaths: (cb: (paths: string[]) => void) => () => void;
  onQuickConverted: (
    cb: (data: { files: QuickInspectFile[]; results: unknown[] }) => void
  ) => () => void;
}

const api: MutaboDesktopAPI = {
  historyPaused: (next) => ipcRenderer.sendSync('mutabo:history-paused', next),
  getInfo: () => ipcRenderer.invoke('mutabo:get-info'),
  minimize: () => ipcRenderer.invoke('mutabo:window-minimize'),
  toggleMaximize: () => ipcRenderer.invoke('mutabo:window-toggle-maximize'),
  isMaximized: () => ipcRenderer.invoke('mutabo:window-is-maximized'),
  close: () => ipcRenderer.invoke('mutabo:window-close'),
  onMaximizeChange: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, maximized: boolean) => cb(maximized);
    ipcRenderer.on('mutabo:maximize-changed', handler);
    return () => ipcRenderer.off('mutabo:maximize-changed', handler);
  },
  openFiles: (filters) => ipcRenderer.invoke('mutabo:open-files', filters),
  openFolder: () => ipcRenderer.invoke('mutabo:open-folder'),
  revealInFolder: (filePath) => ipcRenderer.invoke('mutabo:reveal-in-folder', filePath),
  openPath: (targetPath) => ipcRenderer.invoke('mutabo:open-path', targetPath),
  openLicences: () => ipcRenderer.invoke('mutabo:open-licences'),
  openProjectPage: (page) => ipcRenderer.invoke('mutabo:open-project-page', page),
  saveAs: (jobId, suggestedName) => ipcRenderer.invoke('mutabo:save-as', jobId, suggestedName),
  setLanguage: (lang) => ipcRenderer.send('mutabo:set-language', lang),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },

  getBackgroundSettings: () => ipcRenderer.invoke('mutabo:background-get-settings'),
  updateBackgroundSettings: (patch) => ipcRenderer.invoke('mutabo:background-update-settings', patch),

  // Explorer Quick-Convert Radial Overlay
  getQuickSettings: () => ipcRenderer.invoke('mutabo:quick-get-settings'),
  updateQuickSettings: (patch) => ipcRenderer.invoke('mutabo:quick-update-settings', patch),
  testQuickOverlay: (samplePaths) => ipcRenderer.invoke('mutabo:quick-test-overlay', samplePaths),
  onQuickOverlayData: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: QuickOverlayPayload | null, cancelled?: boolean) => cb(payload, cancelled);
    ipcRenderer.on('mutabo:quick-overlay-data', handler);
    return () => ipcRenderer.off('mutabo:quick-overlay-data', handler);
  },
  quickOverlayReady: () => ipcRenderer.send('mutabo:quick-overlay-ready'),
  quickOverlayDismiss: () => ipcRenderer.send('mutabo:quick-overlay-dismiss'),
  quickOverlayKeep: () => ipcRenderer.send('mutabo:quick-overlay-keep'),
  quickOverlayWorks: (works) => ipcRenderer.send('mutabo:quick-overlay-works', works),
  quickOverlayOpenInMain: (paths) => ipcRenderer.send('mutabo:quick-overlay-open-in-main', paths),
  quickOverlayNotifyConverted: (data) => ipcRenderer.send('mutabo:quick-overlay-converted', data),
  onLoadNativePaths: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, paths: string[]) => cb(paths);
    ipcRenderer.on('mutabo:load-native-paths', handler);
    ipcRenderer.send('mutabo:takes-files');
    return () => ipcRenderer.off('mutabo:load-native-paths', handler);
  },
  onQuickConverted: (cb) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { files: QuickInspectFile[]; results: unknown[] }
    ) => cb(data);
    ipcRenderer.on('mutabo:quick-converted', handler);
    return () => ipcRenderer.off('mutabo:quick-converted', handler);
  },
};

contextBridge.exposeInMainWorld('mutaboDesktop', api);
