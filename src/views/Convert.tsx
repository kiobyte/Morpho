import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwise, ArrowsHorizontal, DownloadSimple, FolderOpen, Package, SquaresFour, Stop, Warning } from '@phosphor-icons/react';
import type { FormatDefinition, UploadedFileItem } from '../../shared/types';
import type { Converter, HistoryRecord } from '../hooks/useConverter';
import type { PresetStore } from '../hooks/usePresets';
import { FormIcon, MorphIcon } from '../form/FormIcon';
import { StageSlot } from '../form/StageCanvas';
import { categoryOf, labelOf } from '../form/formats';
import { stage } from '../form/stage';
import { groupTargets, type TargetGroup } from '../form/targets';
import { said, tr } from '../i18n/lang';
import { useAccent } from '../ui/accent';
import { InstallTool, TOOL_NAMES } from '../ui/InstallTool';
import { Popover } from '../ui/layers';
import { Digits, Island, Swap } from '../ui/motion';
import { describeChange, describeFile, formatBytes, seconds } from '../utils/formatUtils';
import { FileList, isBusy, isPending, pictureOf } from './FileList';
import { FormatWheel } from './FormatWheel';
import { OptionsPanel } from './OptionsPanel';
import { PresetMenu } from './PresetMenu';
import { SavingRows, folderName, parentFolder } from './Saving';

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
  const family = categoryOf(item.targetFormat);
  useAccent(family);

  return (
    <div className="flex h-full px-3 pb-3">
      <FileList conv={conv} selected={item} reaching={reaching} onAdd={onAdd} onMade={onMade} />
      <Center conv={conv} item={item} groups={groups} reaching={reaching} onInspect={onInspect} />
      <aside className="panel rise from-right relative z-10 flex max-h-full w-[304px] shrink-0 flex-col self-start" aria-label={tr('设置', 'Settings')}>
        <div className="flex h-[60px] shrink-0 items-center gap-2.5 pl-5 pr-3">
          <MorphIcon format={item.targetFormat} category={family} size={24} />
          <h2 className="heading min-w-0 flex-1 truncate">{tr(`${labelOf(item.targetFormat)} 设置`, `${labelOf(item.targetFormat)} settings`)}</h2>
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
        <fieldset disabled={isBusy(item)} className="edge-fade min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-1 transition-opacity disabled:opacity-60">
          <div key={`${item.id} ${item.targetFormat}`} className="bloom">
            <OptionsPanel item={item} capabilities={capabilities!} onChange={(patch) => conv.updateItemOptions(item.id, patch)} />
            {twins > 1 && (
              <button type="button" className="btn btn-plain mt-6 w-full" onClick={() => conv.copyOptionsToSimilar(item.id)}>
                {tr(`这些设置用于全部 ${twins} 个`, `Use these settings for all ${twins}`)}
              </button>
            )}
          </div>
        </fieldset>
        <SavingRows conv={conv} sample={item} />
      </aside>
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
  const formats = useMemo(() => groups.flatMap((g) => g.formats), [groups]);
  const target = formats.find((f) => f.id === item.targetFormat);
  const busy = isBusy(item);
  const done = item.status === 'done' && !item.paramsDirty && item.result;
  const facts = [labelOf(item.sourceFormat), formatBytes(item.size), ...describeFile(item.metadata)];
  const mismatch = item.detection?.extensionMismatch;

  return (
    <section className="relative flex min-w-0 flex-1 flex-col" aria-label={item.originalName}>
      <Swap id={item.id} block className="z-10 px-6 pt-1 text-center">
        <h1 className="copyable truncate text-[17px] font-bold" title={item.nativePath ?? item.originalName}>
          {item.originalName}
        </h1>
        <p className="flex flex-wrap justify-center gap-x-3 text-soft" title={item.detection && tr(item.detection.detailZh, item.detection.detailEn)}>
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
      </Swap>
      <StageSlot
        id={item.id}
        from={{ format: item.sourceFormat, category: item.category }}
        to={target ? { format: target.id, category: target.category } : null}
        progress={done ? 1 : item.status === 'converting' ? item.progress / 100 : 0}
        working={item.status === 'converting'}
        pictureFrom={pictureOf(item.sourceFormat, item.category, item.previewUrl)}
        pictureTo={done ? pictureOf(done.outputFormat, done.outputCategory, done.previewUrl) : null}
        reaching={reaching}
        className="-my-3 min-h-0 flex-1 cursor-grab active:cursor-grabbing"
      />
      <div className="rise relative z-10 px-2" style={{ '--d': 2 } as React.CSSProperties}>
        <FormatWheel
          formats={formats}
          value={item.targetFormat}
          disabled={busy}
          onChange={(id) => conv.setTargetFormatForItem(item.id, id)}
          onTurn={(position) => {
            const at = Math.floor(position);
            const [a, b] = [formats[at], formats[Math.min(formats.length - 1, at + 1)]];
            if (a && b) stage.between({ format: a.id, category: a.category }, { format: b.id, category: b.category }, position - at);
          }}
        />
      </div>
      <div className="@container relative z-10 h-[104px] shrink-0 px-4 pt-2" aria-live="polite">
        <Status conv={conv} item={item} target={target} groups={groups} onInspect={onInspect} />
      </div>
      <Dock conv={conv} item={item} />
    </section>
  );
}

