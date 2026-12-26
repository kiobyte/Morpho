// The list of files in the window: long lists keep only the rows near the visible part, without losing their place, their order or the row in use.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const SCREEN = 840;

describe('List of files', () => {
  let vite;
  let rows;
  let FileList;
  before(async () => {
    globalThis.window ??= new EventTarget();
    vite = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
    rows = await vite.ssrLoadModule('/src/views/rows.ts');
    ({ FileList } = await vite.ssrLoadModule('/src/views/FileList.tsx'));
  });
  after(() => vite.close());

  const files = (n) =>
    Array.from({ length: n }, (_, i) => ({ id: `f${i}`, originalName: `note ${i}.json`, sourceFormat: 'json', category: 'data', size: 9, targetFormat: 'csv', options: {}, status: 'idle', progress: 0 }));
  /** The rows that are drawn first, with their attributes. */
  const drawn = (items, selected = items[0]) => {
    const html = renderToStaticMarkup(createElement(FileList, { conv: { items, pdfToolboxBusy: null }, selected, height: SCREEN, reaching: false }));
    return [...html.matchAll(/<li ([^>]*data-file[^>]*)>/g)].map(([, tag]) => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])));
  };

  it('draws a short list as a whole', () => {
    const all = drawn(files(12));
    assert.deepEqual(all.map((row) => row['data-file']), files(12).map((f) => f.id));
    assert.ok(all.every((row) => !/margin/.test(row.style ?? '')));
  });

  it('draws as many rows of a very long list as of a long one', () => {
    const [long, longer] = [drawn(files(300)), drawn(files(3000))];
    assert.ok(long.length * rows.ROW > SCREEN, 'the window is full');
    assert.ok(long.length < 60, `${long.length} rows`);
    assert.equal(longer.length, long.length);
  });

  it('tells screen readers about the rows that are not drawn', () => {
    const items = files(3000);
    for (const row of drawn(items, items[2000])) {
      assert.equal(row['aria-setsize'], '3000');
      assert.equal(row['aria-posinset'], String(Number(row['data-file'].slice(1)) + 1));
    }
  });

  it('keeps the chosen row in reach of the keyboard, at its place', () => {
    const items = files(3000);
    const all = drawn(items, items[2000]);
    const chosen = all.at(-1);
    assert.deepEqual([chosen['data-file'], chosen['aria-selected'], chosen.tabindex], ['f2000', 'true', '0']);
    const skipped = Number(chosen['aria-posinset']) - Number(all.at(-2)['aria-posinset']) - 1;
    assert.match(chosen.style, new RegExp(`margin-top:${skipped * rows.ROW}px`));
  });

  it('covers the visible part wherever it is, and changes only every few rows', () => {
    const { ROW, firstRow, rowsNear } = rows;
    const changes = new Set();
    for (let scrolled = 0; scrolled <= 500 * ROW - SCREEN; scrolled += 7) {
      const near = rowsNear(500, firstRow(scrolled), SCREEN, []);
      changes.add(near[0]);
      assert.ok(near[0] === 0 || near[0] * ROW < scrolled, `above ${scrolled}`);
      assert.ok(near.at(-1) === 499 || (near.at(-1) + 1) * ROW > scrolled + SCREEN, `below ${scrolled}`);
      assert.equal(near.length, near.at(-1) - near[0] + 1, 'no gaps');
    }
    assert.ok(changes.size < 500 / 3);
  });

  it('does not lose rows in use, and does not list any twice', () => {
    const { rowsNear } = rows;
    assert.deepEqual(rowsNear(5, 0, SCREEN, [4, 4, -1, 9]), [0, 1, 2, 3, 4]);
    const near = rowsNear(500, 200, SCREEN, [499, 3, 205, 3, -1]);
    assert.deepEqual([near[0], near.at(-1)], [3, 499]);
    assert.equal(new Set(near).size, near.length);
    assert.deepEqual(rowsNear(10, 400, SCREEN, []).at(-1), 9, 'after most files were removed');
    assert.deepEqual(rowsNear(0, 0, SCREEN, [-1]), []);
  });

  it('moves a dragged row over rows that are not drawn, and keeps every file', () => {
    const { moveTo } = rows;
    const ids = files(500).map((f) => f.id);
    const down = moveTo(ids, 'f5', 40);
    assert.deepEqual([down[4], down[5], down[39], down[40], down[41]], ['f4', 'f6', 'f40', 'f5', 'f41']);
    assert.deepEqual([...down].sort(), [...ids].sort());
    assert.deepEqual(moveTo(down, 'f5', 5), ids);
    assert.equal(moveTo(ids, 'f5', -1), ids, 'was removed in the meantime');
  });

  it('sets the language of the page only when it changes: every time, the browser would style everything again', async () => {
    const { applyLang } = await vite.ssrLoadModule('/src/i18n/lang.ts');
    const set = [];
    globalThis.document = { documentElement: { set lang(value) { set.push(value); } } };
    try {
      for (const lang of ['zh', 'zh', 'zh', 'en', 'en', 'zh']) applyLang(lang);
    } finally {
      delete globalThis.document;
    }
    assert.deepEqual(set, ['zh-CN', 'en', 'zh-CN']);
  });
});
