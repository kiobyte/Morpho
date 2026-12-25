import { useCallback, useEffect, useState } from 'react';
import type { ConversionOptions, FormatCategory, UserPreset } from '../../shared/types';
import { tr } from '../i18n/lang';

const PRESETS_CACHE_KEY = 'morpho-user-presets-v1';

function loadCachedPresets(): UserPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as UserPreset[]) : [];
  } catch {
    return [];
  }
}

function saveCachedPresets(list: UserPreset[]): void {
  try {
    localStorage.setItem(PRESETS_CACHE_KEY, JSON.stringify(list));
  } catch {}
}

export interface CreateUserPresetPayload {
  name: string;
  description?: string;
  sourceCategories: FormatCategory[];
  targetFormat: string;
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
  pinToQuickOverlay?: boolean;
}

export type PresetStore = ReturnType<typeof usePresets>;

export function usePresets() {
  const [presets, setPresets] = useState<UserPreset[]>(() => loadCachedPresets());
  const [loading, setLoading] = useState(true);

  const refreshPresets = useCallback(async () => {
    try {
      const resp = await fetch('/api/presets');
      if (!resp.ok) return;
      const data = (await resp.json()) as { presets?: UserPreset[] };
      if (Array.isArray(data.presets)) {
        setPresets(data.presets);
        saveCachedPresets(data.presets);
      }
    } catch {
      // Keep local cache
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshPresets();
  }, [refreshPresets]);

  // Cross-window storage sync (e.g., Settings / Main Window)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === PRESETS_CACHE_KEY && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) setPresets(parsed as UserPreset[]);
        } catch {}
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const createPreset = useCallback(async (input: CreateUserPresetPayload): Promise<UserPreset | null> => {
    const resp = await fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = (await resp.json().catch(() => ({}))) as { preset?: UserPreset; error?: string };
    if (!resp.ok || !data.preset) {
      throw new Error(data.error || tr('预设没有保存', 'Could not save the preset'));
    }
    setPresets((prev) => {
      const next = [data.preset!, ...prev.filter((p) => p.id !== data.preset!.id)];
      saveCachedPresets(next);
      return next;
    });
    return data.preset;
  }, []);

  const updatePreset = useCallback(
    async (id: string, patch: Partial<CreateUserPresetPayload>): Promise<UserPreset | null> => {
      const resp = await fetch(`/api/presets/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await resp.json().catch(() => ({}))) as { preset?: UserPreset; error?: string };
      if (!resp.ok || !data.preset) {
        throw new Error(data.error || tr('预设没有更新', 'Could not update the preset'));
      }
      setPresets((prev) => {
        const next = prev.map((p) => (p.id === id ? data.preset! : p));
        saveCachedPresets(next);
        return next;
      });
      return data.preset;
    },
    []
  );

  const deletePreset = useCallback(async (id: string): Promise<boolean> => {
    const resp = await fetch(`/api/presets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!resp.ok) return false;
    setPresets((prev) => {
      const next = prev.filter((p) => p.id !== id);
      saveCachedPresets(next);
      return next;
    });
    return true;
  }, []);

  const importPresets = useCallback(async (rawPresets: unknown[]): Promise<number> => {
    const resp = await fetch('/api/presets/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presets: rawPresets }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      presets?: UserPreset[];
      importedCount?: number;
      error?: string;
    };
    if (!resp.ok || !Array.isArray(data.presets)) {
      throw new Error(data.error || tr('预设没有导入', 'Could not import the presets'));
    }
    setPresets(data.presets);
    saveCachedPresets(data.presets);
    return data.importedCount ?? 0;
  }, []);

  return {
    presets,
    loading,
    refreshPresets,
    createPreset,
    updatePreset,
    deletePreset,
    importPresets,
  };
}
