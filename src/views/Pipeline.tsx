import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, Reorder, motion, useDragControls } from 'motion/react';
import { ArrowsHorizontal, DotsSixVertical, DownloadSimple, FolderOpen, Plus, Stop, Trash, Warning, X } from '@phosphor-icons/react';
import type { ConversionResult, FormatCategory, PipelineDefinition, PipelineStep, PipelineStepEvent, PipelineStepType } from '../../shared/types';
import { BUILTIN_PIPELINE_TEMPLATES, MAX_PIPELINE_STEPS, PIPELINE_STEP_CATALOG, PIPELINE_STEP_META_BY_TYPE, summarizePipelineStep } from '../../shared/pipeline';
import type { Converter, HistoryRecord } from '../hooks/useConverter';
import { pipelineName, type PipelineStore } from '../hooks/usePipeline';
import { FormIcon } from '../form/FormIcon';
import { categoryOf } from '../form/formats';
import { getLang, plural, said, tr } from '../i18n/lang';
import { IconButton, Switch } from '../ui/controls';
import { Confirm, Popover } from '../ui/layers';
import { Digits, Island, SETTLE } from '../ui/motion';
import { useAccent } from '../ui/accent';
import { describeChange, formatBytes, seconds } from '../utils/formatUtils';
import { pickFiles, type Picked } from '../utils/readFiles';
import { pictureOf } from './FileList';
import { StepOptions } from './StepOptions';
import { NamingField, SavingRows, parentFolder } from './Saving';

interface PipelineProps {
  pipeline: PipelineStore;
  conv: Converter;
  reaching: boolean;
  dropRef: React.RefObject<((picked: Picked) => void) | null>;
  onInspect: (record: HistoryRecord) => void;
}

/** What comes out of a step, which is what its bead looks like. */
function formOfStep(step: PipelineStep): { format: string; category: FormatCategory } {
  const format = step.type === 'archive-pack' ? (step.archiveFormat ?? 'zip') : step.type.startsWith('pdf') || step.type === 'images-to-pdf' ? 'pdf' : (step.targetFormat ?? 'png');
  return { format, category: categoryOf(format) };
}

const titleOf = (type: PipelineStepType) => tr(PIPELINE_STEP_META_BY_TYPE[type].titleZh, PIPELINE_STEP_META_BY_TYPE[type].titleEn);

