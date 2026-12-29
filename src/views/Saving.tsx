import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CaretUpDown, Check, FolderOpen } from '@phosphor-icons/react';
import type { ConversionResult, UploadedFileItem } from '../../shared/types';
import { DEFAULT_NAMING_TEMPLATE, NAMING_TEMPLATE_PRESETS, formatOutputFilename, partsOfTemplate, templateFromWords, templateInWords } from '../../shared/namingTemplate';
import type { Converter, OutputMode } from '../hooks/useConverter';
import { getLang, tr } from '../i18n/lang';
import { Popover } from '../ui/layers';

export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

// The saved copy may have been numbered to avoid replacing another file.
export const savedFileName = ({ savedPath, outputName }: ConversionResult): string => savedPath?.split(/[\\/]/).pop() || outputName;

/** The folder a file lies in. */
export const parentFolder = (path: string): string => folderName(path.replace(/[\\/][^\\/]*$/, ''));

export function SaveChoice({ conv, onDone }: { conv: Converter; onDone?: () => void }) {
  const { outputMode, customOutputDir, defaultOutputDir } = conv;
  const choices: Array<[OutputMode, string, string]> = [
    ['source', tr('原文件旁边', 'Next to the original'), tr('每个结果放在它自己的原文件旁', 'Each result goes where its original is')],
    ['default', tr('Mutabo 文件夹', 'The Mutabo folder'), defaultOutputDir],
  ];
  if (customOutputDir) choices.push(['custom', folderName(customOutputDir), customOutputDir]);
  return (
    <div role="radiogroup" aria-label={tr('保存到', 'Save to')}>
      {choices.map(([mode, label, hint]) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={outputMode === mode}
          className="menu-item"
          onClick={() => {
            conv.setOutputMode(mode);
            onDone?.();
          }}
        >
          <Check size={16} weight="bold" className={outputMode === mode ? 'text-hue-ink' : 'invisible'} />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{label}</span>
            <span className="block truncate text-[13px] text-soft" title={hint}>
              {hint}
            </span>
          </span>
        </button>
      ))}
      <button
        type="button"
        className="menu-item font-medium"
        onClick={() => {
          void conv.pickOutputFolder();
          onDone?.();
        }}
      >
        <FolderOpen size={16} />
        {tr('选别的文件夹', 'Choose another folder')}
      </button>
    </div>
  );
}

/** A rule for names as it can be read: what is filled in lies in small boxes. */
function NameRule({ template }: { template: string }) {
  return (
    <span className="inline-flex max-w-full items-center overflow-hidden align-middle" title={templateInWords(template, getLang())}>
      {partsOfTemplate(template, getLang()).map((part, i) => (
        <span key={i} className={part.filled ? 'mx-px shrink-0 rounded-md bg-[color-mix(in_srgb,var(--ink)_10%,transparent)] px-1.5 text-[12px] leading-5' : 'whitespace-pre'}>
          {part.text}
        </span>
      ))}
    </span>
  );
}

/** Where a rule is typed, in the words of the interface. */
export function NamingField({ value, disabled, onChange }: { value: string; disabled?: boolean; onChange: (template: string) => void }) {
  const lang = getLang();
  const input = useRef<HTMLInputElement>(null);
  const shown = templateInWords(value, lang);
  // A part that was typed in the other language is replaced as soon as it is complete, which would put the cursor at the end
  const cursor = useRef<number>(null);
  useLayoutEffect(() => {
    if (cursor.current !== null) input.current?.setSelectionRange(cursor.current, cursor.current);
    cursor.current = null;
  }, [shown]);
  return (
    <input
      ref={input}
      className="field font-mono text-[13px]"
      disabled={disabled}
      value={shown}
      placeholder={templateInWords(DEFAULT_NAMING_TEMPLATE, lang)}
      onChange={({ target }) => {
        const next = templateFromWords(target.value);
        const words = templateInWords(next, lang);
        // What follows the cursor stays, but for the rest of a part that was completed from within
        const after = target.value.slice(target.selectionStart ?? undefined).replace(/^[a-zA-Z\u4e00-\u9fff]*(?=(?::0?\d+)?\})/, '');
        cursor.current = words === target.value ? null : words.length - templateInWords(templateFromWords(after), lang).length;
        onChange(next);
      }}
    />
  );
}