/** Below the wheel: what the format is good for, then what happens, then what came of it. */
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
  const result = item.status === 'done' && !item.paramsDirty ? item.result : undefined;
  const state = isBusy(item) ? 'busy' : result ? `done ${result.jobId}` : item.status === 'error' ? 'error' : 'idle';
  return (
    <Swap id={`${item.id} ${state}`} block inner="flex w-full flex-col items-center gap-2.5 text-center">
      {isBusy(item) ? (
        <p className="max-w-full truncate pt-1 text-[15px] text-soft">{item.status === 'queued' ? tr('前面的完成后就开始', 'Starts when the ones before are done') : item.stageMessage}</p>
      ) : result ? (
        <Outcome conv={conv} item={item} result={result} onInspect={onInspect} />
      ) : item.status === 'error' && item.needs ? (
        <>
          <p className="max-w-[56ch]">
            {tr(`转这个要用 ${TOOL_NAMES[item.needs]}，这台电脑上还没有。装好后会接着转。`, `This needs ${TOOL_NAMES[item.needs]}, which is not on this computer yet. The conversion goes on once it is installed.`)}
          </p>
          <div className="flex flex-wrap items-start justify-center gap-1.5">
            <div>
              <InstallTool key={item.needs} tool={item.needs} onDone={conv.refreshCapabilities} />
            </div>
            <AllFormats conv={conv} item={item} groups={groups} />
          </div>
        </>
      ) : (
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
      )}
    </Swap>
  );
}

