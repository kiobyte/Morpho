import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type { ConversionOptions, FormatCategory, UserPreset } from '../../shared/types.js';
import { doesPresetMatchSources } from '../../shared/presets.js';
import { CONVERSION_MAP, FORMAT_BY_ID } from '../registry/formats.js';

const VALID_CATEGORIES = new Set<FormatCategory>([
  'image',
  'video',
  'audio',
  'data',
  'document',
  'archive',
  'code',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PRESETS = 100;

export class PresetValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PresetValidationError';
    this.statusCode = statusCode;
  }
}

function sanitizeOptionsObject(raw: unknown): Partial<ConversionOptions> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (val === undefined) continue;
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      if (typeof val === 'number' && !Number.isFinite(val)) continue;
      out[key] = typeof val === 'string' ? val.slice(0, 300) : val;
    } else if (
      Array.isArray(val) &&
      val.length <= 16 &&
      val.every((v) => typeof v === 'number' && Number.isFinite(v))
    ) {
      out[key] = [...val];
    }
  }
  return out as Partial<ConversionOptions>;
}

function sanitizeCategories(raw: unknown, targetFormat: string): FormatCategory[] {
  if (Array.isArray(raw)) {
    const filtered = Array.from(
      new Set(raw.filter((c): c is FormatCategory => typeof c === 'string' && VALID_CATEGORIES.has(c as FormatCategory)))
    );
    if (filtered.length > 0) return filtered;
  }
  const targetCat = FORMAT_BY_ID[targetFormat]?.category;
  return targetCat ? [targetCat] : ['image'];
}

export interface CreatePresetInput {
  id?: string;
  name: string;
  description?: string;
  sourceCategories?: FormatCategory[];
  targetFormat: string;
  options?: Partial<ConversionOptions>;
  namingTemplate?: string;
  pinToQuickOverlay?: boolean;
}

