import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  BackgroundSettings,
  QuickConvertSettings,
  QuickInspectFile,
  QuickOverlayPayload,
} from './quickTypes';

export interface MorphoDesktopAPI {
  getInfo: () => Promise<{
    isElectron: boolean;
    platform: string;
    defaultOutputDir: string;
    appVersion: string;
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

const api: MorphoDesktopAPI = {
  getInfo: () => ipcRenderer.invoke('morpho:get-info'),
  minimize: () => ipcRenderer.invoke('morpho:window-minimize'),
  toggleMaximize: () => ipcRenderer.invoke('morpho:window-toggle-maximize'),
  isMaximized: () => ipcRenderer.invoke('morpho:window-is-maximized'),
  close: () => ipcRenderer.invoke('morpho:window-close'),
  onMaximizeChange: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, maximized: boolean) => cb(maximized);
    ipcRenderer.on('morpho:maximize-changed', handler);
    return () => ipcRenderer.off('morpho:maximize-changed', handler);
  },
  openFiles: (filters) => ipcRenderer.invoke('morpho:open-files', filters),
  openFolder: () => ipcRenderer.invoke('morpho:open-folder'),
  revealInFolder: (filePath) => ipcRenderer.invoke('morpho:reveal-in-folder', filePath),
  openPath: (targetPath) => ipcRenderer.invoke('morpho:open-path', targetPath),
  saveAs: (jobId, suggestedName) => ipcRenderer.invoke('morpho:save-as', jobId, suggestedName),
  setLanguage: (lang) => ipcRenderer.send('morpho:set-language', lang),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },

  getBackgroundSettings: () => ipcRenderer.invoke('morpho:background-get-settings'),
  updateBackgroundSettings: (patch) => ipcRenderer.invoke('morpho:background-update-settings', patch),

  // Explorer Quick-Convert Radial Overlay
  getQuickSettings: () => ipcRenderer.invoke('morpho:quick-get-settings'),
  updateQuickSettings: (patch) => ipcRenderer.invoke('morpho:quick-update-settings', patch),
  testQuickOverlay: (samplePaths) => ipcRenderer.invoke('morpho:quick-test-overlay', samplePaths),
  onQuickOverlayData: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: QuickOverlayPayload | null, cancelled?: boolean) => cb(payload, cancelled);
    ipcRenderer.on('morpho:quick-overlay-data', handler);
    return () => ipcRenderer.off('morpho:quick-overlay-data', handler);
  },
  quickOverlayReady: () => ipcRenderer.send('morpho:quick-overlay-ready'),
  quickOverlayDismiss: () => ipcRenderer.send('morpho:quick-overlay-dismiss'),
  quickOverlayKeep: () => ipcRenderer.send('morpho:quick-overlay-keep'),
  quickOverlayOpenInMain: (paths) => ipcRenderer.send('morpho:quick-overlay-open-in-main', paths),
  quickOverlayNotifyConverted: (data) => ipcRenderer.send('morpho:quick-overlay-converted', data),
  onLoadNativePaths: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, paths: string[]) => cb(paths);
    ipcRenderer.on('morpho:load-native-paths', handler);
    return () => ipcRenderer.off('morpho:load-native-paths', handler);
  },
  onQuickConverted: (cb) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { files: QuickInspectFile[]; results: unknown[] }
    ) => cb(data);
    ipcRenderer.on('morpho:quick-converted', handler);
    return () => ipcRenderer.off('morpho:quick-converted', handler);
  },
};

contextBridge.exposeInMainWorld('morphoDesktop', api);