function Outcome({ conv, item, result, onInspect }: { conv: Converter; item: UploadedFileItem; result: NonNullable<UploadedFileItem['result']>; onInspect: (item: UploadedFileItem) => void }) {
  const change = describeChange(result.sourceSize, result.outputSize);
  const warnings = (result.warnings ?? []).map(said);
  // With a single file, the dock below already offers this
  const several = conv.items.length > 1;
  return (
    <>
      <p className="flex max-w-full flex-wrap items-baseline justify-center gap-x-3">
        <span className={`text-[24px] font-extrabold leading-tight tracking-[-0.01em] ${change.smaller ? 'text-good' : ''}`}>{change.text || tr('完成', 'Done')}</span>
        <span className="text-soft">
          {tr(
            `${formatBytes(result.sourceSize)} 变成 ${formatBytes(result.outputSize)}，用时 ${seconds(result.durationMs)}`,
            `${formatBytes(result.sourceSize)} to ${formatBytes(result.outputSize)} in ${seconds(result.durationMs)}`
          )}
        </span>
        {warnings.length > 0 && (
          <span className="line-clamp-1 max-w-full basis-full text-[13px] text-warn" title={warnings.join('\n')}>
            <Warning size={14} weight="fill" className="mr-1 inline align-[-2px]" />
            {warnings.join(' ')}
          </span>
        )}
      </p>
      <div className="flex max-w-full justify-center gap-1.5">
        <button type="button" className="btn btn-raised" onClick={() => onInspect(item)}>
          <ArrowsHorizontal size={16} />
          {tr('对比', 'Compare')}
        </button>
        {several &&
          (window.morphoDesktop && result.savedPath ? (
            <button type="button" className="btn btn-raised min-w-0 shrink" title={result.savedPath} onClick={() => void conv.revealOutput(result)}>
              <FolderOpen size={16} className="shrink-0" />
              <span className="truncate">{tr(`在 ${parentFolder(result.savedPath)} 中查看`, `Show in ${parentFolder(result.savedPath)}`)}</span>
            </button>
          ) : (
            <button type="button" className="btn btn-raised" onClick={() => void conv.saveOrDownloadResult(result)}>
              <DownloadSimple size={16} />
              {tr('下载', 'Download')}
            </button>
          ))}
        <button type="button" className="btn btn-raised" aria-label={tr('接着转换', 'Convert it again')} title={tr('接着转换', 'Convert it again')} onClick={() => void conv.chainOutputToInput(result.jobId)}>
          <ArrowClockwise size={16} />
          <span className="hidden @min-[370px]:inline">{tr('接着转换', 'Convert it again')}</span>
        </button>
      </div>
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
      <button ref={button} type="button" aria-expanded={open} className="btn btn-raised" onClick={() => setOpen(!open)}>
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

/** One thing at the foot of the page that is a button, then the progress, then what can be done with the results. */
function Dock({ conv, item }: { conv: Converter; item: UploadedFileItem }) {
  const pending = conv.items.filter(isPending);
  const busy = conv.items.filter(isBusy);
  const finished = conv.items.filter((i) => i.status === 'done' && !i.paramsDirty);

  // Everything that has been under way since the last time nothing was
  const run = useRef(new Set<string>());
  useEffect(() => {
    if (busy.length === 0) run.current.clear();
  }, [busy.length]);
  busy.forEach((i) => run.current.add(i.id));
  const taken = conv.items.filter((i) => run.current.has(i.id));
  const share = taken.length ? taken.reduce((sum, i) => sum + (isBusy(i) ? (i.status === 'converting' ? i.progress : 0) : 100), 0) / taken.length : 0;

  const state = busy.length > 0 ? 'busy' : pending.length > 0 || finished.length === 0 ? 'ready' : 'done';
  const round = 'h-[52px] rounded-full';
  return (
    <div className="rise from-below relative z-20 flex h-[68px] shrink-0 items-center justify-center" style={{ '--d': 4 } as React.CSSProperties}>
      <Island id={state} className="-m-6 p-6">
        {state === 'busy' ? (
          <div className={`panel relative w-[320px] overflow-hidden ${round}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}>
            <Progress share={share} left={busy.length} />
            <div aria-hidden="true" className="absolute inset-0 bg-hue text-on-hue transition-[clip-path] duration-500 ease-linear" style={{ clipPath: `inset(0 ${100 - share}% 0 0)` }}>
              <span className="shimmer absolute inset-0" />
              <Progress share={share} left={busy.length} />
            </div>
            <button
              type="button"
              className="btn absolute right-1.5 top-1.5 h-10 rounded-full bg-sheet px-4 text-ink shadow-[var(--raise)]"
              onClick={() => busy.forEach((i) => void conv.cancelItem(i.id))}
            >
              <Stop size={14} weight="fill" />
              {tr('停止', 'Stop')}
            </button>
          </div>
        ) : state === 'done' ? (
          <div className="flex items-center gap-2">
            {finished.length > 1 && (
              <button type="button" className={`btn btn-raised ${round} px-5`} onClick={() => void conv.downloadBatchZip()}>
                <Package size={18} />
                {tr('打包成 ZIP', 'Pack into a ZIP')}
              </button>
            )}
            {window.morphoDesktop && conv.outputMode !== 'source' ? (
              <button type="button" className={`btn btn-main ${round} px-7 text-[15px]`} onClick={() => void conv.openOutputDirectory()}>
                <FolderOpen size={18} />
                {tr(`打开 ${folderName(conv.outputMode === 'custom' ? conv.customOutputDir : conv.defaultOutputDir)}`, 'Open the folder')}
              </button>
            ) : (
              <button type="button" className={`btn btn-main ${round} px-7 text-[15px]`} onClick={() => finished[0].result && void conv.revealOutput((item.result ?? finished[0].result)!)}>
                {window.morphoDesktop ? <FolderOpen size={18} /> : <DownloadSimple size={18} />}
                {window.morphoDesktop ? tr('打开所在文件夹', 'Show in folder') : tr('下载', 'Download')}
              </button>
            )}
            <button type="button" className={`btn btn-raised ${round} w-[52px] px-0`} aria-label={tr('全部重新转换', 'Convert all again')} title={tr('全部重新转换', 'Convert all again')} onClick={() => void conv.reconvertAll()}>
              <ArrowClockwise size={18} />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {pending.length > 1 && isPending(item) && (
              <button type="button" className={`btn btn-raised ${round} px-5`} onClick={() => void conv.convertSingleItem(item)}>
                {tr('只转这个', 'Only this one')}
              </button>
            )}
            <button type="button" className={`btn btn-main ${round} px-8 text-[16px]`} title="Ctrl+Enter" onClick={() => void conv.convertAllPending()}>
              {pending.length > 1 ? (
                tr(`转换 ${pending.length} 个文件`, `Convert ${pending.length} files`)
              ) : (
                <span className="flex items-baseline gap-1.5">
                  {tr('转换成', 'Convert to')}
                  <Swap id={pending[0]?.targetFormat ?? ''}>{labelOf(pending[0]?.targetFormat ?? '')}</Swap>
                </span>
              )}
            </button>
          </div>
        )}
      </Island>
    </div>
  );
}

function Progress({ share, left }: { share: number; left: number }) {
  return (
    <div className="absolute inset-0 flex items-center gap-3 pl-6">
      <span className="flex items-baseline text-[22px] font-extrabold tracking-[-0.01em]">
        <Digits value={String(Math.round(share))} />
        <span className="text-[15px]">%</span>
      </span>
      {left > 1 && (
        <span className="flex items-baseline gap-1 font-medium opacity-80">
          {tr('还剩', '')} <Digits value={String(left)} /> {tr('个', 'to go')}
        </span>
      )}
    </div>
  );
}
