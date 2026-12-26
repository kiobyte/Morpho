// Documents become PDF with the browser that the app itself runs in, without starting another one for every file.
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import electron from 'electron';
import { configureDocumentPrinter, renderHtmlToPdf } from '../dist-server/server/engines/docEngine.js';

const noScreen = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;

describe('Printing with the browser of the app', { skip: noScreen && 'Electron needs a screen' }, () => {
  let work;
  let report;
  before(async () => {
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-print-'));
    const script = fileURLToPath(new URL('./helpers/print-in-electron.cjs', import.meta.url));
    const isRoot = process.getuid?.() === 0; // Chromium's sandbox does not work for root
    const child = spawn(electron, [...(isRoot ? ['--no-sandbox'] : []), script, work], { stdio: 'ignore', timeout: 110_000 });
    await new Promise((resolve, reject) => child.once('exit', resolve).once('error', reject));
    report = JSON.parse(await fs.readFile(path.join(work, 'report.json'), 'utf8'));
    assert.equal(report.error, undefined);
  }, { timeout: 120_000 });
  after(() => fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it('prints several documents at a time, each with its own text', () => {
    assert.deepEqual(report.engines, Array(4).fill('Chromium PDF'));
    report.texts.forEach((text, i) => assert.deepEqual(text.match(/This is document \d/g), [`This is document ${i + 1}`]));
  });

  it('does not show what is meant for browsers without scripts', () => {
    assert.match(report.noscript, /the text/);
    assert.doesNotMatch(report.noscript, /JavaScript/);
  });

  it('goes on beside a document that is never done, which ends as soon as it is stopped', () => {
    assert.equal(report.besideEndless, 'busy');
    assert.equal(report.endless, 'AbortError');
    assert.equal(report.processesLeft, 0);
  });

  it('prints a document again when its page has crashed', () => {
    assert.equal(report.afterCrash.crashes, 1);
    assert.equal(report.afterCrash.pages, 2);
    assert.equal(report.afterCrash.engine, 'Chromium PDF');
    assert.match(report.afterCrash.text, /still here/);
  });

  it('gives a document nothing but itself: no network, no scripts, no other file', () => {
    assert.deepEqual(report.stranger.requests, []);
    assert.match(report.stranger.text, /first line[\s\S]*last line/);
    assert.doesNotMatch(report.stranger.text, /RAN|OUTSIDE|SECRET/);
  });

  it('leaves no page behind, and does not look like the last window closing', () => {
    assert.equal(report.pagesLeft, 0);
    assert.equal(report.windowsClosed, false);
  });
});

describe('When the browser of the app cannot print', () => {
  let work;
  before(async () => void (work = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-print-'))));
  afterEach(() => configureDocumentPrinter(undefined));
  after(() => fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it('tries once more, then makes the PDF another way', { timeout: 60_000 }, async () => {
    const pages = [];
    configureDocumentPrinter(async (url) => {
      pages.push(await fs.readFile(fileURLToPath(url), 'utf8'));
      throw new Error('crashed');
    });
    const output = path.join(work, 'other.pdf');
    assert.notEqual(await renderHtmlToPdf('<p>text</p>', output, {}, work), 'Chromium PDF');
    assert.equal(pages.length, 2);
    assert.match(pages[0], /^\uFEFF?<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
    assert.equal((await fs.readFile(output)).subarray(0, 5).toString(), '%PDF-');
    assert.deepEqual(await fs.readdir(work), ['other.pdf']);
  });

  it('does not start over when the conversion was stopped', async () => {
    const controller = new AbortController();
    let calls = 0;
    configureDocumentPrinter(async (_url, _output, signal) => {
      calls++;
      controller.abort();
      signal.throwIfAborted();
    });
    await assert.rejects(renderHtmlToPdf('<p>text</p>', path.join(work, 'stopped.pdf'), {}, work, controller.signal), /取消|cancel/i);
    assert.equal(calls, 1);
  });
});
