// Drive the real React stores. A pending HTTP response lets us change the queue without relying on a timer.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { BUILTIN_PIPELINE_TEMPLATES as templates } from '../dist-server/shared/pipeline.js';
import { CONVERSION_MAP, FORMAT_REGISTRY } from '../dist-server/server/registry/formats.js';

const { createWindow } = createRequire(createRequire(import.meta.url).resolve('turndown'))('@mixmark-io/domino');

describe('Work in the window', () => {
  let vite, React, createRoot, useConverter, usePipeline;
  before(async () => {
    globalThis.window = createWindow('<!doctype html><div id="app"></div>');
    globalThis.document = window.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.EventSource = class { close() {} };
    React = await import('react');
    ({ createRoot } = await import('react-dom/client'));
    vite = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
    ({ useConverter } = await vite.ssrLoadModule('/src/hooks/useConverter.ts'));
    ({ usePipeline } = await vite.ssrLoadModule('/src/hooks/usePipeline.ts'));
  });
  after(() => vite.close());

  async function mount(t, respond, programs = {}, locked = false) {
    const state = {};
    const root = createRoot(document.getElementById('app'));
    t.after(() => React.act(async () => root.unmount()));
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (url.startsWith('/api/capabilities')) return Response.json({ formats: FORMAT_REGISTRY, conversionMap: CONVERSION_MAP, ...programs });
      if (url === '/api/pipelines' && !opts) return Response.json({ pipelines: [] });
      if (url === '/api/register-paths') {
        const { paths } = JSON.parse(opts.body);
        return Response.json({ files: paths.map((id) => ({
          id, locked, nativePath: id, originalName: id, sourceFormat: 'jpg', targetFormat: 'webp', category: 'image',
        })) });
      }
      return respond(url, opts);
    });
    function Stores() {
      state.conv = useConverter();
      state.pipe = usePipeline(state.conv);
      return null;
    }
    await React.act(async () => root.render(React.createElement(Stores)));
    return state;
  }

  it('never shares a password by default and keeps the consent limited to the selected IDs', async (t) => {
    const requests = [];
    const state = await mount(t, async (url, opts) => {
      assert.equal(url, '/api/unlock');
      const { uploadId, others } = JSON.parse(opts.body);
      requests.push(others);
      return Response.json({ files: [{ id: uploadId }], failures: others.map(id => ({ id, error: 'timeout' })) });
    }, {}, true);
    await React.act(() => state.conv.addFiles({ paths: ['a', 'b', 'c', 'd'] }));
    await React.act(async () => { await state.conv.unlock('a', 'sample'); });
    assert.deepEqual(requests, [[]]);
    await React.act(async () => { await state.conv.unlock('b', 'sample', ['a', 'b', 'c', 'gone']); });
    assert.deepEqual(requests, [[], ['c']]);
    assert.equal(state.conv.items.find(item => item.id === 'c').error, 'timeout');
    assert.equal(state.conv.items.find(item => item.id === 'd').locked, true);
  });

  it('uses current settings when a turn arrives, cancels removed work and ignores removed queued files', async (t) => {
    const gate = Promise.withResolvers();
    const jobs = [];
    const cancelled = [];
    const state = await mount(t, async (url, opts) => {
      if (url.startsWith('/api/cancel/')) {
        cancelled.push(url);
        return Response.json({ cancelled: true });
      }
      const job = JSON.parse(opts.body);
      jobs.push(job);
      await gate.promise;
      opts.signal.throwIfAborted();
      return Response.json({ result: { jobId: job.jobId, outputFormat: job.targetFormat } });
    });
    const paths = ['a', 'b', 'c', 'd', 'e'];
    await React.act(() => state.conv.addFiles({ paths }));
    let running;
    await React.act(async () => { running = state.conv.convertAllPending(); });
    assert.deepEqual(jobs.map((j) => j.uploadId), ['a', 'b', 'c']);
    await React.act(async () => {
      state.conv.removeItem('a');
      state.conv.removeItem('d');
      state.conv.setTargetFormatForItem('e', 'png');
      state.conv.updateItemOptions('e', { width: 215 });
      state.conv.updateItemOptions('c', { width: 128 });
    });
    assert.deepEqual(cancelled, [`/api/cancel/${jobs[0].jobId}`]);
    gate.resolve();
    await React.act(() => running);
    assert.deepEqual(jobs.map((j) => j.uploadId), ['a', 'b', 'c', 'e']);
    assert.equal(jobs.at(-1).targetFormat, 'png');
    assert.equal(jobs.at(-1).options.width, 215);
    assert.equal(state.conv.items.find((i) => i.id === 'c').paramsDirty, true);
    assert.deepEqual(state.conv.history.map((h) => h.uploadId).sort(), ['b', 'c', 'e']);
  });

  it('keeps the selection while reading and includes the last batch when converting all', async (t) => {
    const converted = [];
    const state = await mount(t, (_url, opts) => {
      const { uploadId, jobId } = JSON.parse(opts.body);
      converted.push(uploadId);
      return Response.json({ result: { jobId } });
    });
    const pending = Promise.withResolvers();
    let now = performance.now();
    t.mock.method(performance, 'now', () => now);
    const send = globalThis.fetch;
    let batches = 0;
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (url === '/api/register-paths') {
        if (++batches === 1) now += 1000; // simulate a slow disk so the first batch is displayed
        else await pending.promise;
      }
      return send(url, opts);
    });
    const paths = Array.from({ length: 120 }, (_, i) => `file-${i}`);
    let reading;
    await React.act(async () => { reading = state.conv.addFiles({ paths }); });
    assert.ok(state.conv.items.length > 1 && state.conv.items.length < paths.length);
    await React.act(async () => {
      state.conv.setSelectedId(paths[1]);
      await state.conv.convertAllPending();
    });
    assert.deepEqual(converted, []);
    pending.resolve();
    await React.act(() => reading);
    assert.equal(state.conv.selectedId, paths[1]);
    assert.deepEqual(converted, paths);
  });

  it('retries just the files waiting for a newly installed program, once', async (t) => {
    const programs = { ffmpegAvailable: false, sevenZipAvailable: false };
    const attempts = [];
    const state = await mount(t, (url, opts) => {
      const { uploadId, jobId } = JSON.parse(opts.body);
      attempts.push(uploadId);
      if (uploadId === 'archive' || !programs.ffmpegAvailable) {
        const needs = uploadId === 'archive' ? '7zip' : 'ffmpeg';
        return Response.json({ needs, error: 'missing' }, { status: 424 });
      }
      return Response.json({ result: { jobId } });
    }, programs);
    await React.act(() => state.conv.addFiles({ paths: ['movie', 'archive'] }));
    await React.act(() => state.conv.convertAllPending());
    assert.deepEqual(state.conv.items.map((item) => item.needs), ['ffmpeg', '7zip']);
    programs.ffmpegAvailable = true;
    await React.act(() => state.conv.refreshCapabilities());
    await React.act(() => state.conv.refreshCapabilities());
    assert.deepEqual(attempts, ['movie', 'archive', 'movie']);
    assert.deepEqual(state.conv.items.map((item) => item.status), ['done', 'error']);
  });

  it('continues from a saved result in its folder and keeps the newest thousand history entries', async (t) => {
    const state = await mount(t);
    await React.act(() => state.conv.chainOutputToInput('previous', '/photos/saved.jpg'));
    assert.equal(state.conv.selectedItem.nativePath, '/photos/saved.jpg');
    const results = Array.from({ length: 1000 }, (_, i) => ({ jobId: String(i) }));
    await React.act(async () => state.conv.recordResults([], results));
    await React.act(async () => state.conv.recordResults([], [{ jobId: 'latest' }]));
    assert.equal(state.conv.history.length, 1000);
    assert.equal(state.conv.history[0].id, 'latest');
    assert.equal(state.conv.history.at(-1).id, '998');
  });

  it('reports a saved result that is no longer there', async (t) => {
    const state = await mount(t);
    window.mutaboDesktop = { revealInFolder: async () => false };
    t.after(() => { delete window.mutaboDesktop; });
    await React.act(() => state.conv.revealOutput({ savedPath: '/photos/moved.jpg' }));
    assert.equal(state.conv.toast.tone, 'error');
    assert.match(state.conv.toast.message, /moved\.jpg/);
  });

  it('keeps unsaved pipeline edits across switches and a failed save', async (t) => {
    const state = await mount(t, () => Response.json({ error: 'disk full' }, { status: 500 }));
    const original = templates.find((p) => p.id === state.pipe.openId);
    await React.act(async () => {
      state.pipe.setName('Draft');
      state.pipe.setNaming('order-{n}');
      state.pipe.remove(state.pipe.steps[0].id);
    });
    await React.act(async () => state.pipe.show(templates.find((p) => p.id !== original.id)));
    assert.ok(state.pipe.unsaved.has(original.id));
    await React.act(async () => state.pipe.show(original));
    assert.equal(state.pipe.name, 'Draft');
    assert.equal(state.pipe.naming, 'order-{n}');
    assert.equal(state.pipe.steps.length, original.steps.length - 1);
    await React.act(() => state.pipe.save());
    assert.equal(state.pipe.dirty, true);
    assert.equal(state.conv.toast.tone, 'error');
    assert.deepEqual(state.pipe.saved, []);
  });
});
