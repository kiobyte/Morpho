export type QuickHoldMode = 'smart' | 'hold' | 'toggle';

export interface QuickConvertSettings {
  enabled: boolean;
  shortcut: string;
  holdMode: QuickHoldMode;
  registered?: boolean;
}

export interface BackgroundSettings {
  /** Keep running in the tray when the window is closed while watch rules are enabled. */
  keepWatching: boolean;
  openAtLogin: boolean;
  canOpenAtLogin: boolean;
}

export interface QuickInspectFile {
  uploadId: string;
  nativePath: string;
  originalName: string;
  sourceFormat: string;
  sourceLabel: string;
  category: string;
  size: number;
  detection?: {
    method: string;
    detailZh: string;
    detailEn: string;
    extensionMismatch?: boolean;
    declaredExtension?: string;
  };
  folderPath: string;
}

export interface QuickTargetOption {
  id: string;
  label: string;
  category: string;
  descriptionZh: string;
  descriptionEn: string;
}

export interface QuickUserPreset {
  id: string;
  name: string;
  description?: string;
  sourceCategories: string[];
  targetFormat: string;
  options: Record<string, unknown>;
  namingTemplate?: string;
  pinToQuickOverlay: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface QuickOverlayPayload {
  sessionId: number;
  status: 'ready' | 'empty' | 'folders_only' | 'not_explorer' | 'incompatible' | 'error';
  messageZh?: string;
  messageEn?: string;
  source?: 'explorer' | 'desktop' | 'none';
  folderPath: string;
  files: QuickInspectFile[];
  commonTargets: QuickTargetOption[];
  matchingPresets?: QuickUserPreset[];
  totalValidTargetCount: number;
  shortcut: string;
  holdMode: QuickHoldMode;
  anchorLocal: { x: number; y: number };
  windowSize: { width: number; height: number };
}