export function Pipeline({ pipeline, conv, reaching, dropRef, onInspect }: PipelineProps) {
  const { steps, inputs, running, result } = pipeline;
  const [selected, setSelected] = useState<string | null>(null);
  const step = steps.find((s) => s.id === selected) ?? steps[0];
  const active = steps.filter((s) => s.enabled !== false).length;
  useAccent(step ? formOfStep(step).category : null);

  const latest = useRef(pipeline);
  latest.current = pipeline;
  useEffect(() => {
    dropRef.current = (picked) => void latest.current.addFiles(picked);
    return () => {
      dropRef.current = null;
    };
  }, [dropRef]);

  const insert = (type: PipelineStepType, at: number) => {
    const id = pipeline.insert(type, at);
    if (id) setSelected(id);
  };

  return (
    <div className="flex h-full gap-3 px-3 pb-3">
      <Shelf pipeline={pipeline} />
      <section className="panel rise from-below relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden" style={{ '--d': 1 } as React.CSSProperties} aria-label={tr('流水线', 'Pipeline')}>
        <header className="flex shrink-0 items-center gap-2 px-6 pb-2 pt-5">
          <input
            aria-label={tr('流水线的名字', 'Name of the pipeline')}
            value={pipeline.name}
            maxLength={80}
            placeholder={tr('给它起个名字', 'Give it a name')}
            onChange={(e) => pipeline.setName(e.target.value)}
            className="-ml-2 min-w-0 flex-1 text-ellipsis rounded-xl bg-transparent px-2 py-0.5 text-[24px] font-extrabold tracking-[-0.01em] transition-colors max-[1160px]:text-[20px] placeholder:text-soft hover:bg-well focus:bg-well"
          />
          {(pipeline.dirty || !pipeline.isOwn) && steps.length > 0 && (
            <button type="button" className="btn btn-plain" onClick={() => void pipeline.save()}>
              {pipeline.isOwn ? tr('保存修改', 'Save changes') : tr('存为我的', 'Save as mine')}
            </button>
          )}
        </header>
        <div className="edge-fade min-h-0 flex-1 overflow-y-auto px-6 pb-28 pt-2">
          <Inputs pipeline={pipeline} conv={conv} reaching={reaching} />
          <Reorder.Group as="ol" axis="y" values={steps.map((s) => s.id)} onReorder={pipeline.reorder}>
            <AnimatePresence initial={false} mode="popLayout">
              {steps.map((s, i) => (
                <Bead
                  key={s.id}
                  step={s}
                  event={pipeline.events[s.id]}
                  selected={s.id === step?.id}
                  locked={running}
                  full={steps.length >= MAX_PIPELINE_STEPS}
                  onSelect={() => setSelected(s.id)}
                  onToggle={(enabled) => pipeline.change(s.id, { enabled })}
                  onRemove={() => pipeline.remove(s.id)}
                  onMove={(by) => {
                    const ids = steps.map((x) => x.id);
                    const [id] = ids.splice(i, 1);
                    ids.splice(Math.min(ids.length, Math.max(0, i + by)), 0, id);
                    pipeline.reorder(ids);
                  }}
                  onInsert={(type) => insert(type, i)}
                />
              ))}
            </AnimatePresence>
          </Reorder.Group>
          <Link done={Boolean(result)}>
            {!running && (
              <AddStep
                label={steps.length === 0 ? tr('加第一步', 'Add the first step') : tr('加一步', 'Add a step')}
                full={steps.length >= MAX_PIPELINE_STEPS}
                big
                onAdd={(type) => insert(type, steps.length)}
              />
            )}
          </Link>
          <Results pipeline={pipeline} conv={conv} onInspect={onInspect} />
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 bg-gradient-to-t from-sheet from-55% to-transparent pb-4 pt-12">
          {pipeline.error && (
            <p className="copyable pointer-events-auto line-clamp-2 max-w-[56ch] px-6 text-center text-bad" role="alert" title={said(pipeline.error)}>
              {said(pipeline.error)}
            </p>
          )}
          <Island id={running ? 'running' : 'ready'} className="pointer-events-auto -m-6 p-6">
            {running ? (
              <button type="button" className="btn btn-raised h-[52px] rounded-full px-7 text-[15px]" onClick={pipeline.cancel}>
                <Stop size={15} weight="fill" />
                {tr('停止', 'Stop')}
              </button>
            ) : (
              <button type="button" className="btn btn-main h-[52px] rounded-full px-8 text-[16px]" disabled={inputs.length === 0 || active === 0 || pipeline.reading} onClick={() => void pipeline.run()}>
                {inputs.length === 0 ? tr('先放文件', 'Add files first') : tr(`跑一遍 ${inputs.length} 个文件`, `Run ${plural(inputs.length, 'file')}`)}
              </button>
            )}
          </Island>
        </div>
      </section>
      <aside
        className="panel rise from-right relative z-10 flex max-h-full w-[304px] shrink-0 flex-col self-start max-[1160px]:w-[284px]"
        style={{ '--d': 2 } as React.CSSProperties}
        aria-label={tr('设置', 'Settings')}
      >
        {step ? (
          <>
            <div className="shrink-0 px-5 pb-3 pt-5">
              <h2 className="heading">{titleOf(step.type)}</h2>
              <p className="text-[13px] text-soft">{tr(PIPELINE_STEP_META_BY_TYPE[step.type].descZh, PIPELINE_STEP_META_BY_TYPE[step.type].descEn)}</p>
            </div>
            <fieldset disabled={running} className="edge-fade min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-1 transition-opacity disabled:opacity-60">
              <div key={step.id} className="bloom">
                <StepOptions step={step} onStep={(patch) => pipeline.change(step.id, patch)} onOptions={(patch) => pipeline.setOptions(step.id, patch)} />
              </div>
            </fieldset>
            <div className="shrink-0 border-t border-line px-5 py-4">
              <label className="block space-y-1.5">
                <span className="font-medium">{tr('结果怎么命名', 'How results are named')}</span>
                <NamingField disabled={running} value={pipeline.naming} onChange={pipeline.setNaming} />
              </label>
            </div>
          </>
        ) : (
          <p className="p-5 text-soft">{tr('加一步之后，在这里设置它。', 'Add a step, then set it up here.')}</p>
        )}
        <SavingRows conv={conv} naming={false} />
      </aside>
    </div>
  );
}

