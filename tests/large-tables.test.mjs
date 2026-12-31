// Large tables are converted beside the app, not inside of it, and end up complete.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { PDFDocument } from 'pdf-lib';
import * as XLSX from 'xlsx';

import { runDataJob } from '../dist-server/server/engines/dataJob.js';
import { configureDocumentPrinter } from '../dist-server/server/engines/docEngine.js';
import { runInOwnProcess } from '../dist-server/server/engines/ownProcess.js';
import { countLines, startOf } from '../dist-server/server/engines/textDecoding.js';
import { createConverter } from './helpers/convert.mjs';

const table = (rows, cell = (i) => `name ${i}`) => `id,name,price\n${Array.from({ length: rows }, (_, i) => `${i},${cell(i)},${i}.50`).join('\n')}\n`;

describe('Large tables', () => {
  let c;
  before(async () => (c = await createConverter('large')));
  after(() => c.dispose());
  const fileOf = async (name, content) => {
    const file = path.join(c.work, name);
    await fs.writeFile(file, content);
    return file;
  };

  it('leave the app free to answer meanwhile', async () => {
    const input = await fileOf('busy.csv', table(120_000));
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 10);
    const steps = [];
    const output = path.join(c.work, 'busy.xlsx');
    const result = await runDataJob(input, 'csv', 'xlsx', output, {}, c.work, (percent) => steps.push(percent));
    clearInterval(beat);
    assert.equal(result.metadata.records, 120_000);
    assert.ok(longest < 1000, `the app stood still for ${Math.round(longest)} ms`);
    assert.ok(steps.length >= 2);
    const sheet = Object.values(XLSX.read(await fs.readFile(output)).Sheets)[0];
    assert.deepEqual([sheet['!ref'], sheet.C120001.v, sheet.C120001.t], ['A1:C120001', 119_999.5, 'n']);
    assert.deepEqual((await fs.readdir(c.work)).filter((name) => name.startsWith('data-')), [], 'nothing is left behind');
  });

  it('stop at once when they are cancelled', async () => {
    const input = await fileOf('cancel.csv', table(300_000));
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 700);
    const from = performance.now();
    await assert.rejects(runDataJob(input, 'csv', 'xlsx', path.join(c.work, 'cancel.xlsx'), {}, c.work, undefined, cancel.signal), { name: 'ConversionCancelledError' });
    assert.ok(performance.now() - from < 3000);
  });

  it('do not go on when the app has been ended from outside', async () => {
    const input = await fileOf('orphan.csv', table(900_000));
    const output = path.join(c.work, 'orphan.xlsx');
    const app = await fileOf('app.mjs', `
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const { fork } = cp;
      let worker;
      cp.fork = (...args) => (worker = fork(...args));
      syncBuiltinESMExports();
      const { runInOwnProcess } = await import(${JSON.stringify(new URL('../dist-server/server/engines/ownProcess.js', import.meta.url).href)});
      const job = ${JSON.stringify({ engine: 'data', inputPath: input, sourceFormat: 'csv', targetFormat: 'xlsx', outputPath: output, options: {}, tempDir: c.work })};
      await runInOwnProcess(job, () => 'crashed', () => console.log(worker.pid));
    `);
    const running = spawn(process.execPath, [app], { stdio: ['ignore', 'pipe', 'inherit'] });
    const worker = await new Promise((resolve) => running.stdout.once('data', (line) => resolve(parseInt(line, 10))));
    await new Promise((done) => setTimeout(done, 300)); // in the middle of it
    running.kill('SIGKILL');
    const isThere = () => {
      try {
        return process.kill(worker, 0);
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 100 && isThere(); i++) await new Promise((done) => setTimeout(done, 100));
    assert.ok(!isThere(), 'the worker has ended too');
    await assert.rejects(fs.access(output));
  });

  it('are printed by the app, which has the window for it', async () => {
    const printed = [];
    configureDocumentPrinter(async (pageUrl, outputPath) => {
      printed.push(await fs.readFile(new URL(pageUrl), 'utf-8'));
      const pdf = await PDFDocument.create();
      pdf.addPage();
      await fs.writeFile(outputPath, await pdf.save());
    });
    try {
      const job = { engine: 'data', inputPath: await fileOf('print.csv', table(20)), sourceFormat: 'csv', targetFormat: 'pdf', outputPath: path.join(c.work, 'print.pdf'), options: {}, tempDir: c.work };
      const result = await runInOwnProcess(job, () => 'crashed');
      assert.equal(result.metadata.records, 20);
      assert.equal(printed.length, 1);
      assert.match(printed[0], /name 19/);

      configureDocumentPrinter(() => Promise.reject(Object.assign(new Error('gone'), { code: 'PAGE_GONE' })));
      await assert.rejects(runInOwnProcess(job, () => 'crashed'), /内存不够/);
    } finally {
      configureDocumentPrinter(undefined);
    }
  });

  it('go on in another sheet where one is full', async () => {
    const { bytes, warnings } = await c.convert('rows.csv', `n\n${'1\n'.repeat(1_048_576)}`, 'xlsx');
    const book = XLSX.read(bytes, { sheetRows: 3 });
    assert.equal(book.SheetNames.length, 2);
    assert.deepEqual(book.SheetNames.map((name) => book.Sheets[name].A1.v), ['n', 'n']);
    assert.deepEqual(book.SheetNames.map((name) => book.Sheets[name]['!fullref'] ?? book.Sheets[name]['!ref']), ['A1:A1048576', 'A1:A2']);
    assert.match(warnings.join(), /1048576 行.*2 个工作表/);
    assert.ok(bytes.length < 16_000_000, `the workbook is packed, not ${bytes.length} bytes`);
  });

  it('say what Excel cannot hold', async () => {
    const long = await c.convert('long.json', JSON.stringify([{ a: 'x'.repeat(40_000), b: 1 }]), 'xlsx');
    assert.equal(Object.values(XLSX.read(long.bytes).Sheets)[0].A2.v.length, 32_767);
    assert.match(long.warnings.join(), /有 1 个单元格超过 Excel 的上限/);
    const wide = `${Array.from({ length: 16_385 }, (_, i) => `c${i}`).join(',')}\n1\n`;
    await assert.rejects(c.convert('wide.csv', wide, 'xlsx'), /16385 列.*CSV/);
  });

  it('refuse YAML that repeats itself without end', async () => {
    const levels = Array.from({ length: 9 }, (_, i) => `l${i + 1}: &l${i + 1} [${Array(9).fill(`*l${i}`).join(', ')}]`);
    await assert.rejects(c.convert('bomb.yaml', `l0: &l0 [x, x, x]\n${levels.join('\n')}\n`, 'json'), /重复了太多次/);
    const { text } = await c.convert('anchors.yaml', 'base: &b {a: 1}\none: *b\ntwo: *b\n', 'json');
    assert.deepEqual(JSON.parse(text), { base: { a: 1 }, one: { a: 1 }, two: { a: 1 } });
  });
});

describe('Previews', () => {
  it('do not keep the whole text in memory', () => {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc');
    const pieces = [];
    gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20; i++) pieces.push(startOf(Buffer.alloc(5_000_000, 65 + i).toString('latin1'), 1000));
    gc();
    assert.ok(process.memoryUsage().heapUsed - before < 5_000_000);
    assert.equal(pieces[1], 'B'.repeat(1000));
  });

  it('count lines and cut texts', () => {
    assert.deepEqual(['', 'a', 'a\nb', 'a\r\nb\r\n'].map(countLines), [1, 1, 2, 3]);
    assert.equal(startOf('你好世界', 2), '你好');
    assert.equal(startOf('ab', 5), 'ab');
  });
});
