// Inject process events, including split writes, at the same interface as the installed 7-Zip.
import fs from 'node:fs/promises';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { ConversionManager } from '../dist-server/server/engines/router.js';
import { listWithSevenZip, verifyArchivePassword } from '../dist-server/server/engines/archiveEngine.js';
import { resetSevenZipCache } from '../dist-server/server/engines/sevenZipLocator.js';

async function sandbox(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'mutabo-archive-'));
  t.after(() => fs.rm(folder, { recursive:true, force:true, maxRetries:3 }));
  return folder;
}

// Simulate program lifecycle events. No external tools or real passwords are used.
function fixturePrograms(t, handler, mockListing = true) {
  resetSevenZipCache();
  const old = cp.spawn;
  cp.spawn = (cmd, args) => {
    const proc = Object.assign(new EventEmitter(), {
      stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
      kill() { if (!this.killed) { this.killed = true; setImmediate(()=>this.emit('close', null)); } return true; }
    });
    const finish = (s='',code=0) => { proc.stdout.end(s); proc.stderr.end(); proc.emit('close',code); };
    setImmediate(() => {
      if (args[0] === 'i') finish('7-Zip 26.06\n');
      else if (args[0] === 'l' && mockListing) finish('Path = notes.txt\nSize = 1\nEncrypted = +\n\n');
      else handler(args,proc,finish);
    });
    return proc;
  };
  syncBuiltinESMExports();
  t.after(() => { cp.spawn = old; syncBuiltinESMExports(); });
}

it('an archive test timeout never marks the upload unlocked', async t => {
  const work = await sandbox(t);
  let checked = false;
  fixturePrograms(t, (args,proc,finish) => {
    assert.equal(args[0], 't');
    checked = true;
    setTimeout(() => { if (!proc.killed) finish('unverified',2); }, 100);
  });
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => timeout(ms===20000 ? 30 : ms));
  const manager = new ConversionManager(work);
  await manager.init();
  const file = path.join(work,'test.7z');
  await fs.writeFile(file, 'mock');
  const upload = await manager.registerUpload(file,'test.7z','7z','');
  assert.equal(upload.locked,true);
  await assert.rejects(manager.unlock(upload.id, 'dummy'), /超时/);
  assert.equal(checked,true);
  assert.deepEqual({locked:upload.locked, savedInMemory:!!upload.password}, {locked:true,savedInMemory:false});
});

it('no archive unpacker should launch after cancellation during setup', async t => {
  const work = await sandbox(t);
  const started = [];
  fixturePrograms(t, (args,proc,finish) => {
    started.push(args[0]);
    if (!proc.killed) finish();
  });
  const manager = new ConversionManager(work);
  await manager.init();
  const file = path.join(work, 'notes.txt.xz');
  await fs.writeFile(file, 'mock');
  const upload = await manager.registerUpload(file, 'notes.txt.xz', 'xz', '');
  const job = manager.runConversion(upload.id,'zip',{},'case-archive');
  assert.equal(manager.cancelJob('case-archive'),true);
  const result = await job.catch(e=>e);
  await new Promise(setImmediate);
  assert.deepEqual({name:result.name,started}, {name:'ConversionCancelledError',started:[]});
});

it('7-Zip listing preserves Chinese characters across pipe reads', async t => {
  fixturePrograms(t, (args,proc,finish) => {
    assert.equal(args[0], 'l');
    const data = Buffer.from('Path = 文件.txt\nSize = 1\n\n');
    const split = data.indexOf('文') + 1;
    proc.stdout.write(data.subarray(0,split));
    finish(data.subarray(split));
  }, false);
  const {entries} = await listWithSevenZip('mock.7z');
  assert.deepEqual(entries.map(entry => entry.name), ['文件.txt']);
});

for (const reason of ['cancel', 'timeout']) {
  it(`waits for the listing to close on ${reason} and never starts validation`, async t => {
    const deadline = new AbortController();
    const request = new AbortController();
    const commands = [];
    let closed = false;
    t.mock.method(AbortSignal, 'timeout', ms => {
      assert.equal(ms, 20_000);
      return deadline.signal;
    });
    fixturePrograms(t, (args, proc) => {
      commands.push(args[0]);
      proc.once('close', () => { closed = true; });
      (reason === 'cancel' ? request : deadline).abort();
    }, false);
    await assert.rejects(verifyArchivePassword('locked.7z', '7z', 'sample', request.signal),
      reason === 'cancel' ? { name: 'ConversionCancelledError' } : /超时/);
    assert.deepEqual(commands, ['l']);
    assert.equal(closed, true);
  });
}

it('retains the lock on a process failure and verifies every member on retry', async t => {
  const manager = new ConversionManager(await sandbox(t));
  await manager.init();
  let attempts = 0;
  fixturePrograms(t, (args, proc, finish) => {
    assert.equal(args[0], 't');
    assert.equal(args.at(-2), '--');
    assert.equal(args.at(-1), file);
    assert.ok(!args.join(' ').includes('sample'));
    if (++attempts === 1) {
      proc.emit('error', new Error('program failed to start'));
      finish('', null);
    } else finish('Everything is Ok');
  });
  const file = path.join(manager.uploadsDir, 'case.7z');
  await fs.writeFile(file, 'mock');
  const upload = await manager.registerUpload(file, 'case.7z', '7z', '');
  const first = manager.unlock(upload.id, 'sample');
  await assert.rejects(manager.unlock(upload.id, 'sample'), { statusCode: 409 });
  await assert.rejects(first, /program failed to start/);
  assert.equal(upload.locked, true);
  assert.equal(upload.password, undefined);
  assert.equal((await manager.unlock(upload.id, 'sample')).locked, false);
  assert.equal(attempts, 2);
});

it('shows an unreadable listing without calling the file unlocked', async t => {
  const manager = new ConversionManager(await sandbox(t));
  await manager.init();
  fixturePrograms(t, (args, _proc, finish) => {
    assert.equal(args[0], 'l');
    finish('', 2);
  }, false);
  const file = path.join(manager.uploadsDir, 'case.7z');
  await fs.writeFile(file, 'mock');
  const upload = await manager.registerUpload(file, 'case.7z', '7z', '');
  assert.equal(upload.locked, undefined);
  assert.match(upload.inspectionError, /7-Zip.*exit 2/);
  assert.equal(upload.password, undefined);
});
