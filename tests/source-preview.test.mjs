// Exercise the same dialog, keyboard handling and file selection as in the conversion settings.
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const { createWindow } = createRequire(createRequire(import.meta.url).resolve('turndown'))('@mixmark-io/domino');

describe('Preview before conversion', () => {
  let vite, root, createRoot, createElement, flushSync, SourcePreview, layerOpen, applyLang;
  before(async () => {
    const window = createWindow('<!doctype html><main></main>');
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    globalThis.window = window;
    for (const name of ['document', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'getComputedStyle']) globalThis[name] = window[name];
    vite = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
    ({ createElement } = await import('react'));
    ({ createRoot } = await import('react-dom/client'));
    ({ flushSync } = await import('react-dom'));
    ({ SourcePreview } = await vite.ssrLoadModule('/src/inspect/SourcePreview.tsx'));
    ({ layerOpen } = await vite.ssrLoadModule('/src/ui/layers.tsx'));
    ({ applyLang } = await vite.ssrLoadModule('/src/i18n/lang.ts'));
  });
  afterEach(() => root.unmount());
  after(() => vite.close());

  function open(file, lang = 'en') {
    applyLang(lang);
    const place = document.querySelector('main');
    root = createRoot(place);
    const item = Object.freeze({ id: 'chosen', originalName: 'sample', size: 152, category: 'document', status: 'idle', ...file });
    flushSync(() => root.render(createElement(SourcePreview, { item, details: file.sourceFormat })));
    assert.equal(document.querySelector('[role=dialog]'), null);
    flushSync(() => place.querySelector('button').click());
    assert.ok(layerOpen());
    return document.querySelector('[role=dialog]');
  }

  it('requests just the selected page, recovers from a page error, and releases the keys on Escape', () => {
    const box = open({ sourceFormat: 'pdf', metadata: { pages: 3 } });
    const page = () => box.querySelector('img');
    const next = box.querySelector('[aria-label="Next page"]');
    assert.equal(page().getAttribute('src'), '/api/picture/upload/chosen?wide=1');
    flushSync(() => page().dispatchEvent(new window.Event('load')));
    assert.equal(box.querySelector('[aria-label="Previous page"]').getAttribute('aria-disabled'), 'true');
    flushSync(() => next.click());
    flushSync(() => next.click()); // still loading
    assert.equal(box.querySelectorAll('img').length, 1);
    assert.equal(page().getAttribute('src'), '/api/picture/upload/chosen?wide=1&page=1');
    flushSync(() => page().dispatchEvent(new window.Event('error')));
    assert.match(box.textContent, /Could not open/);
    flushSync(() => box.querySelector('[aria-label="Previous page"]').click());
    assert.ok(page());
    flushSync(() => window.dispatchEvent(Object.assign(new window.Event('keydown'), { key: 'Escape' })));
    assert.equal(layerOpen(), false);
  });

  it('uses a bounded picture instead of the original file or a previous result', () => {
    const box = open({ sourceFormat: 'gif', category: 'image', metadata: { pages: 8 }, previewUrl: '/raw', result: { previewUrl: '/result' } });
    assert.equal(box.querySelector('img').getAttribute('src'), '/api/picture/upload/chosen?wide=1');
    assert.match(box.textContent, /first frame/);
    assert.equal(box.querySelector('[aria-label="Next page"]'), null);
  });

  it('shows markup literally and marks partial text even for a file larger than the picture limit', () => {
    const textSnippet = '<script>bad()</script><img src="external">';
    const box = open({ sourceFormat: 'html', size: 100_000_000, textSnippet });
    assert.ok(box.textContent.includes(textSnippet));
    assert.equal(box.querySelector('script, iframe, img'), null);
    assert.match(box.textContent, /Only the beginning/);
    flushSync(() => box.querySelector('[aria-label="Close"]').click());
    assert.equal(layerOpen(), false);
  });

  it('shows the whole SVG as literal text and returns focus without letting the backdrop take it', () => {
    const textSnippet = '<svg><path/></svg>';
    const box = open({ sourceFormat: 'svg', category: 'image', textSnippet, metadata: { snippetTruncated: false } });
    assert.match(box.textContent, /Original text/);
    assert.ok(box.textContent.includes(textSnippet));
    const down = new window.Event('pointerdown', { bubbles: true, cancelable: true });
    flushSync(() => box.parentElement.dispatchEvent(down));
    assert.equal(down.defaultPrevented, true);
    assert.equal(layerOpen(), false);
  });

  // Let the mocked response resolve and React commit its update.
  async function afterResponse() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }

  it('does not display an old text snippet while the desktop file is checked or after it changed', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 409 }));
    const box = open({ sourceFormat: 'txt', nativePath: 'old.txt', textSnippet: 'Old text' });
    assert.ok(!box.textContent.includes('Old text'));
    assert.equal(request.mock.calls[0].arguments[1].method, 'HEAD');
    await afterResponse();
    assert.match(box.textContent, /has changed/);
    assert.ok(!box.textContent.includes('Old text'));
  });

  it('checks the file again when the preview is reopened before it finishes fading out', async (t) => {
    let status = 200;
    const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
    const first = open({ sourceFormat: 'txt', nativePath: 'plan.txt', textSnippet: 'First version' });
    await afterResponse();
    assert.match(first.textContent, /First version/);
    status = 409;
    flushSync(() => window.dispatchEvent(Object.assign(new window.Event('keydown'), { key: 'Escape' })));
    flushSync(() => document.querySelector('main button').click());
    assert.equal(request.mock.callCount(), 2);
    const again = document.querySelector('[role=dialog]');
    assert.doesNotMatch(again.textContent, /First version/);
    await afterResponse();
    assert.match(again.textContent, /has changed/);
  });

  for (const [file, notice] of [
    [{ sourceFormat: 'zip', category: 'archive' }, /暂不支持预览 ZIP/],
    [{ sourceFormat: 'pdf', size: 100_000_000 }, /太大/],
    [{ sourceFormat: 'png', category: 'image', metadata: { width: 12000, height: 8000 } }, /太大/],
    [{ sourceFormat: 'txt', size: 0 }, /空的/],
    [{ sourceFormat: 'txt' }, /读不到/],
  ]) {
    it(`explains why there is no ${file.sourceFormat} preview (${notice})`, () => {
      const box = open(file, 'zh');
      assert.match(box.querySelector('[role=status]').textContent, notice);
      assert.equal(box.querySelector('img, iframe'), null);
    });
  }
});