export class PresetStore {
  readonly filePath: string;
  private cache: UserPreset[] | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string) {
    this.filePath = path.resolve(userDataDir, 'presets.json');
  }

  private async ensureLoaded(): Promise<UserPreset[]> {
    if (this.cache !== null) return this.cache;
    try {
      if (!existsSync(this.filePath)) {
        this.cache = [];
        return this.cache;
      }
      const raw = await fs.readFile(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        this.cache = [];
        return this.cache;
      }
      const valid: UserPreset[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const p = item as Partial<UserPreset>;
        if (typeof p.id !== 'string' || !/^[a-zA-Z0-9_-]{3,64}$/.test(p.id)) continue;
        if (typeof p.name !== 'string' || !p.name.trim()) continue;
        if (typeof p.targetFormat !== 'string' || !FORMAT_BY_ID[p.targetFormat]?.canOutput) continue;
        valid.push({
          id: p.id,
          name: p.name.trim().slice(0, 60),
          description: typeof p.description === 'string' ? p.description.trim().slice(0, 160) : undefined,
          sourceCategories: sanitizeCategories(p.sourceCategories, p.targetFormat),
          targetFormat: p.targetFormat,
          options: sanitizeOptionsObject(p.options),
          namingTemplate:
            typeof p.namingTemplate === 'string' && p.namingTemplate.trim()
              ? p.namingTemplate.trim().slice(0, 120)
              : undefined,
          pinToQuickOverlay: p.pinToQuickOverlay !== false,
          createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
          updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
        });
      }
      this.cache = valid.slice(0, MAX_PRESETS);
      return this.cache;
    } catch {
      this.cache = [];
      return this.cache;
    }
  }

  private async persist(list: UserPreset[]): Promise<void> {
    const dir = path.dirname(this.filePath);
    const snapshot = JSON.stringify(list, null, 2);
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(dir, { recursive: true });
      const tmp = path.join(dir, `.presets-${Date.now()}-${nanoid(6)}.tmp`);
      await fs.writeFile(tmp, snapshot, 'utf-8');
      await fs.rename(tmp, this.filePath);
    });
    await this.writeQueue;
  }

  async list(): Promise<UserPreset[]> {
    const list = await this.ensureLoaded();
    return list.map((p) => ({ ...p, options: { ...p.options }, sourceCategories: [...p.sourceCategories] }));
  }

  async get(id: string): Promise<UserPreset | undefined> {
    const list = await this.ensureLoaded();
    const found = list.find((p) => p.id === id);
    return found ? { ...found, options: { ...found.options }, sourceCategories: [...found.sourceCategories] } : undefined;
  }

  async create(input: CreatePresetInput): Promise<UserPreset> {
    const list = await this.ensureLoaded();
    if (list.length >= MAX_PRESETS) {
      throw new PresetValidationError(`预设数量已达上限 (${MAX_PRESETS})`, 400);
    }

    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '';
    if (!name) {
      throw new PresetValidationError('请填写预设名称', 400);
    }

    const targetFormat = typeof input.targetFormat === 'string' ? input.targetFormat.trim().toLowerCase() : '';
    if (!targetFormat || !FORMAT_BY_ID[targetFormat]?.canOutput) {
      throw new PresetValidationError(`无效或不支援输出的目标格式: ${targetFormat || '(空)'}`, 400);
    }

    let id = input.id?.trim();
    if (id !== undefined && id !== '') {
      if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
        throw new PresetValidationError('预设 ID 格式不合法', 400);
      }
      if (list.some((p) => p.id === id)) {
        id = `preset-${nanoid(8)}`;
      }
    } else {
      id = `preset-${nanoid(8)}`;
    }

    const now = Date.now();
    const preset: UserPreset = {
      id,
      name,
      description: input.description?.trim().slice(0, 160) || undefined,
      sourceCategories: sanitizeCategories(input.sourceCategories, targetFormat),
      targetFormat,
      options: sanitizeOptionsObject(input.options),
      namingTemplate: input.namingTemplate?.trim().slice(0, 120) || undefined,
      pinToQuickOverlay: input.pinToQuickOverlay !== false,
      createdAt: now,
      updatedAt: now,
    };

    list.unshift(preset);
    await this.persist(list);
    return { ...preset, options: { ...preset.options }, sourceCategories: [...preset.sourceCategories] };
  }

  async update(id: string, patch: Partial<CreatePresetInput>): Promise<UserPreset> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new PresetValidationError('非法预设 ID', 400);
    }
    const list = await this.ensureLoaded();
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) {
      throw new PresetValidationError('找不到指定的预设', 404);
    }
    const cur = list[idx];

    const nextTarget =
      patch.targetFormat !== undefined ? patch.targetFormat.trim().toLowerCase() : cur.targetFormat;
    if (!FORMAT_BY_ID[nextTarget]?.canOutput) {
      throw new PresetValidationError(`无效的目标格式: ${nextTarget}`, 400);
    }

    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 60) : cur.name;
    if (!nextName) {
      throw new PresetValidationError('预设名称不能为空', 400);
    }

    const updated: UserPreset = {
      ...cur,
      name: nextName,
      description:
        patch.description !== undefined ? patch.description.trim().slice(0, 160) || undefined : cur.description,
      sourceCategories:
        patch.sourceCategories !== undefined
          ? sanitizeCategories(patch.sourceCategories, nextTarget)
          : cur.sourceCategories,
      targetFormat: nextTarget,
      options: patch.options !== undefined ? sanitizeOptionsObject(patch.options) : cur.options,
      namingTemplate:
        patch.namingTemplate !== undefined
          ? patch.namingTemplate.trim().slice(0, 120) || undefined
          : cur.namingTemplate,
      pinToQuickOverlay:
        typeof patch.pinToQuickOverlay === 'boolean' ? patch.pinToQuickOverlay : cur.pinToQuickOverlay,
      updatedAt: Date.now(),
    };

    list[idx] = updated;
    await this.persist(list);
    return { ...updated, options: { ...updated.options }, sourceCategories: [...updated.sourceCategories] };
  }

  async delete(id: string): Promise<boolean> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new PresetValidationError('非法预设 ID', 400);
    }
    const list = await this.ensureLoaded();
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    await this.persist(list);
    return true;
  }

  async importMany(rawItems: unknown[]): Promise<{ presets: UserPreset[]; importedCount: number }> {
    const list = await this.ensureLoaded();
    let importedCount = 0;
    for (const raw of rawItems.slice(0, 50)) {
      if (list.length >= MAX_PRESETS) break;
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Partial<CreatePresetInput>;
      if (typeof item.name !== 'string' || !item.name.trim()) continue;
      if (typeof item.targetFormat !== 'string' || !FORMAT_BY_ID[item.targetFormat.trim().toLowerCase()]?.canOutput) {
        continue;
      }
      const targetFormat = item.targetFormat.trim().toLowerCase();
      const now = Date.now();
      const preset: UserPreset = {
        id: `preset-${nanoid(8)}`,
        name: item.name.trim().slice(0, 60),
        description: typeof item.description === 'string' ? item.description.trim().slice(0, 160) || undefined : undefined,
        sourceCategories: sanitizeCategories(item.sourceCategories, targetFormat),
        targetFormat,
        options: sanitizeOptionsObject(item.options),
        namingTemplate:
          typeof item.namingTemplate === 'string' && item.namingTemplate.trim()
            ? item.namingTemplate.trim().slice(0, 120)
            : undefined,
        pinToQuickOverlay: item.pinToQuickOverlay !== false,
        createdAt: now,
        updatedAt: now,
      };
      list.unshift(preset);
      importedCount++;
    }
    if (importedCount > 0) {
      await this.persist(list);
    }
    return { presets: await this.list(), importedCount };
  }

  async findMatchingForSources(
    sources: Array<{ sourceFormat: string; category: FormatCategory }>,
    opts: { pinnedOnly?: boolean; limit?: number } = {}
  ): Promise<UserPreset[]> {
    const list = await this.ensureLoaded();
    const pinnedOnly = opts.pinnedOnly ?? true;
    const limit = opts.limit ?? 4;
    const matched: UserPreset[] = [];
    for (const p of list) {
      if (pinnedOnly && !p.pinToQuickOverlay) continue;
      if (doesPresetMatchSources(p, sources, CONVERSION_MAP)) {
        matched.push({ ...p, options: { ...p.options }, sourceCategories: [...p.sourceCategories] });
        if (matched.length >= limit) break;
      }
    }
    return matched;
  }
}
