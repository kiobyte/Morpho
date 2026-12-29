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
import JSZip from 'jszip';
import { readZipDirectory } from '../dist-server/server/registry/containerDirectory.js';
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

it('gives a large archive the time that testing everything in it takes', async t => {
  const limits = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => (limits.push(ms), timeout(ms)));
  const oneOf = (size) => `Path = film.mov\nSize = ${size}\nEncrypted = +\n\n`;
  const many = Array.from({ length: 100_000 }, (_, i) => `Path = ${i}.txt\nSize = 26\nEncrypted = +\n\n`).join('');
  for (const [listing, entries, limit] of [[oneOf(5), 1, 20_000], [oneOf(3_000_000_000), 1, 3_020_000], [oneOf(90_000_000_000), 1, 3_600_000], [many, 100_000, 522_000]]) {
    limits.length = 0;
    const file = path.join(await sandbox(t), 'big.7z');
    fixturePrograms(t, (args, _proc, finish) => finish(args[0] === 'l' ? listing : 'Everything is Ok'), false);
    await fs.writeFile(file, 'mock');
    assert.deepEqual(await verifyArchivePassword(file, '7z', 'sample'), { entries });
    assert.deepEqual(limits, [20_000, limit]);
  }
});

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

it('cannot declare a ZIP unlocked after reading only the first of two entries', async t => {
  const work = await sandbox(t);
  const manager = new ConversionManager(work);
  await manager.init();
  const file = path.join(work, 'partial.zip');
  const bytes = await new JSZip().file('a.txt', 'a').file('b.txt', 'b').generateAsync({ type: 'nodebuffer' });
  const first = bytes.readUInt32LE(bytes.length - 22 + 16);
  const second = first + 46 + Buffer.byteLength('a.txt');
  bytes.writeUInt16LE(1, second + 8);
  await fs.writeFile(file, bytes);
  assert.deepEqual((await readZipDirectory(file)).map(entry => entry.locked), [false, true]);
  bytes.writeUInt16LE(0xffff, first + 32);
  await fs.writeFile(file, bytes);
  const record = await manager.registerUpload(file, 'partial.zip', 'zip', '');
  assert.equal(record.locked, undefined);
  assert.match(record.inspectionError, /ZIP 目录已损坏/);
  await assert.rejects(manager.runConversion(record.id, 'json'), /ZIP 目录已损坏/);
  assert.equal(manager.outputs.size, 0);
  assert.deepEqual((await fs.readdir(manager.tempRoot)).filter(name => name.startsWith('extract-')), []);
});

it('reads a ZIP64 directory without treating the end record as part of the listing', async t => {
  const file = path.join(await sandbox(t), 'extended.zip');
  const bytes = await new JSZip().file('a.txt', 'a').generateAsync({ type: 'nodebuffer' });
  const end = Buffer.from(bytes.subarray(-22));
  const central = end.readUInt32LE(16);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(1n, 24);
  record.writeBigUInt64LE(1n, 32);
  record.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
  record.writeBigUInt64LE(BigInt(central), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50);
  locator.writeBigUInt64LE(BigInt(bytes.length - 22), 8);
  locator.writeUInt32LE(1, 16);
  end.fill(0xff, 8, 20);
  await fs.writeFile(file, Buffer.concat([bytes.subarray(0, -22), record, locator, end]));
  const [entry] = await readZipDirectory(file);
  assert.equal(entry.name, 'a.txt');
  assert.equal(entry.size, 1);
  assert.equal(entry.locked, false);
  record.writeBigUInt64LE(2n, 32);
  await fs.writeFile(file, Buffer.concat([bytes.subarray(0, -22), record, locator, end]));
  await assert.rejects(readZipDirectory(file), /ZIP 目录已损坏/);
});

it('reports a denied extraction cleanup and does not publish the result', async t => {
  const work = await sandbox(t);
  const manager = new ConversionManager(work);
  await manager.init();
  const file = path.join(work, 'plain.zip');
  await fs.writeFile(file, await new JSZip().file('private.txt', 'private').generateAsync({ type: 'nodebuffer' }));
  const record = await manager.registerUpload(file, 'plain.zip', 'zip', '');
  const remove = fs.rm;
  let denied;
  const blocked = t.mock.method(fs, 'rm', async (item, options) => {
    if (path.basename(item).startsWith('extract-')) {
      denied = item;
      throw Object.assign(new Error('access denied'), { code: 'EACCES' });
    }
    return remove(item, options);
  });
  await assert.rejects(manager.runConversion(record.id, 'json'), { code: 'EACCES' });
  assert.equal(manager.outputs.size, 0);
  assert.deepEqual(await fs.readdir(manager.outputsDir), []);
  blocked.mock.restore();
  await fs.utimes(denied, 1, 1);
  await manager.cleanupStaleTempFiles(86_400_000);
  await assert.rejects(fs.access(denied), { code: 'ENOENT' });
});

it('retains the missing ZIP directory diagnosis as the cause of an incomplete archive', async t => {
  const work = await sandbox(t);
  const manager = new ConversionManager(work);
  await manager.init();
  const file = path.join(work, 'incomplete.zip');
  const zip = await new JSZip().file('a.txt', 'a').generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(file, zip.subarray(0, -22));
  const record = await manager.registerUpload(file, 'incomplete.zip', 'zip', '');
  await assert.rejects(manager.runConversion(record.id, 'targz'), err => {
    assert.equal(err.message, '压缩包已损坏或不完整，无法完整解压');
    assert.match(err.cause.message, /ZIP 目录缺失/);
    return true;
  });
  assert.equal(manager.outputs.size, 0);
});