export function NamingChoice({ conv, sample }: { conv: Converter; sample?: UploadedFileItem | null }) {
  const template = conv.namingTemplate.trim() || DEFAULT_NAMING_TEMPLATE;
  const example = (t: string) =>
    formatOutputFilename(t, {
      originalName: sample?.originalName ?? tr('海报.png', 'poster.png'),
      targetExt: sample?.targetFormat ?? 'webp',
      sourceFormat: sample?.sourceFormat ?? 'png',
      width: sample?.metadata?.width ?? 1920,
      height: sample?.metadata?.height ?? 1080,
      seq: 1,
    });
  const parts: Array<[string, string]> = [
    ['{name}', tr('原名', 'Name')],
    ['{width}x{height}', tr('宽x高', 'Size')],
    ['{date}', tr('日期', 'Date')],
    ['{time}', tr('时间', 'Time')],
    ['{seq:03}', tr('序号', 'Number')],
  ];
  return (
    <div>
      <div role="radiogroup" aria-label={tr('文件命名', 'File names')}>
        {NAMING_TEMPLATE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            role="radio"
            aria-checked={template === preset.template}
            className="menu-item"
            onClick={() => conv.setNamingTemplate(preset.template)}
          >
            <Check size={16} weight="bold" className={template === preset.template ? 'text-hue-ink' : 'invisible'} />
            <span className="min-w-0 truncate">{example(preset.template)}</span>
          </button>
        ))}
      </div>
      <div className="mt-2 space-y-2 border-t border-line px-2.5 pb-2 pt-3">
        <label className="block space-y-1.5">
          <span className="font-medium">{tr('自己拼', 'Make your own')}</span>
          <NamingField value={conv.namingTemplate} onChange={conv.setNamingTemplate} />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {parts.map(([token, label]) => (
            <button key={token} type="button" className="chip" title={templateInWords(token, getLang())} onClick={() => conv.setNamingTemplate(`${conv.namingTemplate.trim()}${conv.namingTemplate.trim() ? '_' : ''}${token}`)}>
              {label}
            </button>
          ))}
        </div>
        <p className="truncate text-[13px] text-soft">{tr(`例如 ${example(template)}`, `Such as ${example(template)}`)}</p>
      </div>
    </div>
  );
}

function Row({ label, value, width, plain, children }: { label: string; value: ReactNode; width: number; plain?: boolean; children: (close: () => void) => ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        className={plain ? 'setting-row' : `flex min-h-9 w-full items-center gap-2 rounded-xl px-2.5 text-left transition-colors hover:bg-well ${open ? 'bg-well' : ''}`}
        onClick={() => setOpen(!open)}
      >
        <span className="shrink-0 text-soft">{label}</span>
        <span className={`min-w-0 flex-1 truncate text-right ${plain ? 'font-semibold text-ink' : 'font-medium'}`}>{value}</span>
        <CaretUpDown size={plain ? 12 : 14} weight="bold" className="shrink-0 text-soft" />
      </button>
      <Popover anchor={button} open={open} side="above" align="end" width={width} label={label} onClose={close}>
        {children(close)}
      </Popover>
    </>
  );
}

/** Where results go and what they are called, at the foot of the settings. */
export function SavingRows({ conv, sample, naming = true, plain }: { conv: Converter; sample?: UploadedFileItem | null; naming?: boolean; /** In line with settings that lie directly on the wing. */ plain?: boolean }) {
  const template = conv.namingTemplate.trim() || DEFAULT_NAMING_TEMPLATE;
  const preset = NAMING_TEMPLATE_PRESETS.find((p) => p.template === template);
  const where =
    conv.outputMode === 'source'
      ? tr('原文件旁边', 'Next to the original')
      : conv.outputMode === 'custom'
        ? folderName(conv.customOutputDir)
        : tr('Mutabo 文件夹', 'Mutabo folder');
  if (!window.mutaboDesktop && !naming) return null;
  return (
    <div className={plain ? '' : 'shrink-0 border-t border-line p-2.5'}>
      {window.mutaboDesktop && (
        <Row plain={plain} label={tr('保存到', 'Save to')} value={where} width={320}>
          {(close) => <SaveChoice conv={conv} onDone={close} />}
        </Row>
      )}
      {naming && (
        <Row plain={plain} label={tr('命名', 'Name')} value={preset ? tr(preset.labelZh, preset.labelEn) : <NameRule template={template} />} width={340}>
          {() => <NamingChoice conv={conv} sample={sample} />}
        </Row>
      )}
    </div>
  );
}
