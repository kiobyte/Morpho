import { useMemo, useRef, useState } from 'react';
import { ArrowClockwise, ArrowsHorizontal, DownloadSimple, FolderOpen, Package, Play, SquaresFour, Stop, Warning } from '@phosphor-icons/react';
import type { FormatDefinition, UploadedFileItem } from '../../shared/types';
import type { Converter, HistoryRecord } from '../hooks/useConverter';
import type { PresetStore } from '../hooks/usePresets';
import { FormStage, type StageHandle } from '../form/FormStage';
import { FormIcon } from '../form/FormIcon';
import { categoryOf, labelOf } from '../form/formats';
import { groupTargets, type TargetGroup } from '../form/targets';
import { said, tr } from '../i18n/lang';
import { IconButton } from '../ui/controls';
import { InstallTool, TOOL_NAMES } from '../ui/InstallTool';
import { Popover } from '../ui/layers';
import { useSize } from '../ui/useSize';
import { describeChange, describeFile, formatBytes, seconds } from '../utils/formatUtils';
import { FileList, isBusy, isPending, pictureOf } from './FileList';
import { FormatWheel } from './FormatWheel';
import { OptionsPanel } from './OptionsPanel';
import { PresetMenu } from './PresetMenu';
import { SavingBar, folderName, parentFolder } from './Saving';

export interface ConvertProps {
  conv: Converter;
  presets: PresetStore;
  /** Files are being dragged over the window. */
  reaching: boolean;
  shortcut?: string;
  onAdd: () => void;
  onInspect: (item: UploadedFileItem) => void;
  onMade: (record: HistoryRecord) => void;
}

export function Convert({ conv, presets, reaching, shortcut, onAdd, onInspect, onMade }: ConvertProps) {
  const item = conv.selectedItem!;
  const { capabilities } = conv;
  const targets = useMemo(() => capabilities!.conversionMap[item.sourceFormat] ?? [], [capabilities, item.sourceFormat]);
  const groups = useMemo(() => groupTargets(item.sourceFormat, item.category, targets), [item.sourceFormat, item.category, targets]);
  const similar = conv.items.filter((i) => i.category === item.category);
  const twins = similar.filter((i) => i.targetFormat === item.targetFormat).length;

  return (
    <div className="flex h-full pb-3 pr-3">
      <FileList conv={conv} selected={item} onAdd={onAdd} onMade={onMade} />
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[28px] bg-sheet" aria-label={item.originalName}>
        <div className="flex min-h-0 flex-1">
          <Center conv={conv} item={item} groups={groups} reaching={reaching} onInspect={onInspect} />
          <aside className="flex w-[312px] shrink-0 flex-col border-l border-line" aria-label={tr('设置', 'Settings')}>
            <div className="flex h-16 shrink-0 items-center justify-between gap-3 pl-6 pr-4">
              <h2 className="heading truncate">{tr(`${labelOf(item.targetFormat)} 设置`, `${labelOf(item.targetFormat)} settings`)}</h2>
              <PresetMenu
                item={item}
                presets={presets.presets}
                allowedTargets={targets}
                categoryOf={categoryOf}
                similar={similar.length}
                namingTemplate={conv.namingTemplate}
                shortcut={shortcut}
                onApply={(preset, scope) => conv.applyUserPreset(preset, scope, item.id)}
                onCreate={async (input) => {
                  try {
                    const made = await presets.createPreset(input);
                    if (made) conv.showToast(tr(`预设「${made.name}」已保存`, `Preset "${made.name}" saved`), 'success');
                    return Boolean(made);
                  } catch (err) {
                    conv.showToast(err instanceof Error ? err.message : tr('预设没有保存', 'Could not save the preset'), 'error');
                    return false;
                  }
                }}
                onDelete={(id) => void presets.deletePreset(id)}
              />
            </div>
            <fieldset disabled={isBusy(item)} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-1 disabled:opacity-60">
              <OptionsPanel key={`${item.id} ${item.targetFormat}`} item={item} capabilities={capabilities!} onChange={(patch) => conv.updateItemOptions(item.id, patch)} />
              {twins > 1 && (
                <button type="button" className="btn btn-plain mt-6 w-full" onClick={() => conv.copyOptionsToSimilar(item.id)}>
                  {tr(`这些设置用于全部 ${twins} 个`, `Use these settings for all ${twins}`)}
                </button>
              )}
            </fieldset>
          </aside>
        </div>
        <Bar conv={conv} item={item} />
      </section>
    </div>
  );
}

