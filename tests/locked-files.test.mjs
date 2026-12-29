// Files with a password: they say so when they are added, open with the right password, and never keep it anywhere.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

import { PipelineEngine } from '../dist-server/server/engines/pipelineEngine.js';
import { ConversionManager } from '../dist-server/server/engines/router.js';
import { startMutaboServer } from '../dist-server/server/createApp.js';
import { PdfiumDocument, withPdfDocument } from '../dist-server/server/engines/pdfiumEngine.js';
import { detectSevenZip, resolveSevenZipCommand } from '../dist-server/server/engines/sevenZipLocator.js';
import { toEnglish } from '../dist-server/shared/messages.js';

const run = promisify(execFile);
const FIXTURE = path.join(process.cwd(), 'tests', 'fixtures', 'password.pdf'); // opens with "open"
/** Everything that a command line or an encoding could trip over. */
const PASSWORD = '密 码\\p@ss$%é';

let app;
let work;
let hasSevenZip;

before(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-locked-'));
  app = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: path.join(work, 'data'), defaultOutputDir: path.join(work, 'out') });
  hasSevenZip = (await detectSevenZip()).available;
});
after(async () => {
  await app.close();
  await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const post = async (url, body) => {
  const res = await fetch(`${app.url}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const add = async (...paths) => (await post('/api/register-paths', { paths })).body.files;
const unlock = async (password, file, ...others) => (await post('/api/unlock', { uploadId: file.id, others: others.map((f) => f.id), password })).body.files;
const convert = async (file, targetFormat, options = {}) => {
  const { status, body } = await post('/api/convert', { uploadId: file.id, targetFormat, options });
  return { status, ...body, bytes: body.result && Buffer.from(await (await fetch(`${app.url}${body.result.downloadUrl}`)).arrayBuffer()) };
};

async function pdfWithPassword(name, password, texts) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of texts) doc.addPage([300, 200]).drawText(text, { x: 20, y: 100, size: 18, font });
  const open = await PdfiumDocument.open(await doc.save());
  const { instance, handle } = open;
  const m = instance.module;
  assert.ok(m.EPDF_SetEncryption(handle, password, 'the owner', 0xfffffffc | 0));
  const writer = m.PDFiumExt_OpenFileWriter();
  assert.ok(m.PDFiumExt_SaveAsCopy(handle, writer));
  const size = m.PDFiumExt_GetFileWriterSize(writer);
  const at = m.pdfium.wasmExports.malloc(size);
  m.PDFiumExt_GetFileWriterData(writer, at, size);
  const file = path.join(work, name);
  await fs.writeFile(file, Buffer.from(m.pdfium.HEAPU8.slice(at, at + size)));
  open.close();
  return file;
}

describe('PDFs with a password', () => {
  it('say so, open with the password, and are converted like others', async () => {
    const [locked] = await add(FIXTURE);
    assert.equal(locked.locked, true);
    assert.equal(locked.previewUrl, undefined, 'there is nothing to see yet');

    const refused = await convert(locked, 'txt');
    assert.equal(refused.status, 422);
    assert.equal(refused.locked, true);
    assert.match(refused.error, /设了密码/);
    assert.match(toEnglish(refused.error), /^This file has a password/);

    assert.deepEqual(await unlock('wrong', locked), []);
    const [open] = await unlock('open', locked);
    assert.equal(open.id, locked.id);
    assert.equal(open.locked, false);
    assert.equal(open.nativePath, FIXTURE, 'results still go next to the original');
    assert.ok(open.metadata.pages >= 1);
    assert.equal((await fetch(`${app.url}${open.previewUrl.replace('/preview/', '/picture/')}`)).status, 200);

    for (const target of ['txt', 'png', 'docx', 'pdf']) assert.equal((await convert(open, target)).status, 200, target);
    const { bytes } = await convert(open, 'pdf', { pdfOperation: 'compress' });
    assert.ok(await withPdfDocument(bytes, (doc) => doc.pageCount), 'the result opens without a password');
  });

  it('marks results of unlocked sources for private history through merges and chained conversions', async () => {
    const [locked] = await add(FIXTURE);
    const [open] = await unlock('open', locked);
    const text = await app.manager.runConversion(open.id, 'txt');
    assert.equal(text.sensitive, true);
    const again = await app.manager.registerOutputAsNewUpload(text.jobId);
    const second = await app.manager.runConversion(again.id, 'docx');
    assert.equal(second.sensitive, true);
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Public');
    const file = path.join(work, 'public.pdf');
    await fs.writeFile(file, await pdf.save());
    const [clean] = await add(file);
    assert.ok(!(await app.manager.runConversion(clean.id, 'txt')).sensitive);
    const merged = await app.manager.runPdfMerge([clean.id, open.id]);
    assert.equal(merged.sensitive, true);
    assert.equal((await fetch(`${app.url}/api/results/${merged.jobId}/details`)).status, 404);
    const saved = (await post('/api/pdf/merge', { uploadIds: [clean.id, open.id] })).body.result;
    assert.ok(saved.savedPath);
    const fromPath = (await post('/api/register-paths', {
      paths: [saved.savedPath], sourceJobId: saved.jobId, sensitive: false,
    })).body.files[0];
    assert.equal(fromPath.sensitive, true);
    assert.equal((await convert(fromPath, 'txt')).result.sensitive, true);
    const fromJob = (await post(`/api/chain/${saved.jobId}`, {})).body.file;
    assert.equal(fromJob.sensitive, true);
    const afterRestart = (await post('/api/register-paths', {
      paths: [saved.savedPath], sourceJobId: 'expired', sensitive: true,
    })).body.files[0];
    assert.equal((await convert(afterRestart, 'txt')).result.sensitive, true);
    const unrelated = (await post('/api/register-paths', { paths: [file], sourceJobId: saved.jobId })).body.files[0];
    assert.ok(!unrelated.sensitive);
    const engine = new PipelineEngine(work, app.manager);
    const { outputs } = await engine.runPipeline({
      uploadIds: [clean.id, open.id],
      steps: [
        { id: 'merge', type: 'pdf-merge', enabled: true },
        { id: 'word', type: 'ocr-extract', targetFormat: 'docx', options: { ocrMode: 'off' }, enabled: true },
        { id: 'pack', type: 'archive-pack', archiveFormat: 'zip', enabled: true },
      ],
    });
    assert.equal(outputs.length, 1);
    assert.equal(outputs[0].sensitive, true);
    assert.match(outputs[0].warnings.join(' '), /文字.*版式/);
  });

  it('supplies the listing and command for a live ordinary job without caching them', async () => {
    const zip = new JSZip();
    zip.file('readme.txt', 'Hello');
    const source = path.join(work, 'ordinary.zip');
    await fs.writeFile(source, await zip.generateAsync({ type: 'nodebuffer' }));
    const [file] = await add(source);
    const { result } = await convert(file, 'tar');
    const details = () => fetch(`${app.url}/api/results/${result.jobId}/details`);
    const response = await details();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(result.archiveEntries[0].name, 'readme.txt');
    assert.ok(result.commandSummary);
    assert.deepEqual(await response.json(), { archiveEntries: result.archiveEntries, commandSummary: result.commandSummary });
    await app.manager.release(file.id, result.jobId);
    assert.equal((await details()).status, 404);
  });

  it('refuses a changed original before unlocking and blocks direct previews while locked', async () => {
    const file = path.join(work, 'changed.pdf');
    await fs.copyFile(FIXTURE, file);
    const [locked] = await add(file);
    for (const kind of ['preview', 'picture']) {
      assert.equal((await fetch(`${app.url}/api/${kind}/upload/${locked.id}`)).status, 404);
    }
    await fs.appendFile(file, '\n% changed');
    const response = await post('/api/unlock', { uploadId: locked.id, password: 'open' });
    assert.equal(response.status, 409);
    assert.match(response.body.error, /原文件已更改/);
    assert.equal(app.manager.uploads.get(locked.id).locked, true);
    await fs.access(file);
  });

  it('keeps a native PDF separate from its decrypted snapshot even inside the temp directory', async () => {
    const file = path.join(app.manager.uploadsDir, 'my-original.pdf');
    await fs.copyFile(FIXTURE, file);
    await fs.utimes(file, 1, 1);
    const [locked] = await add(file);
    const [opened] = await unlock('open', locked);
    const snapshot = app.manager.uploads.get(opened.id).filePath;
    assert.notEqual(snapshot, file);
    assert.equal(opened.nativePath, file);
    assert.equal((await fetch(app.url + opened.previewUrl)).status, 200);
    await app.manager.release(opened.id);
    await app.manager.cleanupStaleTempFiles(86_400_000);
    await assert.rejects(fs.access(snapshot), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(file), await fs.readFile(FIXTURE));
  });

  it('take a password in any script, and one password for several of them', async () => {
    const [a, b, c] = await add(
      await pdfWithPassword('a.pdf', PASSWORD, ['First of A', 'Second of A']),
      await pdfWithPassword('b.pdf', PASSWORD, ['Only one of B']),
      await pdfWithPassword('c.pdf', 'another', ['C'])
    );
    assert.deepEqual([a, b, c].map((f) => f.locked), [true, true, true]);

    const merged = await post('/api/pdf/merge', { uploadIds: [a.id, b.id] });
    assert.equal(merged.body.locked, true);
    assert.match(merged.body.error, /「a\.pdf」设了密码/);

    const opened = await unlock(PASSWORD, a, b, c);
    assert.deepEqual(opened.map((f) => f.originalName), ['a.pdf', 'b.pdf']);
    assert.equal(opened[0].metadata.pages, 2);
    assert.match((await convert(a, 'txt')).bytes.toString(), /First of A[\s\S]*Second of A/);
    const both = await post('/api/pdf/merge', { uploadIds: [a.id, b.id] });
    assert.equal(both.status, 200, JSON.stringify(both.body));
    assert.equal((await convert(c, 'txt')).status, 422, 'the other one stays shut');
  });

  it('reports failures per selected file and never touches an unselected sibling', async () => {
    const [primary, selected, untouched] = await add(FIXTURE, await pdfWithPassword('other.pdf', 'different', ['private']), FIXTURE);
    const { status, body } = await post('/api/unlock', { uploadId: primary.id, password: 'open', others: [selected.id, selected.id] });
    assert.equal(status, 200);
    assert.deepEqual(body.files.map(f => f.id), [primary.id]);
    assert.deepEqual(body.failures, [{ id: selected.id, error: '密码不正确' }]);
    assert.equal((await convert(untouched, 'txt')).locked, true);
    assert.equal((await post('/api/unlock', { uploadId: primary.id, password: 'open', others: [untouched.id] })).status, 400);
    assert.equal((await convert(untouched, 'txt')).locked, true);
  });

  it('cancelling during the write removes the plaintext copy and keeps the original locked', async t => {
    const manager = new ConversionManager(path.join(work, 'cancelled'));
    await manager.init();
    const record = await manager.registerUpload(FIXTURE, 'password.pdf', 'pdf', '');
    const controller = new AbortController();
    const open = fs.open;
    t.mock.method(fs, 'open', async (...args) => {
      const handle = await open(...args);
      if (path.dirname(args[0]) === manager.uploadsDir) {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async data => {
          await write(data);
          controller.abort();
        };
      }
      return handle;
    });
    await assert.rejects(manager.unlock(record.id, 'open', controller.signal), { name: 'ConversionCancelledError' });
    assert.equal(record.filePath, FIXTURE);
    assert.equal(record.locked, true);
    assert.deepEqual(await fs.readdir(manager.uploadsDir), []);
  });

  it('reports an inaccessible temporary copy and keeps it tracked for a cleanup retry', async t => {
    const manager = new ConversionManager(path.join(work, 'cleanup'));
    await manager.init();
    const record = await manager.registerUpload(FIXTURE, 'password.pdf', 'pdf', '');
    await manager.unlock(record.id, 'open');
    const copy = record.filePath;
    assert.notEqual(copy, FIXTURE);
    const remove = fs.rm;
    const blocked = t.mock.method(fs, 'rm', async (file, options) => {
      if (file === copy) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return remove(file, options);
    });
    await assert.rejects(manager.release(record.id), { code: 'EACCES' });
    assert.equal(manager.uploads.get(record.id).filePath, copy);
    blocked.mock.restore();
    await manager.release(record.id);
    await assert.rejects(fs.access(copy), { code: 'ENOENT' });
    await fs.access(FIXTURE);
  });

  it('leave no copy without a password behind', async () => {
    const temp = path.join(work, 'data', 'mutabo-runtime-tmp', 'uploads');
    assert.ok((await fs.readdir(temp)).some((name) => name.startsWith('opened-')));
    const other = await startMutaboServer({ projectRoot: process.cwd(), port: 0, serveDist: false, userDataDir: path.join(work, 'other'), defaultOutputDir: path.join(work, 'out') });
    const { files } = await (await fetch(`${other.url}/api/register-paths`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [FIXTURE] }) })).json();
    await fetch(`${other.url}/api/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId: files[0].id, password: 'open' }) });
    const uploads = path.join(work, 'other', 'mutabo-runtime-tmp', 'uploads');
    assert.equal((await fs.readdir(uploads)).length, 1);
    await other.close();
    assert.deepEqual(await fs.readdir(uploads).catch(() => []), []);
    // Nor when the app was ended by force: it is gone at the next start, and nothing else is
    await fs.mkdir(uploads, { recursive: true });
    for (const name of ['opened-abc.pdf', 'other.pdf']) await fs.writeFile(path.join(uploads, name), await fs.readFile(FIXTURE));
    const manager = new ConversionManager(path.join(work, 'other'));
    await manager.init();
    assert.deepEqual(await fs.readdir(manager.uploadsDir), ['other.pdf']);
    // While the app stays open, it goes after a day like every other temporary file
    const upload = await manager.registerUpload(FIXTURE, 'mine.pdf', 'pdf', '');
    upload.createdAt = 0;
    await manager.unlock(upload.id, 'open');
    await manager.releaseOldFiles(60_000);
    assert.equal((await fs.readdir(manager.uploadsDir)).length, 2);
    upload.createdAt = 0;
    await manager.releaseOldFiles(60_000);
    assert.equal((await fs.readdir(manager.uploadsDir)).filter((name) => name.startsWith('opened-')).length, 0);
    await fs.access(FIXTURE);
  });

  it('refuse a request without a password', async () => {
    const [file] = await add(FIXTURE);
    for (const password of ['', undefined, 3, 'two\nlines']) assert.equal((await post('/api/unlock', { uploadId: file.id, password })).status, 400);
    assert.equal((await post('/api/unlock', { uploadId: 'gone', password: 'x' })).status, 404);
  });
});

