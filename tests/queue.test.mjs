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

  const historyKey = 'mutabo-history-v2';
  const legacyKey = 'mutabo-history-v1';
  function historyStorage(t, initial) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const storage = {
      raw: initial,
      writes: 0,
      getItem(key) {
        if (key === legacyKey) return this.legacy ?? null;
        if (key !== historyKey) return null;
        if (this.unreadable) throw new DOMException('read denied', 'SecurityError');
        return this.raw ?? null;
      },
      setItem(key, data) {
        if (key !== historyKey) return;
        this.writes++;
        if (this.full) throw new DOMException('no room', 'QuotaExceededError');
        this.raw = data;
      },
      removeItem(key) {
        if (key === legacyKey) {
          if (this.legacyBlocked) throw new DOMException('cannot retire old history', 'SecurityError');
          this.legacy = null;
          return;
        }
        if (key !== historyKey) return;
        if (this.blocked) throw new DOMException('cannot remove', 'SecurityError');
        this.raw = null;
      },
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
      else delete globalThis.localStorage;
    });
    return storage;
  }

  const resultOf = (jobId) => ({
    jobId, outputName: `${jobId}.txt`, outputFormat: 'txt', outputCategory: 'document', previewUrl: '/p',
    sourceSize: 123, outputSize: 42, durationMs: 10, textPreview: 'PRIVATE CONTENT', warnings: ['check this'],
  });
  const previous = { id: 'prev', uploadId: 'u', originalName: 'a.pdf', sourceFormat: 'pdf', sourceCategory: 'document',
    sourceTextSnippet: 'PRIVATE SOURCE', result: resultOf('prev'), completedAt: 5 };

  it('migrates the old array without exposing a new snapshot to a downgraded app', async (t) => {
    const storage = historyStorage(t);
    storage.legacy = JSON.stringify([previous]);
    const state = await mount(t);
    assert.equal(state.conv.history[0].sourceTextSnippet, previous.sourceTextSnippet);
    assert.equal(storage.writes, 0);
    storage.full = true;
    await React.act(() => state.conv.setMetadataOnly(true));
    assert.ok(state.conv.historyError);
    assert.equal(storage.legacy, JSON.stringify([previous]));
    storage.full = false;
    storage.legacyBlocked = true;
    await React.act(() => state.conv.setMetadataOnly(true));
    assert.ok(state.conv.historyError && state.conv.canRetryHistory && state.conv.historyPaused);
    assert.equal(JSON.parse(storage.raw).metadataOnly, true);
    storage.legacyBlocked = false;
    await React.act(() => state.conv.retryHistory());
    assert.equal(storage.legacy, null);
    assert.ok(!state.conv.historyError && !storage.raw.includes('PRIVATE'));
    // 2.6.0 writes an empty array on startup and may then add its own jobs.
    storage.legacy = '[]';
    await React.act(() => state.conv.retryHistory());
    assert.equal(state.conv.metadataOnly, true);
    assert.deepEqual(state.conv.history.map(r => r.id), ['prev']);
    storage.legacy = JSON.stringify([{ ...previous, id: 'older-app', completedAt: 8 }, previous]);
    await React.act(() => state.conv.setMetadataOnly(true));
    assert.deepEqual(state.conv.history.map(r => r.id), ['older-app', 'prev']);
    assert.ok(!storage.raw.includes('PRIVATE'));
    assert.equal(storage.legacy, null);
  });

  it('redacts additional legacy history on return even with no new conversions', async (t) => {
    const storage = historyStorage(t, JSON.stringify({ records: [], metadataOnly: true }));
    storage.legacy = JSON.stringify([previous]);
    const state = await mount(t);
    assert.equal(state.conv.metadataOnly, true);
    assert.equal(storage.legacy, null);
    assert.deepEqual(JSON.parse(storage.raw).records.map(r => r.id), ['prev']);
    assert.ok(!storage.raw.includes('PRIVATE'));
  });

  it('keeps a finished conversion on quota failure, retries in order and never pretends a failed deletion succeeded', async (t) => {
    const storage = historyStorage(t, JSON.stringify([previous]));
    const state = await mount(t, (_url, opts) => Response.json({ result: resultOf(JSON.parse(opts.body).jobId) }));
    assert.equal(storage.writes, 0);
    storage.full = true;
    await React.act(() => state.conv.addFiles({ paths: ['a'] }));
    await React.act(() => state.conv.convertAllPending());
    assert.equal(state.conv.items[0].status, 'done');
    assert.equal(state.conv.history.length, 2);
    assert.match(state.conv.historyError, /空间|quota/i);
    assert.equal(storage.raw, JSON.stringify([previous]));
    storage.full = false;
    await React.act(async () => state.conv.retryHistory());
    assert.ok(!state.conv.historyError);
    const { loadHistory } = await vite.ssrLoadModule('/src/hooks/useHistory.ts');
    assert.deepEqual(loadHistory().records.map((r) => r.id), state.conv.history.map((r) => r.id));
    storage.full = true;
    await React.act(async () => state.conv.removeHistory('prev'));
    assert.ok(state.conv.historyError);
    assert.equal(state.conv.history.length, 2);
    storage.blocked = true;
    await React.act(async () => state.conv.clearHistory());
    assert.ok(state.conv.historyError);
    assert.equal(state.conv.history.length, 2);
    assert.equal(loadHistory().records.length, 2);
    storage.blocked = false;
    await React.act(async () => state.conv.clearHistory());
    assert.ok(!state.conv.historyError);
    assert.equal(state.conv.history.length, 0);
    assert.equal(loadHistory().records.length, 0);
  });

  it('never restores cleared previews when another window changes the policy during a failed write', async (t) => {
    const storage = historyStorage(t, JSON.stringify([previous]));
    const state = await mount(t);
    storage.full = true;
    await React.act(async () => state.conv.recordResults([], [resultOf('queued')]));
    assert.equal(state.conv.canRetryHistory, true);
    storage.full = false;
    storage.raw = JSON.stringify({ records: [], metadataOnly: true });
    await React.act(async () => state.conv.retryHistory());
    assert.ok(!storage.raw.includes('PRIVATE'));
    assert.equal(state.conv.metadataOnly, true);
    assert.deepEqual(state.conv.history.map((r) => r.id), ['queued']);
    storage.raw = JSON.stringify({ records: [], metadataOnly: true });
    await React.act(async () => state.conv.recordResults([], [resultOf('next')]));
    assert.deepEqual(JSON.parse(storage.raw).records.map((r) => r.id), ['next']);
    assert.ok(!storage.raw.includes('PRIVATE'));
  });

  it('reads the current policy inside the same exclusive lock used for additions, retries and deletions', async (t) => {
    const storage = historyStorage(t, JSON.stringify([previous]));
    const state = await mount(t);
    const requests = [];
    let held = false;
    const nav = window.navigator;
    const previousLocks = Object.getOwnPropertyDescriptor(nav, 'locks');
    Object.defineProperty(nav, 'locks', { configurable: true, value: {
      async request(key, run) {
        requests.push(key);
        await Promise.resolve();
        held = true;
        try { return run(); } finally { held = false; }
      },
    } });
    t.after(() => {
      if (previousLocks) Object.defineProperty(nav, 'locks', previousLocks);
      else delete nav.locks;
    });
    const outside = [];
    for (const name of ['getItem', 'setItem', 'removeItem']) {
      const original = storage[name].bind(storage);
      storage[name] = (...args) => {
        if (args[0] === historyKey && !held) outside.push(name);
        return original(...args);
      };
    }
    await React.act(async () => {
      const writing = state.conv.recordResults([], [resultOf('queued')]);
      // The other writer cleared all previous history while this job was waiting.
      storage.raw = JSON.stringify({ records: [], metadataOnly: true });
      await writing;
    });
    assert.equal(JSON.parse(storage.raw).metadataOnly, true);
    assert.deepEqual(state.conv.history.map(r => r.id), ['queued']);
    assert.ok(!storage.raw.includes('PRIVATE'));
    await React.act(() => state.conv.retryHistory());
    await React.act(() => state.conv.removeHistory('queued'));
    await React.act(() => state.conv.setMetadataOnly(false));
    await React.act(() => state.conv.clearHistory());
    assert.deepEqual(requests, Array(5).fill(historyKey));
    assert.deepEqual(outside, []);
  });

  it('reflects a storage notification even before this window writes again', async (t) => {
    const storage = historyStorage(t, JSON.stringify([previous]));
    const state = await mount(t);
    assert.ok(state.conv.history[0].sourceTextSnippet);
    storage.raw = JSON.stringify({ records: [], metadataOnly: true });
    await React.act(async () => {
      window.dispatchEvent(Object.assign(new window.Event('storage'), { key: historyKey }));
    });
    assert.deepEqual(state.conv.history, []);
    assert.equal(state.conv.metadataOnly, true);
    assert.equal(storage.writes, 0);
  });

  it('does not overwrite unreadable history and recovers new entries after read access returns', async (t) => {
    const storage = historyStorage(t, JSON.stringify([previous]));
    storage.unreadable = true;
    const state = await mount(t);
    assert.ok(state.conv.historyError);
    await React.act(async () => state.conv.recordResults([], [resultOf('now')]));
    assert.equal(storage.writes, 0);
    storage.unreadable = false;
    await React.act(async () => state.conv.retryHistory());
    assert.ok(!state.conv.historyError);
    assert.deepEqual(state.conv.history.map((r) => r.id), ['now', 'prev']);
    assert.ok(storage.raw.includes('now') && storage.raw.includes('prev'));
  });

  it('lets valid records be read without silently discarding a damaged neighbor', async (t) => {
    const raw = JSON.stringify([previous, { ...previous, id: 'broken', result: null }]);
    const storage = historyStorage(t, raw);
    const state = await mount(t);
    assert.equal(state.conv.historyUnreadable, true);
    assert.deepEqual(state.conv.history.map((r) => r.id), ['prev']);
    await React.act(async () => state.conv.retryHistory());
    assert.equal(storage.raw, raw);
    storage.raw = JSON.stringify([previous]);
    await React.act(async () => state.conv.retryHistory());
    assert.ok(!state.conv.historyError);
    assert.deepEqual(state.conv.history.map((r) => r.id), ['prev']);
  });

  it('reports unreadable and unwritable save preferences without replacing them on startup', async (t) => {
    const storage = historyStorage(t);
    const get = storage.getItem.bind(storage);
    const saved = [];
    storage.getItem = (key) => key === 'mutabo-prefs-v1' ? '{' : get(key);
    storage.setItem = (_key, value) => {
      if (storage.full) throw new DOMException('access denied', 'SecurityError');
      saved.push(value);
    };
    const state = await mount(t);
    assert.ok(state.conv.prefsError);
    assert.deepEqual(saved, []);
    storage.full = true;
    await React.act(async () => state.conv.setNamingTemplate('{name}_one'));
    assert.match(state.conv.prefsError, /access denied/);
    storage.full = false;
    await React.act(async () => state.conv.setNamingTemplate('{name}_two'));
    assert.ok(!state.conv.prefsError);
    assert.equal(JSON.parse(saved[0]).namingTemplate, '{name}_two');
  });

  it('leaves a damaged history untouched until an explicit clear', async (t) => {
    const storage = historyStorage(t, '{"partial":');
    const state = await mount(t);
    assert.ok(state.conv.historyError);
    await React.act(async () => state.conv.recordResults([], [resultOf('one')]));
    await React.act(async () => state.conv.retryHistory());
    assert.equal(storage.raw, '{"partial":');
    assert.ok(state.conv.historyError);
    await React.act(async () => state.conv.clearHistory());
    assert.ok(!state.conv.historyError);
    assert.ok(!storage.raw?.includes('partial'));
  });

  it('scrubs existing and new history atomically, keeps privacy on clear and pauses every shared writer', async (t) => {
    const storage = historyStorage(t, JSON.stringify([previous]));
    const state = await mount(t);
    const { loadHistory } = await vite.ssrLoadModule('/src/hooks/useHistory.ts');
    assert.equal(state.conv.history[0].sourceTextSnippet, 'PRIVATE SOURCE');
    await React.act(async () => state.conv.setMetadataOnly(true));
    assert.equal(loadHistory().metadataOnly, true);
    assert.ok(!storage.raw.includes('PRIVATE'));
    const output = { ...resultOf('pipeline'), commandSummary: 'PRIVATE COMMAND', archiveEntries: [{ name: 'PRIVATE' }], warnings: ['PRIVATE warning'] };
    await React.act(async () => state.conv.recordResults([], [output]));
    assert.equal(output.textPreview, 'PRIVATE CONTENT');
    assert.ok(!storage.raw.includes('PRIVATE'));
    assert.equal(state.conv.history[0].result.textPreview, undefined);
    await React.act(async () => state.conv.clearHistory());
    assert.equal(loadHistory().metadataOnly, true);
    await React.act(async () => state.conv.setHistoryPaused(true));
    const disk = storage.raw;
    await React.act(async () => state.conv.recordResults([], [resultOf('paused')]));
    assert.equal(storage.raw, disk);
    assert.equal(state.conv.history.length, 0);
    await React.act(async () => state.conv.setHistoryPaused(false));
    await React.act(async () => state.conv.setMetadataOnly(false));
    await React.act(async () => state.conv.recordResults([], [resultOf('new')]));
    assert.ok(storage.raw.includes('PRIVATE CONTENT'));
    assert.ok(!storage.raw.includes('paused'));
  });

  it('fetches details only on inspection of a non-redacted history entry', async (t) => {
    const storage = historyStorage(t);
    const { historyResult, loadHistory } = await vite.ssrLoadModule('/src/hooks/useHistory.ts');
    const details = { archiveEntries: [{ name: 'personal.txt', size: 3, isDir: false }], commandSummary: 'zip personal.txt' };
    let requests = 0;
    const state = await mount(t, async (url) => {
      assert.equal(url, '/api/results/archive/details');
      requests++;
      return Response.json(details);
    });
    await React.act(() => state.conv.recordResults([], [{ ...resultOf('archive'), ...details }]));
    await React.act(async () => state.conv.startOver());
    assert.ok(!storage.raw.includes('personal.txt'));
    assert.equal(requests, 0);
    const record = loadHistory().records[0];
    assert.deepEqual(await historyResult(record), { ...record.result, ...details });
    assert.ok(!record.result.commandSummary);
    await React.act(() => state.conv.setMetadataOnly(true));
    await React.act(() => state.conv.setMetadataOnly(false));
    assert.ok(!(await historyResult(state.conv.history[0])).archiveEntries);
    await React.act(() => state.conv.recordResults([], [{ ...resultOf('secret'), ...details, sensitive: true }]));
    assert.ok(!(await historyResult(state.conv.history[0])).commandSummary);
    assert.equal(requests, 1);
  });

  it('does not retain previews from protected results even with previews on', async (t) => {
    const storage = historyStorage(t);
    const state = await mount(t);
    await React.act(async () => state.conv.recordResults([], [{ ...resultOf('open'), sensitive: true, archiveEntries: [{ name: 'PRIVATE' }] }]));
    assert.equal(state.conv.history.length, 1);
    assert.equal(state.conv.history[0].result.sensitive, true);
    assert.ok(!storage.raw.includes('PRIVATE'));
  });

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

  it('stops trying a password when the file leaves the list, and notes with the file what became of it', async (t) => {
    let answer, signal;
    const converted = [];
    const state = await mount(t, (url, opts) => {
      if (url === '/api/convert') return converted.push(JSON.parse(opts.body).uploadId), new Promise(() => {});
      if (url !== '/api/unlock') return Response.json({});
      signal = opts.signal;
      return new Promise((resolve, reject) => {
        answer = (body, status = 200) => resolve(Response.json(body, { status }));
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    }, {}, true);
    await React.act(() => state.conv.addFiles({ paths: ['a', 'b'] }));
    const item = (id) => state.conv.items.find((it) => it.id === id);
    let opening;
    const open = (id) => React.act(async () => { opening = state.conv.unlock(id, 'sample'); });

    await open('a');
    assert.equal(item('a').unlocking, true);
    assert.deepEqual(await state.conv.unlock('a', 'sample'), { open: false }, 'one at a time');
    await React.act(async () => { answer({ files: [] }); await opening; });
    assert.deepEqual([item('a').unlocking, item('a').locked], [false, true]);
    assert.match(item('a').error, /密码不对|not the password/);

    await open('a');
    assert.equal(item('a').error, undefined);
    await React.act(async () => { answer({ files: [item('a')] }); assert.equal((await opening).open, true); });
    await React.act(async () => void state.conv.convertOpened('a'));
    assert.deepEqual(converted, ['a']);

    await open('b');
    await React.act(async () => { state.conv.removeItem('b'); assert.equal((await opening).open, false); });
    assert.equal(signal.aborted, true);
    await React.act(async () => state.conv.convertOpened('b'));
    assert.deepEqual(converted, ['a']);
  });

  it('stops merging when one of the files leaves the list, or all of them', async (t) => {
    const cancelled = [];
    const merges = [];
    const state = await mount(t, (url, opts) => {
      if (url.startsWith('/api/cancel/')) {
        cancelled.push(url);
        return Response.json({ cancelled: true });
      }
      assert.equal(url, '/api/media/merge');
      merges.push(JSON.parse(opts.body).jobId);
      return new Promise((_resolve, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
    });
    await React.act(() => state.conv.addFiles({ paths: ['a', 'b', 'c', 'd'] }));
    for (const [stays, leaves] of [['d', 'b'], [undefined, undefined]]) {
      let merging;
      await React.act(async () => { merging = state.conv.mergeMediaItems(leaves ? ['a', 'b'] : ['a', 'c'], { target: 'mp4' }); });
      const seen = cancelled.length;
      if (stays) await React.act(async () => state.conv.removeItem(stays));
      assert.equal(state.conv.pdfToolboxBusy, 'media');
      assert.equal(cancelled.includes(`/api/cancel/${merges.at(-1)}`), false);
      await React.act(async () => (leaves ? state.conv.removeItem(leaves) : state.conv.clearQueue()));
      await React.act(() => merging);
      assert.equal(cancelled.slice(seen).filter((url) => url === `/api/cancel/${merges.at(-1)}`).length, 1);
      assert.equal(state.conv.pdfToolboxBusy, null);
    }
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

  it('keeps an inspector-only result private when resuming history after chaining it', async (t) => {
    const storage = historyStorage(t);
    const state = await mount(t, async () => Response.json({ result: resultOf('child') }));
    await React.act(async () => state.conv.setHistoryPaused(true));
    await React.act(() => state.conv.chainOutputToInput('merged', '/private/merged.pdf', true));
    assert.equal(state.conv.selectedItem.sensitive, true);
    await React.act(async () => state.conv.setHistoryPaused(false));
    await React.act(() => state.conv.convertAllPending());
    assert.equal(state.conv.history[0].result.sensitive, true);
    assert.ok(!storage.raw.includes('PRIVATE'));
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
