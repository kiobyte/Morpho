import type {
  ConversionResult,
  QuickConvertSettings,
  QuickInspectFile,
  QuickOverlayPayload,
} from '../../shared/types';

export interface BackgroundSettings {
  keepWatching: boolean;
  openAtLogin: boolean;
  canOpenAtLogin: boolean;
  /** Decided in the settings of Windows, so it cannot be changed here. */
  loginLocked?: boolean;
  /** "Convert with Mutabo" in the menu that File Explorer shows for files. Missing where there can be none. */
  explorerMenu?: boolean;
}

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

  // Folder watching while the window is closed
  setLanguage?: (lang: 'zh' | 'en') => void;
  getBackgroundSettings: () => Promise<BackgroundSettings>;
  updateBackgroundSettings: (patch: Partial<BackgroundSettings>) => Promise<BackgroundSettings>;

  // Explorer Quick-Convert Radial Overlay
  getQuickSettings: () => Promise<QuickConvertSettings>;
  updateQuickSettings: (patch: Partial<QuickConvertSettings>) => Promise<QuickConvertSettings>;
  testQuickOverlay: (samplePaths?: string[]) => Promise<boolean>;
  /** null: it is being closed. */
  onQuickOverlayData: (cb: (payload: QuickOverlayPayload | null, cancelled?: boolean) => void) => () => void;
  quickOverlayReady: () => void;
  quickOverlayDismiss: () => void;
  quickOverlayKeep: () => void;
  /** Files are being converted from the wheel, which its window has to outlast. */
  quickOverlayWorks: (works: boolean) => void;
  quickOverlayOpenInMain: (paths: string[]) => void;
  quickOverlayNotifyConverted: (data: {
    files: QuickInspectFile[];
    results: ConversionResult[];
  }) => void;
  onLoadNativePaths: (cb: (paths: string[]) => void) => () => void;
  onQuickConverted: (
    cb: (data: { files: QuickInspectFile[]; results: ConversionResult[] }) => void
  ) => () => void;
}

declare global {
  interface Window {
    mutaboDesktop?: MutaboDesktopAPI;
  }
}
