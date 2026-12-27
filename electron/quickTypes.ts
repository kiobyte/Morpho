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
  /** Decided in the settings of Windows, so it cannot be changed here. */
  loginLocked?: boolean;
  /** "Convert with Mutabo" in the menu that File Explorer shows for files. Missing where there can be none. */
  explorerMenu?: boolean;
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

/** Files that are turned into the same format, and what that can be. */
export interface QuickGroup {
  uploadIds: string[];
  targets: QuickTargetOption[];
  totalTargets: number;
}

/** Where the wheel is, in the coordinates of its window. */
export interface QuickPlace {
  x: number;
  y: number;
  /** Radius of the middle and of the whole. */
  hole: number;
  outer: number;
  /** The part of the circle that is on the screen, clockwise from the top, in radians. */
  from: number;
  sweep: number;
  /** How many targets fit. */
  room: number;
  /** The selected files are in the middle and can be seen through it. */
  around: boolean;
  /** Top of the bar, which is above or below the wheel. */
  bar: number;
  width: number;
  height: number;
}

export interface QuickOverlayPayload {
  sessionId: number;
  status: 'ready' | 'empty' | 'folders_only' | 'not_explorer' | 'incompatible' | 'error';
  messageZh?: string;
  messageEn?: string;
  source?: 'explorer' | 'desktop' | 'none';
  folderPath: string;
  files: QuickInspectFile[];
  /** All files at once, unless they have no target in common. */
  together: QuickGroup | null;
  /** One group for each kind of file. */
  apart: QuickGroup[];
  /** How many of the selected files cannot be converted at all. */
  unusable: number;
  matchingPresets?: QuickUserPreset[];
  shortcut: string;
  holdMode: QuickHoldMode;
  place: QuickPlace;
}