/** Own pipelines and the built-in ones, each shown as its string of beads. */
function Shelf({ pipeline }: { pipeline: PipelineStore }) {
  const [leaving, setLeaving] = useState<PipelineDefinition | null>(null);
  const row = (p: PipelineDefinition) => (
    <li key={p.id} className="group relative">
      <button
        type="button"
        aria-current={p.id === pipeline.openId}
        disabled={pipeline.running}
        title={p.description && tr(p.description, p.descriptionEn ?? p.description)}
        onClick={() => pipeline.show(p)}
        className={`relative w-full rounded-[14px] px-3 py-2.5 text-left -outline-offset-2 transition-colors ${p.id === pipeline.openId ? '' : 'hover:bg-[color-mix(in_srgb,var(--well)_60%,transparent)]'}`}
      >
        {p.id === pipeline.openId && <motion.span layoutId="open pipeline" transition={SETTLE} className="absolute inset-0 rounded-[14px] bg-well" />}
        <span className={`relative flex items-baseline gap-1.5 font-medium leading-snug ${p.builtin ? '' : 'pr-6'}`}>
          <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]" title={pipelineName(p)}>
            {pipelineName(p)}
          </span>
          {pipeline.unsaved.has(p.id) && <span className="shrink-0 text-[12px] font-normal text-warn">{tr('没保存', 'Not saved')}</span>}
        </span>
        <span className="relative mt-1.5 flex items-center">
          {p.steps.map((s, i) => (
            <span key={s.id} className="flex items-center" title={titleOf(s.type)}>
              {i > 0 && <span className="h-[1.5px] w-2.5 bg-edge" />}
              <FormIcon {...formOfStep(s)} size={20} />
            </span>
          ))}
        </span>
      </button>
      {!p.builtin && (
        <IconButton
          label={tr(`删除「${p.name}」`, `Delete "${p.name}"`)}
          className="absolute right-2 top-1.5 size-7 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
          onClick={() => setLeaving(p)}
        >
          <Trash size={15} />
        </IconButton>
      )}
    </li>
  );
  return (
    <div className="panel rise from-left relative z-10 flex max-h-full w-[264px] shrink-0 flex-col self-start max-[1160px]:w-[212px]">
      <div className="flex h-[60px] shrink-0 items-center pl-5 pr-2.5">
        <h1 className="heading flex-1">{tr('流水线', 'Pipelines')}</h1>
        <button type="button" className="btn btn-quiet min-h-[34px] rounded-[11px] px-2.5" disabled={pipeline.running} onClick={() => pipeline.show(null)}>
          <Plus size={15} weight="bold" />
          {tr('新建', 'New')}
        </button>
      </div>
      <div className="edge-fade min-h-0 flex-1 overflow-y-auto px-2 pb-2 [scrollbar-width:none]">
        {pipeline.saved.length > 0 && <ul className="mb-3 space-y-0.5">{pipeline.saved.map(row)}</ul>}
        <h2 className="px-3 py-1.5 text-[13px] text-soft">{tr('现成的', 'Ready made')}</h2>
        <ul className="space-y-0.5">{BUILTIN_PIPELINE_TEMPLATES.map(row)}</ul>
      </div>
      <Confirm
        open={leaving !== null}
        title={tr(`删除「${leaving?.name ?? ''}」？`, `Delete "${leaving?.name ?? ''}"?`)}
        text={tr('这条流水线和它的设置会消失，已经转换好的文件不受影响。', 'This pipeline and its settings will be gone. Files that were made with it stay.')}
        action={tr('删除', 'Delete')}
        onConfirm={() => void pipeline.removeSaved(leaving!.id)}
        onClose={() => setLeaving(null)}
      />
    </div>
  );
}

/** The thread between two beads. */
function Link({ done, children }: { done: boolean; children?: React.ReactNode }) {
  return (
    <div className="relative flex min-h-9 items-center pl-[58px]">
      <span aria-hidden="true" className={`absolute inset-y-0 left-[25px] w-[2.5px] transition-colors duration-500 ${done ? 'bg-hue' : 'bg-line'}`} />
      {children}
    </div>
  );
}

