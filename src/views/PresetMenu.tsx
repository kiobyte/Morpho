import { useRef, useState } from 'react';
import { BookmarkSimple, Lightning, Stack, Trash } from '@phosphor-icons/react';
import type { FormatCategory, UploadedFileItem, UserPreset } from '../../shared/types';
import { DEFAULT_NAMING_TEMPLATE } from '../../shared/namingTemplate';
import { STARTER_PRESET_TEMPLATES, summarizePresetOptions } from '../../shared/presets';
import type { CreateUserPresetPayload } from '../hooks/usePresets';
import { getLang, tr } from '../i18n/lang';
import { FormIcon } from '../form/FormIcon';
import { IconButton, Tick, isComposing } from '../ui/controls';
import { Popover } from '../ui/layers';

export type AppliedPreset = Pick<UserPreset, 'name' | 'targetFormat' | 'options' | 'sourceCategories' | 'namingTemplate'>;

interface PresetMenuProps {
  item: UploadedFileItem;
  presets: UserPreset[];
  allowedTargets: string[];
  categoryOf: (format: string) => FormatCategory;
  /** How many files of this kind are in the list. */
  similar: number;
  namingTemplate: string;
  shortcut?: string;
  onApply: (preset: AppliedPreset, scope: 'item' | 'category') => void;
  onCreate: (preset: CreateUserPresetPayload) => Promise<boolean>;
  onDelete: (id: string) => void;
}

export function PresetMenu({
  item,
  presets,
  allowedTargets,
  categoryOf,
  similar,
  namingTemplate,
  shortcut,
  onApply,
  onCreate,
  onDelete,
}: PresetMenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [pin, setPin] = useState(true);
  const [withNaming, setWithNaming] = useState(false);
  const [saving, setSaving] = useState(false);

  const fits = (p: { sourceCategories: FormatCategory[]; targetFormat: string }) =>
    (p.sourceCategories.length === 0 || p.sourceCategories.includes(item.category)) && allowedTargets.includes(p.targetFormat);
  const own = presets.filter(fits);
  const starters = own.length > 0 ? [] : STARTER_PRESET_TEMPLATES.filter(fits);
  const customNaming = namingTemplate.trim() && namingTemplate.trim() !== DEFAULT_NAMING_TEMPLATE ? namingTemplate.trim() : '';

  const save = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    const { batchSeq: _seq, namingTemplate: _template, ...options } = item.options;
    const ok = await onCreate({
      name: name.trim(),
      sourceCategories: [item.category],
      targetFormat: item.targetFormat,
      options,
      namingTemplate: withNaming && customNaming ? customNaming : undefined,
      pinToQuickOverlay: pin,
    });
    setSaving(false);
    if (ok) setName('');
  };

  return (
    <>
      <button ref={button} type="button" aria-expanded={open} className="btn btn-plain min-h-8 px-3 text-[13px]" onClick={() => setOpen(!open)}>
        <BookmarkSimple size={15} />
        {tr('预设', 'Presets')}
      </button>
      <Popover anchor={button} open={open} align="end" width={340} label={tr('预设', 'Presets')} onClose={() => setOpen(false)}>
        {own.map((preset) => (
          <div key={preset.id} className="flex items-center gap-0.5">
            <button
              type="button"
              className="menu-item min-w-0 flex-1"
              onClick={() => {
                onApply(preset, 'item');
                setOpen(false);
              }}
            >
              <FormIcon format={preset.targetFormat} category={categoryOf(preset.targetFormat)} size={26} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1 font-medium">
                  <span className="truncate">{preset.name}</span>
                  {preset.pinToQuickOverlay && <Lightning size={13} weight="fill" className="shrink-0 text-blue-ink" aria-label={tr('在快转盘上', 'On the quick wheel')} />}
                </span>
                <span className="block truncate text-[13px] text-soft">{summarizePresetOptions(preset, getLang())}</span>
              </span>
            </button>
            {similar > 1 && (
              <IconButton
                label={tr(`用于全部 ${similar} 个同类文件`, `Use for all ${similar} files of this kind`)}
                onClick={() => {
                  onApply(preset, 'category');
                  setOpen(false);
                }}
              >
                <Stack size={16} />
              </IconButton>
            )}
            <IconButton label={tr(`删除「${preset.name}」`, `Delete "${preset.name}"`)} onClick={() => onDelete(preset.id)}>
              <Trash size={16} />
            </IconButton>
          </div>
        ))}
        {starters.length > 0 && <p className="px-2.5 pb-1 pt-1.5 text-[13px] text-soft">{tr('还没有自己的预设，可以先试这些', 'No presets of your own yet. Try one of these')}</p>}
        {starters.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="menu-item"
            onClick={() => {
              onApply({ ...preset, name: tr(preset.nameZh, preset.nameEn) }, 'item');
              setOpen(false);
            }}
          >
            <FormIcon format={preset.targetFormat} category={categoryOf(preset.targetFormat)} size={26} />
            <span className="min-w-0">
              <span className="block font-medium">{tr(preset.nameZh, preset.nameEn)}</span>
              <span className="block text-[13px] leading-snug text-soft">{tr(preset.descriptionZh, preset.descriptionEn)}</span>
            </span>
          </button>
        ))}
        <div className="mt-2 space-y-2 border-t border-line px-2.5 pb-2 pt-3">
          <p className="font-medium">{tr('保存现在的设置', 'Save the current settings')}</p>
          <div className="flex gap-2">
            <input
              className="field"
              aria-label={tr('预设名字', 'Preset name')}
              maxLength={60}
              value={name}
              placeholder={tr('起个名字，如“公众号配图”', 'A name, such as "Blog pictures"')}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && void save()}
            />
            <button type="button" className="btn btn-main" disabled={!name.trim() || saving} onClick={() => void save()}>
              {tr('保存', 'Save')}
            </button>
          </div>
          <Tick
            label={tr(`也放到${shortcut ? ` ${shortcut} ` : ''}快转盘上`, `Put it on the quick wheel${shortcut ? ` (${shortcut})` : ''} too`)}
            checked={pin}
            onChange={setPin}
          />
          {customNaming && <Tick label={tr(`连同命名方式 ${customNaming}`, `Include the file naming ${customNaming}`)} checked={withNaming} onChange={setWithNaming} />}
        </div>
      </Popover>
    </>
  );
}