function Center({
  conv,
  item,
  groups,
  reaching,
  onInspect,
}: {
  conv: Converter;
  item: UploadedFileItem;
  groups: TargetGroup[];
  reaching: boolean;
  onInspect: (item: UploadedFileItem) => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle>(null);
  const { width, height } = useSize(area);
  const formats = useMemo(() => groups.flatMap((g) => g.formats), [groups]);
  const target = formats.find((f) => f.id === item.targetFormat);
  const busy = isBusy(item);
  const done = item.status === 'done' && !item.paramsDirty && item.result;
  const facts = [labelOf(item.sourceFormat), formatBytes(item.size), ...describeFile(item.metadata)];
  const mismatch = item.detection?.extensionMismatch;
  // The form fills about 70% of its canvas, so that it can swing
  const size = Math.max(160, Math.round(Math.min(width * 1.06, height * 1.23, 720)));

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="relative z-10 px-7 pt-5">
        <h1 className="copyable truncate text-[18px] font-bold" title={item.nativePath ?? item.originalName}>
          {item.originalName}
        </h1>
        <p className="flex flex-wrap gap-x-3 text-soft" title={item.detection && tr(item.detection.detailZh, item.detection.detailEn)}>
          {facts.map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
        </p>
        {mismatch && (
          <p className="text-warn">
            {tr(
              `后缀写的是 .${item.detection!.originalExtension}，里面其实是 ${labelOf(item.sourceFormat)}`,
              `Named .${item.detection!.originalExtension}, but it is really ${labelOf(item.sourceFormat)}`
            )}
          </p>
        )}
        {item.chainFrom && <p className="truncate text-soft">{tr(`由 ${item.chainFrom.parentName} 转换而来`, `Made from ${item.chainFrom.parentName}`)}</p>}
      </header>
      <div ref={area} className="relative min-h-0 flex-1">
        {width > 0 && (
          <FormStage
            ref={stage}
            id={item.id}
            from={{ format: item.sourceFormat, category: item.category }}
            to={target ? { format: target.id, category: target.category } : null}
            progress={done ? 1 : item.status === 'converting' ? item.progress / 100 : 0}
            pictureFrom={pictureOf(item.sourceFormat, item.category, item.previewUrl)}
            pictureTo={done ? pictureOf(done.outputFormat, done.outputCategory, done.previewUrl) : null}
            reaching={reaching}
            size={size}
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
          />
        )}
      </div>
      <div className="relative z-10 px-5">
        <FormatWheel
          formats={formats}
          value={item.targetFormat}
          disabled={busy}
          onChange={(id) => conv.setTargetFormatForItem(item.id, id)}
          onTurn={(position) => {
            const at = Math.floor(position);
            const [a, b] = [formats[at], formats[Math.min(formats.length - 1, at + 1)]];
            if (a && b) stage.current?.between({ format: a.id, category: a.category }, { format: b.id, category: b.category }, position - at);
          }}
        />
      </div>
      <div className="@container relative z-10 flex min-h-[116px] shrink-0 flex-col items-center gap-2 px-5 pb-2 pt-2 text-center" aria-live="polite">
        <Status conv={conv} item={item} target={target} groups={groups} onInspect={onInspect} />
      </div>
    </div>
  );
}

/** Below the wheel: what the format is good for, then how far it is, then what came of it. */
function Status({
  conv,
  item,
  target,
  groups,
  onInspect,
}: {
  conv: Converter;
  item: UploadedFileItem;
  target?: FormatDefinition;
  groups: TargetGroup[];
  onInspect: (item: UploadedFileItem) => void;
}) {
  if (isBusy(item)) {
    return (
      <>
        <p className="name text-[30px] leading-tight">{item.status === 'queued' ? tr('排队中', 'Waiting') : `${Math.round(item.progress)}%`}</p>
        <p className="max-w-full truncate text-soft">{item.status === 'queued' ? tr('前面的完成后就开始', 'Starts when the ones before are done') : item.stageMessage}</p>
      </>
    );
  }
  const result = item.status === 'done' && !item.paramsDirty ? item.result : undefined;
  if (result) {
    const change = describeChange(result.sourceSize, result.outputSize);
    const warnings = (result.warnings ?? []).map(said);
    return (
      <>
        <p className="flex flex-wrap items-baseline justify-center gap-x-3">
          <span className={`text-[24px] font-extrabold leading-tight ${change.smaller ? 'text-good' : ''}`}>{change.text || tr('完成', 'Done')}</span>
          <span className="text-soft">
            {tr(
              `${formatBytes(result.sourceSize)} 变成 ${formatBytes(result.outputSize)}，用时 ${seconds(result.durationMs)}`,
              `${formatBytes(result.sourceSize)} to ${formatBytes(result.outputSize)} in ${seconds(result.durationMs)}`
            )}
          </span>
        </p>
        {warnings.length > 0 && (
          <p className="line-clamp-1 max-w-full text-[13px] text-warn" title={warnings.join('\n')}>
            <Warning size={14} weight="fill" className="mr-1 inline align-[-2px]" />
            {warnings.join(' ')}
          </p>
        )}
        <div className="flex max-w-full justify-center gap-1.5">
          <button type="button" className="btn btn-plain" onClick={() => onInspect(item)}>
            <ArrowsHorizontal size={16} />
            {tr('对比', 'Compare')}
          </button>
          {window.morphoDesktop && result.savedPath ? (
            <button type="button" className="btn btn-plain min-w-0 shrink" title={result.savedPath} onClick={() => void conv.revealOutput(result)}>
              <FolderOpen size={16} className="shrink-0" />
              <span className="truncate">{tr(`在 ${parentFolder(result.savedPath)} 中查看`, `Show in ${parentFolder(result.savedPath)}`)}</span>
            </button>
          ) : (
            <button type="button" className="btn btn-plain" onClick={() => void conv.saveOrDownloadResult(result)}>
              <DownloadSimple size={16} />
              {tr('下载', 'Download')}
            </button>
          )}
          <button type="button" className="btn btn-plain" aria-label={tr('接着转换', 'Convert it again')} title={tr('接着转换', 'Convert it again')} onClick={() => void conv.chainOutputToInput(result.jobId)}>
            <ArrowClockwise size={16} />
            <span className="hidden @min-[370px]:inline">{tr('接着转换', 'Convert it again')}</span>
          </button>
        </div>
      </>
    );
  }
  if (item.status === 'error' && item.needs) {
    const name = TOOL_NAMES[item.needs];
    return (
      <>
        <p className="max-w-[56ch]">{tr(`转这个要用 ${name}，这台电脑上还没有。装好后会接着转。`, `This needs ${name}, which is not on this computer yet. The conversion goes on once it is installed.`)}</p>
        <div className="flex flex-wrap items-start justify-center gap-1.5">
          <div>
            <InstallTool key={item.needs} tool={item.needs} onDone={conv.refreshCapabilities} />
          </div>
          <AllFormats conv={conv} item={item} groups={groups} />
        </div>
      </>
    );
  }
  return (
    <>
      {item.status === 'error' ? (
        <p className="copyable line-clamp-2 max-w-[56ch] text-bad" title={item.error && said(item.error)}>
          {item.error && said(item.error)}
        </p>
      ) : (
        <p className="line-clamp-2 max-w-[44ch] text-soft">{target && tr(target.descriptionZh, target.descriptionEn)}</p>
      )}
      <AllFormats conv={conv} item={item} groups={groups} />
    </>
  );
}

function AllFormats({ conv, item, groups }: { conv: Converter; item: UploadedFileItem; groups: TargetGroup[] }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const pick = (id: string) => {
    conv.setTargetFormatForItem(item.id, id);
    setOpen(false);
  };
  const pdfTools = item.sourceFormat === 'pdf' && groups.some((g) => g.formats.some((f) => f.id === 'pdf'));
  return (
    <>
      <button ref={button} type="button" aria-expanded={open} className="btn btn-plain" onClick={() => setOpen(!open)}>
        <SquaresFour size={16} />
        {tr(`全部 ${groups.reduce((n, g) => n + g.formats.length, 0)} 种`, `All ${groups.reduce((n, g) => n + g.formats.length, 0)} formats`)}
      </button>
      <Popover anchor={button} open={open} side="above" align="center" width={480} label={tr('选择格式', 'Choose a format')} onClose={() => setOpen(false)}>
        <div className="space-y-3 p-2">
          {pdfTools && (
            <div className="flex gap-2">
              {(['compress', 'split'] as const).map((pdfOperation) => (
                <button
                  key={pdfOperation}
                  type="button"
                  className="btn btn-plain flex-1"
                  onClick={() => {
                    pick('pdf');
                    conv.updateItemOptions(item.id, { pdfOperation });
                  }}
                >
                  {pdfOperation === 'compress' ? tr('压缩这份 PDF', 'Compress this PDF') : tr('拆分这份 PDF', 'Split this PDF')}
                </button>
              ))}
            </div>
          )}
          {groups.map((group) => (
            <div key={group.title}>
              <h3 className="px-1.5 pb-1 text-[13px] text-soft">{group.title}</h3>
              <div className="grid grid-cols-4 gap-1">
                {group.formats.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    data-active={f.id === item.targetFormat}
                    title={tr(f.descriptionZh, f.descriptionEn)}
                    className="menu-item gap-2 px-2"
                    onClick={() => pick(f.id)}
                  >
                    <FormIcon format={f.id} category={f.category} size={24} />
                    <span className="name truncate text-[13px]" style={{ fontStretch: f.label.length > 6 ? '72%' : undefined }}>
                      {f.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** Where to, under which name, and go. */
function Bar({ conv, item }: { conv: Converter; item: UploadedFileItem }) {
  const pending = conv.items.filter(isPending);
  const busy = conv.items.filter(isBusy);
  const finished = conv.items.filter((i) => i.status === 'done' && !i.paramsDirty);
  const allDone = busy.length === 0 && pending.length === 0 && finished.length > 0;

  return (
    <footer className="flex h-[68px] shrink-0 items-center justify-between gap-3 border-t border-line pl-4 pr-4">
      <SavingBar conv={conv} sample={item} />
      <div className="flex shrink-0 items-center gap-2">
        {busy.length > 0 ? (
          <>
            <span className="px-2 text-soft">
              {tr(`还剩 ${busy.length} 个`, `${busy.length} to go`)}
            </span>
            <button type="button" className="btn btn-plain h-11 rounded-full px-6" onClick={() => busy.forEach((i) => void conv.cancelItem(i.id))}>
              <Stop size={15} weight="fill" />
              {tr('停止', 'Stop')}
            </button>
          </>
        ) : allDone ? (
          <>
            <IconButton label={tr('全部重新转换', 'Convert all again')} onClick={() => void conv.reconvertAll()}>
              <ArrowClockwise size={18} />
            </IconButton>
            {finished.length > 1 && (
              <button type="button" className="btn btn-plain h-11 rounded-full px-5" onClick={() => void conv.downloadBatchZip()}>
                <Package size={17} />
                {tr('打包成 ZIP', 'Pack into a ZIP')}
              </button>
            )}
            {window.morphoDesktop && conv.outputMode !== 'source' ? (
              <button type="button" className="btn btn-main h-11 rounded-full px-6" onClick={() => void conv.openOutputDirectory()}>
                <FolderOpen size={17} />
                {tr(`打开 ${folderName(conv.outputMode === 'custom' ? conv.customOutputDir : conv.defaultOutputDir)}`, 'Open the folder')}
              </button>
            ) : (
              <button type="button" className="btn btn-main h-11 rounded-full px-6" onClick={() => finished[0].result && void conv.revealOutput((item.result ?? finished[0].result)!)}>
                {window.morphoDesktop ? <FolderOpen size={17} /> : <DownloadSimple size={17} />}
                {window.morphoDesktop ? tr('打开所在文件夹', 'Show in folder') : tr('下载', 'Download')}
              </button>
            )}
          </>
        ) : (
          <>
            {pending.length > 1 && isPending(item) && (
              <button type="button" className="btn btn-quiet h-11 rounded-full px-5" onClick={() => void conv.convertSingleItem(item)}>
                {tr('只转这个', 'Only this one')}
              </button>
            )}
            <button type="button" className="btn btn-main h-11 rounded-full px-7 text-[15px]" title="Ctrl+Enter" onClick={() => void conv.convertAllPending()}>
              <Play size={15} weight="fill" />
              {pending.length > 1
                ? tr(`转换 ${pending.length} 个文件`, `Convert ${pending.length} files`)
                : tr(`转换成 ${labelOf(pending[0]?.targetFormat ?? '')}`, `Convert to ${labelOf(pending[0]?.targetFormat ?? '')}`)}
            </button>
          </>
        )}
      </div>
    </footer>
  );
}