function Inputs({ pipeline, conv, reaching }: { pipeline: PipelineStore; conv: Converter; reaching: boolean }) {
  const { inputs, reading, running } = pipeline;
  const add = () => void pickFiles().then((picked) => picked && pipeline.addFiles(picked));
  return (
    <div className={`rounded-[18px] p-4 transition-[background-color,box-shadow,scale] duration-300 ease-out ${reaching ? 'scale-[1.012] bg-tint shadow-[0_0_0_2px_var(--hue)]' : 'bg-well'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="heading mr-auto">
          {reaching
            ? tr('松手就加进来', 'Let go to add them')
            : inputs.length > 0
              ? tr(`${inputs.length} 个文件`, plural(inputs.length, 'file'))
              : tr('把要处理的文件拖到这里', 'Drop the files to work on here')}
        </h2>
        {!running && (
          <>
            {inputs.length > 0 && (
              <button type="button" className="btn btn-quiet min-h-8 px-3 text-[13px] text-soft" onClick={() => pipeline.removeInput()}>
                {tr('清空', 'Clear')}
              </button>
            )}
            {inputs.length === 0 && conv.items.length > 0 && (
              <button type="button" className="btn btn-raised min-h-8 px-3 text-[13px]" onClick={() => pipeline.addInputs(conv.items)}>
                {tr(`用转换页的 ${conv.items.length} 个文件`, `Use the ${plural(conv.items.length, 'file')} from Convert`)}
              </button>
            )}
            {inputs.length === 0 && (
              <button type="button" className="btn btn-quiet min-h-8 px-3 text-[13px] text-soft" disabled={reading} onClick={() => void pipeline.addSamples()}>
                {tr('用示例图片', 'Use sample pictures')}
              </button>
            )}
            <button type="button" className="btn btn-raised min-h-8 px-3 text-[13px]" disabled={reading} onClick={add}>
              <Plus size={14} weight="bold" />
              {tr('选择文件', 'Choose files')}
            </button>
          </>
        )}
      </div>
      {inputs.length > 0 && (
        <ul className="mt-3 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
          {inputs.map((f) => (
            <li key={f.id} className="flex max-w-60 items-center gap-2 rounded-xl bg-sheet py-1 pl-1.5 pr-1">
              <FormIcon format={f.sourceFormat} category={f.category} size={26} picture={pictureOf(f.sourceFormat, f.category, f.previewUrl)} />
              <span className="min-w-0 truncate text-[13px]" title={f.originalName}>
                {f.originalName}
              </span>
              {!running && (
                <button
                  type="button"
                  aria-label={tr(`移除 ${f.originalName}`, `Remove ${f.originalName}`)}
                  className="grid size-6 shrink-0 place-items-center rounded-lg text-soft hover:bg-well hover:text-ink"
                  onClick={() => pipeline.removeInput(f.id)}
                >
                  <X size={12} weight="bold" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Bead({
  step,
  event,
  selected,
  locked,
  full,
  onSelect,
  onToggle,
  onRemove,
  onMove,
  onInsert,
}: {
  step: PipelineStep;
  event?: PipelineStepEvent;
  selected: boolean;
  locked: boolean;
  full: boolean;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
  onMove: (by: number) => void;
  onInsert: (type: PipelineStepType) => void;
}) {
  const drag = useDragControls();
  const off = step.enabled === false;
  const summary = summarizePipelineStep(step, getLang());
  const status = event?.status;
  const share = status === 'running' ? (event!.percent ?? 0) : status === 'done' ? 100 : 0;
  const skipped = event?.skippedFiles ?? [];

  return (
    <Reorder.Item
      as="li"
      value={step.id}
      dragListener={false}
      dragControls={drag}
      className="relative"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.12 } }}
      transition={SETTLE}
      whileDrag={{ scale: 1.02, zIndex: 2 }}
    >
      <Link done={Boolean(status)}>{!locked && <AddStep label={tr('在这里插一步', 'Insert a step here')} full={full} onAdd={onInsert} />}</Link>
      <div className={`group relative flex items-center gap-4 rounded-2xl py-1.5 pl-1 pr-2 transition-colors ${selected ? 'bg-tint' : 'hover:bg-well'}`} onClick={onSelect}>
        <span className={`relative size-[46px] shrink-0 transition-opacity ${off ? 'opacity-30' : ''}`}>
          <motion.span
            className="block"
            animate={status === 'running' ? { rotate: [0, 8, -8, 0] } : { rotate: 0 }}
            transition={status === 'running' ? { repeat: Infinity, duration: 1.8, ease: 'easeInOut' } : { duration: 0.2 }}
          >
            <FormIcon {...formOfStep(step)} size={46} muted={status === 'running'} />
            {status === 'running' && (
              <span className="absolute inset-0 transition-[clip-path] duration-300 ease-linear" style={{ clipPath: `inset(${100 - share}% -4px -4px -4px)` }}>
                <FormIcon {...formOfStep(step)} size={46} />
              </span>
            )}
          </motion.span>
        </span>
        <button
          type="button"
          aria-pressed={selected}
          className={`min-w-0 flex-1 rounded-lg text-left ${locked ? '' : 'group-hover:pr-9'} ${off ? 'text-soft' : ''}`}
          onKeyDown={(e) => {
            const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
            if (e.altKey && by && !locked) {
              e.preventDefault();
              onMove(by);
            }
          }}
        >
          <span className="block truncate font-semibold">{titleOf(step.type)}</span>
          <span className="block truncate text-[13px] text-soft" title={skipped.join('\n') || undefined}>
            {off
              ? tr('这一步不做', 'Left out')
              : status === 'running'
                ? tr(`正在处理 ${event!.inputCount} 个文件`, `Working on ${plural(event!.inputCount, 'file')}`)
                : status === 'skipped'
                  ? tr('没有适合这一步的文件，原样往下传', 'No file fits this step, all passed on as they are')
                  : status === 'error'
                    ? said(event!.error ?? event!.message)
                    : status === 'done'
                      ? tr(
                          `${event!.inputCount} 个进，${event!.outputCount ?? 1} 个出，用时 ${seconds(event!.durationMs ?? 0)}${skipped.length ? `，${skipped.length} 个不适用` : ''}`,
                          `${event!.inputCount} in, ${event!.outputCount ?? 1} out in ${seconds(event!.durationMs ?? 0)}${skipped.length ? `, ${skipped.length} did not fit` : ''}`
                        )
                      : summary}
          </span>
        </button>
        {status === 'running' && event!.percent !== undefined && <Digits value={`${Math.round(event!.percent)}%`} className="name text-[17px]" />}
        {status === 'error' && <Warning size={20} weight="fill" className="text-bad" />}
        {!locked && (
          <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
            <IconButton
              label={tr('去掉这一步', 'Remove this step')}
              className="-ml-9 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 group-has-[button:focus-visible]:opacity-100"
              onClick={onRemove}
            >
              <Trash size={16} />
            </IconButton>
            <span className="px-1">
              <Switch label={tr(`使用“${titleOf(step.type)}”`, `Use "${titleOf(step.type)}"`)} checked={!off} onChange={onToggle} />
            </span>
            <span
              title={tr('拖动调整顺序，也可以按 Alt 加上下键', 'Drag to reorder, or use Alt with the arrow keys')}
              className="grid h-9 w-6 cursor-grab touch-none place-items-center text-edge hover:text-ink"
              onPointerDown={(e) => drag.start(e)}
            >
              <DotsSixVertical size={18} weight="bold" />
            </span>
          </div>
        )}
      </div>
    </Reorder.Item>
  );
}

function AddStep({ label, full, big, onAdd }: { label: string; full: boolean; big?: boolean; onAdd: (type: PipelineStepType) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (full) {
    return big ? <p className="py-2 text-soft">{tr(`最多 ${MAX_PIPELINE_STEPS} 步，已经满了`, `${MAX_PIPELINE_STEPS} steps are the most there can be`)}</p> : null;
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        title={label}
        onClick={() => setOpen(!open)}
        className={
          big
            ? 'btn btn-plain my-3'
            : `absolute left-[15px] top-1/2 grid size-[23px] -translate-y-1/2 place-items-center rounded-full border-[2.5px] border-line bg-sheet text-soft transition-[transform,border-color,color] duration-150 hover:scale-115 hover:border-hue hover:text-hue-ink ${open ? 'scale-115 border-hue text-hue-ink' : ''}`
        }
      >
        <Plus size={big ? 15 : 11} weight="bold" />
        {big && label}
      </button>
      <Popover anchor={button} open={open} width={380} label={label} onClose={() => setOpen(false)}>
        {PIPELINE_STEP_CATALOG.map((meta) => (
          <button
            key={meta.type}
            type="button"
            className="menu-item"
            onClick={() => {
              onAdd(meta.type);
              setOpen(false);
            }}
          >
            <FormIcon {...formOfStep({ ...meta.defaultStep, id: '' })} size={30} />
            <span className="min-w-0">
              <span className="block font-medium">{tr(meta.titleZh, meta.titleEn)}</span>
              <span className="block text-[13px] leading-snug text-soft">{tr(meta.descZh, meta.descEn)}</span>
            </span>
          </button>
        ))}
      </Popover>
    </>
  );
}

function Results({ pipeline, conv, onInspect }: { pipeline: PipelineStore; conv: Converter; onInspect: (record: HistoryRecord) => void }) {
  const { result, inputs } = pipeline;
  const box = useRef<HTMLDivElement>(null);
  // Below the steps, where it may be out of sight
  useEffect(() => {
    if (result) box.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [result]);
  return (
    <AnimatePresence>
      {result && (
        <motion.div ref={box} className="scroll-mb-28" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.28, ease: [0.23, 1, 0.32, 1] }}>
          <h2 className="pb-2 text-[21px] font-extrabold tracking-[-0.01em]">
            {tr(`得到 ${result.outputs.length} 个文件，用时 ${seconds(result.totalDurationMs)}`, `${plural(result.outputs.length, 'file')} in ${seconds(result.totalDurationMs)}`)}
          </h2>
          {result.failedFiles.map(({ name, error }, i) => (
            <p key={i} className="copyable pb-2 text-bad">
              {tr(`${name} 没有转好：${said(error)}`, `${name} was not converted: ${said(error)}`)}
            </p>
          ))}
          {result.skippedFiles.length > 0 && (
            <p className="pb-2 text-warn">
              {tr(
                `没有适合 ${result.skippedFiles.join('、')} 的步骤，${result.skippedFiles.length > 1 ? '它们' : '它'}没有被处理。`,
                `No step fits ${result.skippedFiles.join(', ')}, left as they are.`
              )}
            </p>
          )}
          <ul>
            {result.outputs.map((out) => (
              <Output key={out.jobId} out={out} conv={conv} onInspect={() => onInspect(recordOf(out, inputs, pipeline.name))} />
            ))}
          </ul>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function recordOf(out: ConversionResult, inputs: PipelineStore['inputs'], name: string): HistoryRecord {
  const from = inputs[0];
  return {
    id: out.jobId,
    uploadId: from?.id ?? out.jobId,
    originalName: inputs.length === 1 ? from.originalName : name,
    sourceFormat: from?.sourceFormat ?? out.outputFormat,
    sourceCategory: from?.category ?? out.outputCategory,
    sourcePreviewUrl: inputs.length === 1 ? from.previewUrl : undefined,
    result: out,
    completedAt: Date.now(),
  };
}

function Output({ out, conv, onInspect }: { out: ConversionResult; conv: Converter; onInspect: () => void }) {
  const change = describeChange(out.sourceSize, out.outputSize);
  return (
    <li className="flex items-center gap-3 rounded-2xl py-1.5 pl-1 pr-2 hover:bg-well">
      <FormIcon format={out.outputFormat} category={out.outputCategory} size={42} picture={pictureOf(out.outputFormat, out.outputCategory, out.previewUrl)} />
      <div className="min-w-0 flex-1">
        <p className="copyable truncate font-medium" title={out.savedPath}>
          {out.outputName}
        </p>
        <p className="truncate text-[13px] text-soft">
          {formatBytes(out.outputSize)}
          {change.text && tr(`，${change.text}`, `, ${change.text}`)}
          {out.savedPath && tr(`，在 ${parentFolder(out.savedPath)}`, `, in ${parentFolder(out.savedPath)}`)}
        </p>
        {out.warnings?.map((w) => (
          <p key={w} className="text-[13px] text-warn">
            {said(w)}
          </p>
        ))}
      </div>
      <IconButton label={tr('查看', 'View')} onClick={onInspect}>
        <ArrowsHorizontal size={18} />
      </IconButton>
      {window.mutaboDesktop && out.savedPath ? (
        <IconButton label={tr('打开所在文件夹', 'Show in folder')} onClick={() => void conv.revealOutput(out)}>
          <FolderOpen size={18} />
        </IconButton>
      ) : (
        <IconButton label={tr('下载', 'Download')} onClick={() => void conv.saveOrDownloadResult(out)}>
          <DownloadSimple size={18} />
        </IconButton>
      )}
    </li>
  );
}
