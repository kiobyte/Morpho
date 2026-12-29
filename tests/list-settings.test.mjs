// Files in the list: what was set stays when the format changes, and one file can be the model for all others of its kind.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'vite';
import { PipelineEngine } from '../dist-server/server/engines/pipelineEngine.js';
import { createConverter } from './helpers/convert.mjs';
import { FORMAT_REGISTRY } from '../dist-server/server/registry/formats.js';
import { audioBitratesFor, sampleRatesFor, videoCodecsFor } from '../dist-server/shared/mediaLimits.js';

describe('Settings of the files in the list', () => {
  let vite;
  let withTarget;
  let similarTo;
  let differs;
  let makeDefaultOptions;
  const KINDS = { webp: 'image', png: 'image', avif: 'image', pdf: 'document', mp4: 'video', gif: 'image' };
  const kindOf = (format) => KINDS[format];
  const capabilities = { conversionMap: { jpg: ['webp', 'png', 'avif', 'pdf'], bmp: ['webp', 'pdf'], mp4: ['gif', 'mp4'] } };
  const file = (id, more = {}) => ({ id, originalName: `${id}.jpg`, sourceFormat: 'jpg', category: 'image', targetFormat: 'webp', options: { quality: 84 }, status: 'idle', progress: 0, ...more });

  before(async () => {
    globalThis.window ??= new EventTarget();
    vite = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
    ({ withTarget, similarTo, differs, makeDefaultOptions } = await vite.ssrLoadModule('/src/hooks/useConverter.ts'));
  });
  after(() => vite.close());

  it('stores only the history and preview amounts stated in both languages of the privacy policy', async () => {
    const { compactHistory } = await vite.ssrLoadModule('/src/hooks/useConverter.ts');
    const text = 'x'.repeat(3100);
    const records = compactHistory(Array.from({ length: 1001 }, (_, id) => ({ id, sourceTextSnippet: text, result: { textPreview: text } })));
    assert.equal(records.length, 1000);
    assert.equal(records.at(-1).id, 999);
    for (const [i, record] of records.entries()) {
      const preview = i < 100 ? text.slice(0, 3000) : undefined;
      assert.equal(record.sourceTextSnippet, preview);
      assert.equal(record.result.textPreview, preview);
    }
    const policy = await fs.readFile('PRIVACY.md', 'utf8');
    assert.match(policy, /转换记录.*1000 条.*100 条.*3000 个字符/);
    assert.match(policy, /Conversion history.*1000 recent entries.*100 entries.*3000 characters/);
  });

  it('sends an empty template when cleared and keeps it cleared after reopening the pipeline', async (t) => {
    const { pipelineForSave } = await vite.ssrLoadModule('/src/hooks/usePipeline.ts');
    const converter = await createConverter('template');
    t.after(() => converter.dispose());
    const open = () => new PipelineEngine(converter.work, converter.manager);
    const engine = open();
    const steps = [{ id: 's1', type: 'image-convert', targetFormat: 'webp' }];
    const { id } = await engine.create(pipelineForSave('mine', steps, '{name}_old'));
    assert.equal((await engine.update(id, { name: 'renamed' })).namingTemplate, '{name}_old');
    const patch = JSON.parse(JSON.stringify(pipelineForSave('mine', steps, '  ')));
    await engine.update(id, patch);
    assert.equal((await open().list()).pipelines[0].namingTemplate, undefined);
  });

  it('gives back a list that was emptied, ahead of new files, with nothing running', async () => {
    const { refilled } = await vite.ssrLoadModule('/src/hooks/useConverter.ts');
    const before = [file('done', { status: 'done', progress: 100 }), file('running', { status: 'converting', progress: 40, activeJobId: 'job' }), file('waiting', { status: 'queued' })];
    const list = refilled(before, [file('new')]);
    assert.deepEqual(list.map((i) => [i.id, i.status, i.progress]), [['done', 'done', 100], ['running', 'idle', 0], ['waiting', 'idle', 0], ['new', 'idle', 0]]);
    assert.equal(list[1].activeJobId, undefined);
    assert.deepEqual(refilled([file('locked', { status: 'error', unlocking: true })], []).map((i) => [i.status, i.unlocking]), [['error', false]]);
  });

  it('puts the files that failed first and leaves the others in their order', async () => {
    const { withFirst, moveInOrder } = await vite.ssrLoadModule('/src/views/rows.ts');
    const order = ['a', 'b', 'c', 'd', 'e'];
    const failed = new Set(['b', 'd']);
    const shown = withFirst(order.map((id) => ({ id })), failed).map((i) => i.id);
    assert.deepEqual(shown, ['b', 'd', 'a', 'c', 'e']);
    const all = [file('a'), file('c')];
    assert.equal(withFirst(all, failed), all);

    // Dragging one changes the order that the list goes back to, and only for that one
    assert.deepEqual(moveInOrder(order, ['b', 'd', 'a', 'e', 'c'], 'e', failed), ['a', 'e', 'b', 'c', 'd']);
    assert.deepEqual(moveInOrder(order, ['b', 'd', 'e', 'a', 'c'], 'e', failed), ['e', 'a', 'b', 'c', 'd'], 'the first of those that did not fail');
    assert.deepEqual(moveInOrder(order, ['d', 'b', 'a', 'c', 'e'], 'd', failed), ['a', 'd', 'b', 'c', 'e']);
    assert.deepEqual(moveInOrder(order, ['a', 'b', 'd', 'c', 'e'], 'a', failed), order, 'not above those that failed');
    assert.deepEqual(moveInOrder(order, ['b', 'a', 'c', 'd', 'e'], 'b', new Set()), ['b', 'a', 'c', 'd', 'e']);
  });

  it('leaves damaged entries of the history out instead of failing on them', async () => {
    const { isRecord } = await vite.ssrLoadModule('/src/hooks/useConverter.ts');
    const result = { jobId: 'j', outputName: 'a.webp', outputFormat: 'webp', outputCategory: 'image', previewUrl: '/p', sourceSize: 2, outputSize: 1, durationMs: 3 };
    const record = { id: 'j', uploadId: 'u', originalName: 'a.png', sourceFormat: 'png', sourceCategory: 'image', completedAt: 5, result };
    assert.ok(isRecord(record));
    assert.ok(isRecord({ ...record, result: { ...result, savedPath: 'C:\\a.webp', warnings: [] } }));
    const damaged = [null, 'text', {}, { ...record, result: null }, { ...record, completedAt: 'today' }, { ...record, result: { ...result, outputName: undefined } }, { ...record, result: { ...result, savedPath: 7 } }];
    for (const entry of damaged) assert.equal(isRecord(entry), false, JSON.stringify(entry));
  });

  it('says that the engine does not answer where a browser would say "Failed to fetch"', async () => {
    const { reasonOf } = await vite.ssrLoadModule('/src/utils/reason.ts');
    assert.match(reasonOf(new TypeError('Failed to fetch'), ''), /^转换引擎没有响应/);
    assert.equal(reasonOf(new Error('磁盘空间不足'), ''), '磁盘空间不足');
    assert.equal(reasonOf('?', 'did not work'), 'did not work');
  });

  it('starts with settings the encoders accept and one file per page when splitting a PDF', () => {
    assert.equal(makeDefaultOptions('pdf', 'pdf').pdfSplitMode, 'burst');
    assert.equal(makeDefaultOptions('opus').sampleRate, 48000);
    for (const { id } of FORMAT_REGISTRY.filter((f) => f.canOutput)) {
      const { sampleRate, audioBitrate, channels, videoCodec } = makeDefaultOptions(id);
      if (sampleRate) assert.ok(sampleRatesFor(id).includes(sampleRate), id);
      if (audioBitrate) assert.ok(audioBitratesFor(id, sampleRate, channels === 'mono' ? 1 : 2).includes(audioBitrate), id);
      if (videoCodec) assert.ok(videoCodecsFor(id).includes(videoCodec), id);
    }
    for (const id of ['mov', 'm4v']) {
      for (const codec of ['vp9', 'av1']) assert.ok(!videoCodecsFor(id).includes(codec), id);
    }
  });

  it('takes size, watermark and the like along to another format of the same kind', () => {
    const item = file('a', { options: { quality: 84, resizePercent: 50, watermarkText: '样片', grayscale: true } });
    const png = withTarget(item, 'png', kindOf);
    assert.equal(png.targetFormat, 'png');
    assert.deepEqual([png.options.resizePercent, png.options.watermarkText, png.options.grayscale], [50, '样片', true]);
    // Pages of a document have neither
    assert.equal(withTarget(item, 'pdf', kindOf).options.watermarkText, undefined);
  });

  it('brings back what had been set for a format', () => {
    const item = file('a', { options: { quality: 30, resizePercent: 50 } });
    const there = withTarget(item, 'avif', kindOf);
    assert.notEqual(there.options.quality, 30, 'the quality of WEBP is not that of AVIF');
    const back = withTarget({ ...there, options: { ...there.options, resizePercent: 25 } }, 'webp', kindOf);
    assert.deepEqual([back.options.quality, back.options.resizePercent], [30, 25]);
    assert.equal(withTarget(item, 'webp', kindOf), item);
  });

  it('does not turn or shrink a video that is to stay as it is', () => {
    const video = file('film', { sourceFormat: 'mov', category: 'video', targetFormat: 'mp4', options: { remuxCopy: true, trimStart: 2 } });
    const kind = (format) => ({ mp4: 'video', mkv: 'video' })[format];
    const edited = { ...withTarget(video, 'mkv', kind) };
    edited.options = { ...edited.options, rotate: 90, flop: true, cropAspect: '1:1', targetSizeKB: 25_600, resolution: '720p', volume: 150 };
    const { options } = withTarget(edited, 'mp4', kind);
    assert.deepEqual([options.remuxCopy, options.rotate, options.flop, options.cropAspect, options.targetSizeKB, options.resolution], [true, 0, false, 'none', undefined, 'original']);
    assert.equal(options.volume, 150, 'sound can be changed without touching the picture');
  });

  it('finds the files that can become the same, and those that would not', () => {
    const model = file('a', { targetFormat: 'png', options: { pngPalette: true } });
    const all = [file('b'), model, file('c', { targetFormat: 'png', options: { pngPalette: true } }), file('d', { sourceFormat: 'bmp' }), file('e', { category: 'video', sourceFormat: 'mp4' })];
    assert.deepEqual(similarTo(model, all, capabilities).map((f) => f.id), ['b', 'a', 'c'], 'BMP cannot become PNG here, and a film is something else');
    assert.deepEqual(similarTo(model, all, capabilities).filter((f) => differs(f, model)).map((f) => f.id), ['b']);
    assert.ok(differs(file('x', { options: { quality: 80 } }), file('y')), 'same format, other settings');
  });
});
