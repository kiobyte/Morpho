export type QuickHoldMode = 'smart' | 'hold' | 'toggle';

export interface QuickConvertSettings {
  enabled: boolean;
  shortcut: string;
  holdMode: QuickHoldMode;
  registered?: boolean;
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

export interface QuickOverlayPayload {
  sessionId: number;
  status: 'ready' | 'empty' | 'folders_only' | 'not_explorer' | 'incompatible' | 'error';
  messageZh?: string;
  messageEn?: string;
  source?: 'explorer' | 'desktop' | 'none';
  folderPath: string;
  files: QuickInspectFile[];
  commonTargets: QuickTargetOption[];
  totalValidTargetCount: number;
  shortcut: string;
  holdMode: QuickHoldMode;
  anchorLocal: { x: number; y: number };
  windowSize: { width: number; height: number };
}