describe('Archives with a password', () => {
  let source;
  const pack = async (name, password, ...switches) => {
    const file = path.join(work, name);
    await run(await resolveSevenZipCommand(), ['a', '-y', `-p${password}`, ...switches, '--', file, '*'], { cwd: source });
    return file;
  };
  const namesIn = async (bytes) => Object.values((await JSZip.loadAsync(bytes)).files).filter((f) => !f.dir).map((f) => f.name).sort();

  before(async () => {
    source = path.join(work, 'source');
    await fs.mkdir(path.join(source, 'folder'), { recursive: true });
    await fs.writeFile(path.join(source, 'note.txt'), 'locked away');
    await fs.writeFile(path.join(source, 'folder', '说明.txt'), '你好');
    await fs.writeFile(path.join(source, 'large.bin'), Buffer.alloc(300_000, 'abcdefg'));
  });

  it('open with it, whether or not their names are locked too', async (t) => {
    if (!hasSevenZip) return t.skip('7-Zip is not installed');
    const files = await add(
      await pack('names.7z', PASSWORD),
      await pack('all.7z', PASSWORD, '-mhe=on'),
      await pack('old.zip', 'only ascii "here"'.replaceAll('"', ''), '-tzip', '-mem=ZipCrypto'),
      await pack('new.zip', 'only ascii here', '-tzip', '-mem=AES256')
    );
    assert.deepEqual(files.map((f) => f.locked), [true, true, true, true]);
    for (const [i, file] of files.entries()) {
      const password = i < 2 ? PASSWORD : 'only ascii here';
      const target = i < 2 ? 'zip' : 'targz';
      assert.equal((await convert(file, target)).locked, true, file.originalName);
      assert.deepEqual(await unlock('nope', file), [], file.originalName);
      const [open] = await unlock(password, file);
      assert.equal(open?.locked, false, file.originalName);
      assert.ok(open.metadata.entries >= 3, file.originalName);
      assert.doesNotMatch(JSON.stringify(open), /p@ss|only ascii/, 'the password is not sent back');
      const { status, bytes, result, error } = await convert(file, target);
      assert.equal(status, 200, `${file.originalName}: ${error}`);
      assert.doesNotMatch(JSON.stringify(result), /p@ss|only ascii/);
      if (target === 'zip') {
        assert.deepEqual(await namesIn(bytes), ['folder/说明.txt', 'large.bin', 'note.txt']);
        assert.equal(await (await JSZip.loadAsync(bytes)).file('note.txt').async('string'), 'locked away');
      } else {
        assert.deepEqual(result.archiveEntries.filter((e) => !e.isDir).map((e) => e.name).sort(), ['folder/说明.txt', 'large.bin', 'note.txt']);
      }
    }
  });

  it('keep Chinese names that were not written in Unicode', async (t) => {
    if (!hasSevenZip) return t.skip('7-Zip is not installed');
    const dir = path.join(work, 'gbk');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'abcdefgh.txt'), 'terms');
    const file = path.join(work, 'gbk.zip');
    await run(await resolveSevenZipCommand(), ['a', '-tzip', '-psecret', '--', file, '*'], { cwd: dir });
    // "合同说明" as Chinese Windows writes it
    const bytes = (await fs.readFile(file)).toString('latin1').replaceAll('abcdefgh', '\xba\xcf\xcd\xac\xcb\xb5\xc3\xf7');
    await fs.writeFile(file, Buffer.from(bytes, 'latin1'));
    const [locked] = await add(file);
    assert.equal((await unlock('secret', locked)).length, 1);
    assert.deepEqual(await unlock('wrong', ...(await add(file))), []);
    if (process.platform !== 'win32') return; // elsewhere 7-Zip knows no other encodings
    const { result, error } = await convert(locked, 'targz');
    assert.ok(result, error);
    assert.deepEqual(result.archiveEntries.map((e) => e.name), ['合同说明.txt']);
  });

  it('still tell their checksum while they are locked', async (t) => {
    if (!hasSevenZip) return t.skip('7-Zip is not installed');
    const [file] = await add(await pack('sum.7z', PASSWORD, '-mhe=on'));
    assert.equal((await convert(file, 'hash')).status, 200);
  });

  it('are nothing special without a password', async () => {
    const zip = new JSZip();
    zip.file('a.txt', 'a');
    const file = path.join(work, 'plain.zip');
    await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }));
    const [plain] = await add(file);
    assert.ok(!plain.locked);
    assert.ok(plain.previewUrl);
  });
});
