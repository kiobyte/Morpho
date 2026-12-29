import { useCallback, useEffect, useRef, useState } from 'react';
import type { PipelineDefinition, PipelineRunResult, PipelineStep, PipelineStepEvent, PipelineStepType } from '../../shared/types';
import { BUILTIN_PIPELINE_TEMPLATES, MAX_PIPELINE_STEPS, PIPELINE_STEP_META_BY_TYPE } from '../../shared/pipeline';
import { tr } from '../i18n/lang';
import { runJob } from '../utils/live';
import { readFiles, type List, type Picked, type ReadFile } from '../utils/readFiles';
import { reasonOf } from '../utils/reason';
import { soundEngine } from '../utils/soundEngine';
import type { Converter } from './useConverter';

export type PipelineStore = ReturnType<typeof usePipeline>;
export type PipelineInput = Pick<ReadFile, 'id' | 'originalName' | 'sourceFormat' | 'category' | 'size' | 'previewUrl' | 'metadata' | 'sensitive'>;

const newStepId = () => `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const copySteps = (steps: PipelineStep[]) => steps.map((s) => ({ ...s, id: newStepId(), options: s.options && { ...s.options } }));

export const pipelineName = (p: PipelineDefinition): string => (p.nameEn ? tr(p.name, p.nameEn) : p.name);

/** An empty template clears it on update. Omitting the field would keep the previous value. */
export function pipelineForSave(name: string, steps: PipelineStep[], naming: string) {
  return { name: name.trim() || tr('没有名字的流水线', 'Untitled pipeline'), steps, namingTemplate: naming.trim() };
}

/** Lives in the app, so that a run goes on while another page is open. */
export function usePipeline(conv: Converter) {
  const [saved, setSaved] = useState<PipelineDefinition[]>([]);
  const [openId, setOpenId] = useState<string>(BUILTIN_PIPELINE_TEMPLATES[1].id);
  const [name, setNameState] = useState<string | null>(null);
  const [naming, setNamingState] = useState(BUILTIN_PIPELINE_TEMPLATES[1].namingTemplate ?? '');
  const [steps, setStepsState] = useState<PipelineStep[]>(() => copySteps(BUILTIN_PIPELINE_TEMPLATES[1].steps));
  const [dirty, setDirty] = useState(false);
  /** Changes that were not saved when another pipeline was opened; an empty id is that of a new one. */
  const [drafts, setDrafts] = useState<Map<string, { name: string | null; naming: string; steps: PipelineStep[] }>>(new Map());

  const [inputs, setInputs] = useState<PipelineInput[]>([]);
  const [readings, setReadings] = useState(0); // several selections can be read at once
  const reading = readings > 0;
  const setReading = (on: boolean) => setReadings((n) => n + (on ? 1 : -1));
  const [runId, setRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<Record<string, PipelineStepEvent>>({});
  const [result, setResult] = useState<PipelineRunResult | null>(null);
  const [error, setError] = useState('');

  const listRef = useRef<List>({ gone: false });
  const convRef = useRef(conv);
  convRef.current = conv;

  const open = [...saved, ...BUILTIN_PIPELINE_TEMPLATES].find((p) => p.id === openId);
  /** Templates have a name in each language until they are renamed. */
  const shownName = name ?? (open ? pipelineName(open) : '');

  const load = useCallback(async () => {
    const res = await fetch('/api/pipelines').catch(() => null);
    const data = res?.ok ? ((await res.json()) as { pipelines?: PipelineDefinition[] }) : null;
    if (data?.pipelines) setSaved(data.pipelines);
  }, []);
  useEffect(() => void load(), [load]);

  const forgetRun = () => {
    setEvents({});
    setResult(null);
    setError('');
  };

  const show = (p: PipelineDefinition | null) => {
    const id = p?.id ?? '';
    if (id !== openId || !id) {
      const next = new Map(drafts);
      if (dirty && id !== openId) next.set(openId, { name, naming, steps });
      const draft = id !== openId ? next.get(id) : undefined;
      next.delete(id);
      setDrafts(next);
      setOpenId(id);
      setNameState(draft ? draft.name : p ? null : '');
      setNamingState(draft?.naming ?? p?.namingTemplate ?? '');
      setStepsState(draft?.steps ?? (p ? copySteps(p.steps) : []));
      setDirty(Boolean(draft));
    }
    forgetRun();
  };
  const unsaved = new Set(dirty ? [...drafts.keys(), openId] : drafts.keys());

  /** Any change makes the last result one of something else. */
  const setSteps = (next: PipelineStep[] | ((prev: PipelineStep[]) => PipelineStep[])) => {
    setStepsState(next);
    setDirty(true);
    setEvents({});
    setError('');
  };
  const change = (id: string, patch: Partial<PipelineStep>) => setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const setOptions = (id: string, patch: Partial<NonNullable<PipelineStep['options']>>) =>
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, options: { ...s.options, ...patch } } : s)));
  const insert = (type: PipelineStepType, at: number): string | null => {
    if (steps.length >= MAX_PIPELINE_STEPS) return null;
    const { defaultStep } = PIPELINE_STEP_META_BY_TYPE[type];
    const step = { ...defaultStep, id: newStepId(), options: defaultStep.options && { ...defaultStep.options } };
    setSteps((prev) => [...prev.slice(0, at), step, ...prev.slice(at)]);
    soundEngine.playSnap();
    return step.id;
  };
  const remove = (id: string) => setSteps((prev) => prev.filter((s) => s.id !== id));
  const reorder = (ids: string[]) => setSteps((prev) => ids.map((id) => prev.find((s) => s.id === id)!).filter(Boolean));

  const fail = (err: unknown, otherwise: string) => convRef.current.showToast(reasonOf(err, otherwise), 'error');

  const save = async () => {
    const own = saved.some((p) => p.id === openId);
    try {
      const res = await fetch(own ? `/api/pipelines/${encodeURIComponent(openId)}` : '/api/pipelines', {
        method: own ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pipelineForSave(shownName, steps, naming)),
      });
      const data = (await res.json()) as { pipeline?: PipelineDefinition; error?: string };
      if (!res.ok || !data.pipeline) throw new Error(data.error);
      await load();
      setOpenId(data.pipeline.id);
      setNameState(null);
      setDirty(false);
      soundEngine.playSnap();
    } catch (err) {
      fail(err, tr('流水线没有保存', 'Could not save the pipeline'));
    }
  };

  const removeSaved = async (id: string) => {
    const res = await fetch(`/api/pipelines/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) return fail(null, tr('流水线没有删除', 'Could not delete the pipeline'));
    await load();
    if (openId === id) show(BUILTIN_PIPELINE_TEMPLATES[0]);
    setDrafts((prev) => new Map([...prev].filter(([draft]) => draft !== id)));
  };

  const addInputs = (files: PipelineInput[]) => {
    setInputs((prev) => [...prev, ...files.filter((f) => !prev.some((p) => p.id === f.id))]);
    forgetRun();
  };
  const addFiles = async (picked: Picked) => {
    setReading(true);
    try {
      const { files, skipped } = await readFiles(picked, addInputs, () => listRef.current);
      convRef.current.reportSkipped(files.length, skipped);
    } catch (err) {
      fail(err, tr('没能读取文件', 'Could not read the files'));
    } finally {
      setReading(false);
    }
  };
  const addSamples = async () => {
    setReading(true);
    try {
      const files = await Promise.all(
        [1, 2].map(() => fetch('/api/sample/sample-poster-png', { method: 'POST' }).then((r) => r.json() as Promise<{ file: PipelineInput }>))
      );
      addInputs(files.map((f) => f.file));
    } catch (err) {
      fail(err, tr('示例没有载入', 'Could not load the sample'));
    } finally {
      setReading(false);
    }
  };
  const removeInput = (id?: string) => {
    if (!id) {
      listRef.current.gone = true;
      listRef.current = { gone: false };
    }
    setInputs((prev) => (id ? prev.filter((f) => f.id !== id) : []));
    forgetRun();
  };

  const run = async () => {
    if (runId) return;
    const id = `prun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    forgetRun();
    setRunId(id);
    soundEngine.playClick(620);
    const onStep = (event: PipelineStepEvent) => setEvents((prev) => ({ ...prev, [event.stepId]: event }));
    try {
      const { outputMode, customOutputDir, recordResults } = convRef.current;
      const body = {
        uploadIds: inputs.map((f) => f.id),
        steps,
        pipelineName: shownName.trim() || undefined,
        namingTemplate: naming.trim() || undefined,
        runId: id,
        outputMode,
        customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
      };
      const res = await runJob('/api/pipelines/run', id, body, onStep);
      const data = (await res.json()) as { run?: PipelineRunResult; error?: string; cancelled?: boolean };
      if (data.cancelled) {
        setEvents({});
        return;
      }
      if (!res.ok || !data.run) throw new Error(data.error || tr('流水线没有跑完', 'The pipeline did not finish'));
      const { outputs } = data.run;
      setResult(data.run);
      // One result per file came from that file; otherwise from all of them together
      const sources = outputs.length === inputs.length ? inputs : [{ ...inputs[0], originalName: shownName }];
      // A saved result re-opened by path can be private even when it has a new upload ID.
      await recordResults(sources, inputs.some((input) => input.sensitive) ? outputs.map((r) => ({ ...r, sensitive: true })) : outputs);
      soundEngine.playComplete();
    } catch (err) {
      setError(reasonOf(err, String(err)));
    } finally {
      setRunId(null);
    }
  };

  const cancel = () => {
    if (runId) void fetch(`/api/cancel/${encodeURIComponent(runId)}`, { method: 'POST' }).catch(() => {});
  };

  return {
    saved,
    openId,
    isOwn: saved.some((p) => p.id === openId),
    name: shownName,
    setName: (next: string) => {
      setNameState(next);
      setDirty(true);
    },
    naming,
    setNaming: (next: string) => {
      setNamingState(next);
      setDirty(true);
    },
    steps,
    dirty,
    unsaved,
    show,
    change,
    setOptions,
    insert,
    remove,
    reorder,
    save,
    removeSaved,
    inputs,
    reading,
    addInputs,
    addFiles,
    addSamples,
    removeInput,
    running: runId !== null,
    events,
    result,
    error,
    run,
    cancel,
  };
}
