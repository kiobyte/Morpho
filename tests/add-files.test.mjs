// Adding many files: several are looked at together, the first ones are there early, and nothing changes its place.
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { tsImport } from 'tsx/esm/api';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { mapAtOnce } from '../dist-server/server/engines/mapAtOnce.js';

const { readFiles } = await tsImport('../src/utils/readFiles.ts', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const names = (files) => files.map((f) => f.originalName ?? f.name);

describe('Adding files', () => {
  let work;
  let server;
  let requests = 0;
  const real = { fetch: globalThis.fetch, open: fsp.open, stat: fsp.stat, existsSync: fs.existsSync };
  const write = async (dir, list) => {
    await fsp.mkdir(path.join(work, dir), { recursive: true });
    return Promise.all(
      list.map(async (name) => {
        const file = path.join(work, dir, name);
        if (name.endsWith('/')) await fsp.mkdir(file);
        else await fsp.writeFile(file, name.endsWith('.json') ? '[1]' : Buffer.from([0, 1, 2, 3, 0, 255, 254]));
        return path.normalize(file);
      })
    );
  };
  const numbered = (n, ext = 'json') => Array.from({ length: n }, (_, i) => `f${String(i).padStart(3, '0')}.${ext}`);
  const post = async (url, paths) => {
    const res = await real.fetch(server.url + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }) });
    return { status: res.status, ...(await res.json()) };
  };
  /** What the interface asks for goes to the server, each time after `ms`. */
  const useServer = (ms = 0) => {
    requests = 0;
    globalThis.fetch = async (url, init) => {
      requests++;
      await sleep(ms);
      return real.fetch(server.url + url, init);
    };
  };

  before(async () => {
    work = await fsp.mkdtemp(path.join(os.tmpdir(), 'mutabo-add-'));
    server = await startMutaboServer({ projectRoot: work, port: 0, serveDist: false, userDataDir: path.join(work, 'data') });
  });
  afterEach(() => {
    globalThis.fetch = real.fetch;
    Object.assign(fsp, { open: real.open, stat: real.stat });
    fs.existsSync = real.existsSync;
    syncBuiltinESMExports();
  });
  after(async () => {
    await server.close();
    await fsp.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('works on a few items at a time and keeps the results in order', async () => {
    let running = 0;
    let most = 0;
    const results = await mapAtOnce([...Array(20).keys()], 4, async (n) => {
      most = Math.max(most, ++running);
      await sleep((20 - n) % 7);
      running--;
      return n * 2;
    });
    assert.deepEqual(results, [...Array(20).keys()].map((n) => n * 2));
    assert.equal(most, 4);
    assert.deepEqual(await mapAtOnce([], 4, assert.fail), []);
  });

  it('takes the files out of dropped folders, in the order the explorer shows', async () => {
    const [album] = await write('dropped', ['相册/', '空/', 'single.json']);
    await write('dropped/相册', ['10.json', '9.json', 'Thumbs.db', '.hidden.json', '~$open.json', '内层/']);
    await write('dropped/相册/内层', ['deep.json']);
    await fsp.symlink(path.join(work, 'dropped'), path.join(album, 'circle'), 'junction');
    const at = (...parts) => path.join(work, 'dropped', ...parts);
    const opened = await post('/api/open-folders', [at('相册'), at('single.json'), at('空')]);
    assert.deepEqual(opened.paths, [at('相册', '9.json'), at('相册', '10.json'), at('相册', '内层', 'deep.json'), at('single.json')]);
    assert.deepEqual(opened.skipped, []);

    useServer();
    const read = await readFiles({ paths: [at('相册'), at('single.json')], mayBeFolders: true }, () => {});
    assert.deepEqual(names(read.files), ['9.json', '10.json', 'deep.json', 'single.json']);
    await assert.rejects(readFiles({ paths: [at('空')], mayBeFolders: true }, () => {}), /文件夹里没有文件/);
    assert.equal((await post('/api/open-folders', ['relative/folder'])).status, 400);
  });

  it('opens files below twelve levels and reports an unreadable subfolder while continuing with its siblings', async () => {
    const [blocked] = await write('deep', ['blocked/', 'z/']);
    const [deep] = await write(path.join('deep', ...Array(14).fill('a')), ['found.json']);
    const [end] = await write('deep/z', ['end.json']);
    const { readdir } = fsp;
    fsp.readdir = async (dir, ...args) => {
      if (dir === path.resolve(blocked)) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return readdir(dir, ...args);
    };
    try {
      const opened = await post('/api/open-folders', [path.join(work, 'deep')]);
      assert.deepEqual(opened.paths, [deep, end]);
      assert.deepEqual(opened.skipped, [{ name: 'blocked', reason: '文件夹打不开' }]);
    } finally {
      fsp.readdir = readdir;
    }
  });

  for (const url of ['/api/register-paths', '/api/quick-inspect']) {
    it(`${url} looks at several files together and answers in the order asked for`, async () => {
      const dir = url.split('/').pop();
      const paths = await write(dir, ['a.json', 'one.xyz', 'folder/', ...numbered(20), 'two.xyz', 'z.json']);
      paths.splice(5, 0, path.join(work, dir, 'missing.json'), '');
      let running = 0;
      let most = 0;
      let left = paths.length;
      fsp.open = async (file, ...rest) => {
        if (!String(file).startsWith(path.join(work, dir))) return real.open(file, ...rest);
        most = Math.max(most, ++running);
        await sleep(5 + left--); // the later ones are done sooner
        running--;
        return real.open(file, ...rest);
      };
      // A share that is gone takes many seconds to say so, and a synchronous call would stop the whole app for as long
      let blocking = 0;
      fs.existsSync = (file) => {
        if (String(file).startsWith(path.join(work, dir))) blocking++;
        return real.existsSync(file);
      };
      syncBuiltinESMExports();

      const { files, skipped } = await post(url, paths);
      assert.deepEqual(names(files), ['a.json', ...numbered(20), 'z.json']);
      assert.deepEqual(files.map((f) => f.nativePath), paths.filter((p) => p.endsWith('.json') && !p.endsWith('missing.json')));
      assert.deepEqual(names(skipped), ['one.xyz', 'two.xyz']);
      assert.ok(most > 1 && most <= 8, `${most} at a time`);
      assert.equal(blocking, 0);
    });

    it(`${url} goes on without a file that disappears while it is read`, async () => {
      const paths = await write(`gone-${url.split('/').pop()}`, ['a.json', 'gone.json', 'z.json']);
      let looked = 0;
      fsp.stat = async (file, ...rest) => {
        if (file === paths[1] && ++looked > 1) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        return real.stat(file, ...rest);
      };
      const { status, files, skipped } = await post(url, paths);
      assert.equal(status, 200);
      assert.deepEqual(names(files), ['a.json', 'z.json']);
      assert.deepEqual(names(skipped), ['gone.json']);
    });
  }

  it('hands over the first files of a long list before it asks for the rest', async () => {
    const paths = await write('long', [...numbered(70), 'one.xyz', ...numbered(140).slice(70), 'two.xyz']);
    useServer(400);
    const arrived = [];
    const askedBefore = [];
    const { files, skipped } = await readFiles({ paths }, (batch) => {
      arrived.push(...names(batch));
      askedBefore.push(requests);
    });
    assert.equal(askedBefore[0], 1);
    assert.ok(requests > 1);
    assert.deepEqual(arrived, numbered(140));
    assert.deepEqual(names(files), numbered(140));
    assert.deepEqual(names(skipped), ['one.xyz', 'two.xyz']);
  });

  /** Answers without a server; the names are all there is to a file. */
  const answerAfter = (ms) => {
    requests = 0;
    globalThis.fetch = async (_url, { body }) => {
      requests++;
      if (ms) await sleep(ms);
      return Response.json({ files: JSON.parse(body).paths.map((name) => ({ name })), skipped: [] });
    };
  };

  it('hands over a list that is read quickly in one piece', async () => {
    answerAfter(0);
    const arrived = [];
    await readFiles({ paths: numbered(150) }, (batch) => void arrived.push(names(batch)));
    assert.ok(requests > 1);
    assert.deepEqual(arrived, [numbered(150)]);
  });

  it('hands over a long list in a few pieces, because all of it is drawn each time', async () => {
    answerAfter(30);
    const arrived = [];
    await readFiles({ paths: numbered(999) }, (batch) => void arrived.push(names(batch)));
    assert.deepEqual(arrived.flat(), numbered(999));
    assert.ok(requests > 15);
    assert.ok(arrived.length > 1 && arrived.length < 8, `${arrived.length} pieces`);
  });

  it('keeps the other files when one part of the list fails', async () => {
    const paths = await write('part', numbered(130));
    useServer();
    const answer = globalThis.fetch;
    let asked = 0;
    let lost;
    globalThis.fetch = (url, init) => {
      if (++asked !== 2) return answer(url, init);
      lost = JSON.parse(init.body).paths.map((p) => path.basename(p));
      return Promise.reject(new Error('no answer'));
    };
    const { files, skipped } = await readFiles({ paths }, () => {});
    assert.deepEqual(skipped, lost.map((name) => ({ name, reason: 'no answer' })));
    assert.deepEqual(names(files), numbered(130).filter((name) => !lost.includes(name)));
  });

  it('says the same as before if nothing can be used, however long the list is', async () => {
    const unusable = await write('unusable', numbered(120, 'xyz'));
    const folders = await write('folders', Array.from({ length: 60 }, (_, i) => `d${i}/`));
    useServer();
    for (const paths of [unusable, folders, [...folders, ...unusable], unusable.slice(0, 1)]) {
      const { status, error } = await post('/api/register-paths', paths);
      assert.equal(status, 400);
      await assert.rejects(readFiles({ paths }, assert.fail), { message: error });
    }
    assert.match((await post('/api/register-paths', unusable)).error, /^f000\.xyz：.*另有 119 个/);

    globalThis.fetch = () => Promise.reject(new Error('no answer'));
    await assert.rejects(readFiles({ paths: unusable }, assert.fail), { message: 'no answer' });
  });

  it('leaves out the rest when the list is emptied in the meantime', async () => {
    const paths = await write('emptied', numbered(120));
    const list = { gone: false };
    useServer(400);
    let first;
    const empty = (batch) => ((first = names(batch)), (list.gone = true));
    const { files: none, skipped, rest } = await readFiles({ paths }, empty, () => list);
    assert.deepEqual([none, skipped, requests], [[], [], 2]);
    assert.deepEqual([...first, ...rest.paths.map((p) => path.basename(p))], numbered(120), 'nothing is lost if that is taken back later');

    // What was in the list before the first of them has nothing to do with them
    useServer(400);
    const lists = [{ gone: false }];
    const answer = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (lists.length === 1) {
        lists[0].gone = true;
        lists.push({ gone: false });
      }
      return answer(url, init);
    };
    const { files } = await readFiles({ paths }, () => {}, () => lists.at(-1));
    assert.deepEqual(names(files), numbered(120));
  });

  it('goes on reading when the emptied list is back before the next answer', async () => {
    const paths = await write('back', numbered(120));
    const list = { gone: false };
    useServer(400);
    const files = await readFiles({ paths }, () => {
      list.gone = true;
      setTimeout(() => (list.gone = false), 100);
    }, () => list);
    assert.deepEqual(names(files.files), numbered(120));
  });

  it('uploads in parts where files have no path', async () => {
    useServer();
    const files = numbered(60).map((name) => new File(['[1]'], name));
    const read = await readFiles({ files }, () => {});
    assert.deepEqual(names(read.files), numbered(60));
    assert.equal(requests, 2);
  });
});
