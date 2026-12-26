// A browser opens at most six connections to one server, for all windows together. Conversions must not use them up.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { ConversionValidationError } from '../dist-server/server/engines/router.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what) {
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(10)) if (await check()) return;
  assert.fail(`waited in vain: ${what}`);
}
/** Without news it asks again after 20 s, which would hide that it missed something. */
const soon = (promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('no answer')), 10_000).unref())]);

describe('Connections of the windows', () => {
  let work;
  let server;
  let source;
  let agent;
  let opened = 0; // streams, by all windows
  let openAfter = 0;
  const sockets = new Set();
  const streams = new Set();
  const inUse = () => Object.values(agent.sockets).flat().length;

  const request = (url, { method = 'GET', headers, body, signal, unlimited } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(new URL(url, server.url), { agent: unlimited ? false : agent, method, headers, signal }, resolve);
      req.on('error', reject);
      req.end(body);
    });
  /** As a browser does it: with six connections, and streams that open again after a cut. */
  globalThis.fetch = async (url, init) => {
    const res = await request(url, init);
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    return { status: res.statusCode, ok: res.statusCode === 200, json: async () => JSON.parse(Buffer.concat(chunks).toString()) };
  };
  globalThis.EventSource = class {
    static CLOSED = 2;
    readyState = 0;
    constructor(url) {
      this.url = url;
      streams.add(this);
      setTimeout(() => this.connect(), openAfter);
    }
    async connect() {
      if (this.readyState === 2) return;
      opened++;
      try {
        this.res = await request(this.url);
        if (this.readyState === 2) return this.res.destroy();
        this.onopen();
        let text = '';
        for await (const chunk of this.res) {
          const events = (text + chunk).split('\n\n');
          text = events.pop();
          for (const event of events) if (event.startsWith('data: ')) this.onmessage({ data: event.slice(6) });
        }
      } catch {
        // cut
      }
      if (this.readyState === 2) return;
      this.onerror();
      setTimeout(() => this.connect(), 100);
    }
    close() {
      this.readyState = 2;
      this.res?.destroy();
    }
  };

  /** Each window has the module for itself. */
  let windows = 0;
  const openWindow = async () => import(`data:text/javascript,${encodeURIComponent(`${source}\n// ${windows++}`)}`);
  const convert = (page, id, onProgress, signal) => page.runJob('/api/convert', id, { uploadId: 'any', targetFormat: 'mp4', jobId: id }, onProgress, signal);

  /** Conversions and pipelines that go on until they are let go. */
  const running = new Map();
  const job = (events) => (id, result) =>
    new Promise((resolve, reject) => {
      const progress = (percent) => events.emit(id, { progress: percent, percent, result: 'comes with the answer' });
      running.set(id, { progress, finish: () => resolve(result), fail: reject });
      progress(1);
    });

  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-live-'));
    server = await startMutaboServer({ projectRoot: work, port: 0, serveDist: false, userDataDir: path.join(work, 'data') });
    server.server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    const file = new URL('../src/utils/live.ts', import.meta.url);
    source = ts.transpileModule(await fs.readFile(file, 'utf-8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  });
  beforeEach(() => {
    agent?.destroy();
    agent = new http.Agent({ keepAlive: true, maxSockets: 6 });
    opened = openAfter = 0;
    running.clear();
  });
  after(async () => {
    for (const stream of streams) stream.close();
    agent.destroy();
    await server.close();
    await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const holdJobs = (t) => {
    t.mock.method(server.manager, 'runConversion', (_upload, _format, _options, id) => job(server.manager.events)(id, { jobId: id }));
    t.mock.method(server.pipelineEngine, 'runPipeline', ({ runId }) => job(server.pipelineEngine.events)(runId, { runId, outputs: [] }));
  };
  const noListenersLeft = () => {
    assert.deepEqual(server.manager.events.eventNames(), []);
    assert.deepEqual(server.pipelineEngine.events.eventNames(), []);
  };

  it('leaves four of six free while both windows convert, a pipeline runs and the Watch page is open', async (t) => {
    holdJobs(t);
    const [main, overlay] = [await openWindow(), await openWindow()];
    const progress = {};
    const seen = [];
    const unwatch = main.listen((event) => event?.type === 'watch' && seen.push(event.activity));
    const ids = ['main-1', 'main-2', 'main-3', 'quick-1', 'quick-2', 'quick-3'];
    const note = (id) => (data) => (progress[id] = data);
    const jobs = ids.map((id) => convert(id.startsWith('main') ? main : overlay, id, note(id)));
    jobs.push(main.runJob('/api/pipelines/run', 'the-run', { runId: 'the-run', uploadIds: ['any'], steps: [{}] }, note('the-run')));
    await until(() => running.size === 7 && opened === 2 && inUse() === 2, 'the jobs to give their connections back');

    assert.deepEqual((await (await fetch('/api/watch/rules')).json()).rules, []);
    for (const id of running.keys()) running.get(id).progress(id.length * 5);
    server.watchManager.events.emit('activity', { id: 'wev-1', status: 'done' });
    await until(() => Object.keys(progress).length === 7 && seen.length === 1, 'progress of every job');
    for (const id of running.keys()) assert.deepEqual(progress[id], { progress: id.length * 5, percent: id.length * 5 });

    for (const { finish } of running.values()) finish();
    const answers = await Promise.all((await soon(Promise.all(jobs))).map((res) => res.json()));
    assert.deepEqual(answers.map((a) => a.result?.jobId ?? a.run.runId), [...ids, 'the-run']);
    await until(() => inUse() === 1, 'the stream of the window without jobs to close');
    unwatch();
    await until(() => inUse() === 0, 'the last stream to close');
    noListenersLeft();
  });

  it('goes on after the stream was cut, also when the job ended meanwhile', async (t) => {
    holdJobs(t);
    const page = await openWindow();
    const progress = [];
    const [short, long] = [convert(page, 'ends-meanwhile'), convert(page, 'goes-on', (data) => progress.push(data.progress))];
    await until(() => running.size === 2 && inUse() === 1, 'both jobs to run');
    for (const socket of sockets) socket.destroy();
    running.get('ends-meanwhile').finish();
    assert.equal((await (await soon(short)).json()).result.jobId, 'ends-meanwhile');
    assert.equal(opened, 2);
    running.get('goes-on').progress(60);
    await until(() => progress.includes(60), 'progress after the cut');
    running.get('goes-on').finish();
    assert.equal((await (await soon(long)).json()).result.jobId, 'goes-on');
    noListenersLeft();
  });

  it('has the result of a job that ended before the stream was open', async (t) => {
    holdJobs(t);
    openAfter = 700;
    const page = await openWindow();
    const pending = convert(page, 'too-early');
    await until(() => running.size === 1, 'the job to start');
    await sleep(400); // answered with 202 by now
    running.get('too-early').finish();
    assert.equal((await (await soon(pending)).json()).result.jobId, 'too-early');
    noListenersLeft();
  });

  it('passes on errors, whenever they happen, and stops waiting when cancelled', async (t) => {
    const page = await openWindow();
    const unknown = await convert(page, 'no-such-file');
    assert.equal(unknown.status, 404);
    assert.match((await unknown.json()).error, /源文件已失效/);
    assert.equal((await convert(page, '../bad/id')).status, 400);
    assert.equal((await fetch('/api/answers/never-seen')).status, 404);

    holdJobs(t);
    const cancelling = new AbortController();
    const [failing, cancelled] = [convert(page, 'fails-late'), convert(page, 'cancelled', undefined, cancelling.signal)];
    await until(() => running.size === 2 && inUse() === 1, 'both jobs to run');
    assert.equal((await fetch('/api/answers/fails-late')).status, 202);
    cancelling.abort();
    await assert.rejects(soon(cancelled), { name: 'AbortError' });
    running.get('fails-late').fail(new ConversionValidationError('not today', 422));
    const failed = await soon(failing);
    assert.equal(failed.status, 422);
    assert.deepEqual(await failed.json(), { error: 'not today' });
    running.get('cancelled').finish();
    await sleep(0);
    noListenersLeft();
  });

  it('keeps the request open for clients that did not ask otherwise', async (t) => {
    holdJobs(t);
    const pending = fetch('/api/convert', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId: 'any', targetFormat: 'mp4', jobId: 'waits-for-it' }) });
    await until(() => running.size === 1, 'the job to start');
    await sleep(400);
    running.get('waits-for-it').finish();
    const res = await soon(pending);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).result.jobId, 'waits-for-it');
  });

  it('keeps the latest answers only, and none of a running job is lost', async (t) => {
    holdJobs(t);
    const post = (jobId) => fetch('/api/convert', { method: 'POST', unlimited: true, headers: { 'Content-Type': 'application/json', Prefer: 'respond-async' }, body: JSON.stringify({ uploadId: 'any', targetFormat: 'mp4', jobId }) });
    const status = async (id) => (await fetch(`/api/answers/${id}`)).status;
    const ids = Array.from({ length: 130 }, (_, i) => `nobody-asks-${i}`);
    const started = await Promise.all(['still-running', ...ids].map(post));
    assert.ok(started.every((res) => res.status === 202));
    for (const id of ids) {
      running.get(id).finish();
      await sleep(0);
    }
    assert.deepEqual([await status(ids[0]), await status(ids.at(-1)), await status('still-running')], [404, 200, 202]);
    running.get('still-running').finish();
    await until(async () => (await status('still-running')) === 200, 'the last answer');
  });

  it('leaves nothing behind after 200 quick conversions', async () => {
    const page = await openWindow();
    const { file } = await (await fetch('/api/upload-text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '{"a":1}', filename: 'a.json' }) })).json();
    let next = 0;
    let done = 0;
    const lane = async () => {
      while (next < 200) {
        const jobId = `quick-${next++}`;
        const res = await page.runJob('/api/convert', jobId, { uploadId: file.id, targetFormat: 'yaml', jobId, outputMode: 'custom', customOutputDir: path.join(work, 'out') });
        if ((await res.json()).result.jobId === jobId) done++;
      }
    };
    await Promise.all([lane(), lane(), lane()]);
    assert.equal(done, 200);
    assert.ok(opened < 20, `${opened} streams`);
    await until(() => inUse() === 0, 'the stream to close');
    assert.ok(sockets.size <= 6);
    noListenersLeft();
  });

  for (const route of ['/api/events', '/api/watch/events']) {
    it(`cuts off who stopped reading ${route}, and nobody else`, async () => {
      const page = await openWindow();
      let received = 0;
      const stop = page.listen((event) => event?.type === 'watch' && received++);
      await until(() => inUse() === 1, 'the stream');
      const hanging = net.connect(server.port, '127.0.0.1');
      hanging.on('error', () => {});
      hanging.write(`GET ${route} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
      await new Promise((resolve) => hanging.once('data', resolve));
      hanging.pause();
      const farEnd = () => [...sockets].find((socket) => socket.remotePort === hanging.localPort);
      await until(farEnd, 'the connection that hangs');
      const far = farEnd();

      const activity = { id: 'wev-2', status: 'done', fileName: 'x'.repeat(256 * 1024) };
      let most = 0;
      let sent = 0;
      while (!far.destroyed && sent < 400) {
        server.watchManager.events.emit('activity', activity);
        sent++;
        most = Math.max(most, far.writableLength);
        await until(() => received === sent, 'the event');
      }
      assert.ok(far.destroyed, 'still connected');
      assert.ok(most < 1024 * 1024, `${most} bytes kept`);
      stop();
      hanging.destroy();
    });
  }
});
