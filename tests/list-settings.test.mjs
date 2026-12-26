// Files in the list: what was set stays when the format changes, and one file can be the model for all others of its kind.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

describe('Settings of the files in the list', () => {
  let vite;
  let withTarget;
  let similarTo;
  let differs;
  const KINDS = { webp: 'image', png: 'image', avif: 'image', pdf: 'document', mp4: 'video', gif: 'image' };
  const kindOf = (format) => KINDS[format];
  const capabilities = { conversionMap: { jpg: ['webp', 'png', 'avif', 'pdf'], bmp: ['webp', 'pdf'], mp4: ['gif', 'mp4'] } };
  const file = (id, more = {}) => ({ id, originalName: `${id}.jpg`, sourceFormat: 'jpg', category: 'image', targetFormat: 'webp', options: { quality: 84 }, status: 'idle', progress: 0, ...more });

  before(async () => {
    globalThis.window ??= new EventTarget();
    vite = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
    ({ withTarget, similarTo, differs } = await vite.ssrLoadModule('/src/hooks/useConverter.ts'));
  });
  after(() => vite.close());

  it('takes size, watermark and the like along to another format of the same kind', () => {
    const item = file('a', { options: { quality: 84, resizePercent: 50, watermarkText: '样片', grayscale: true } });
    const png = withTarget(item, 'png', kindOf);
    assert.equal(png.targetFormat, 'png');
    assert.deepEqual([png.options.resizePercent, png.options.watermarkText, png.options.grayscale], [50, '样片', true]);
    // Pages of a document have neither
    assert.equal(withTarget(item, 'pdf', kindOf).options.watermarkText, undefined);
  });

  it('brings back what had been set for a format', () => {
    const item = file('a', { options: { quality: 30, resizePercent: 50 } });
    const there = withTarget(item, 'avif', kindOf);
    assert.notEqual(there.options.quality, 30, 'the quality of WEBP is not that of AVIF');
    const back = withTarget({ ...there, options: { ...there.options, resizePercent: 25 } }, 'webp', kindOf);
    assert.deepEqual([back.options.quality, back.options.resizePercent], [30, 25]);
    assert.equal(withTarget(item, 'webp', kindOf), item);
  });

  it('finds the files that can become the same, and those that would not', () => {
    const model = file('a', { targetFormat: 'png', options: { pngPalette: true } });
    const all = [file('b'), model, file('c', { targetFormat: 'png', options: { pngPalette: true } }), file('d', { sourceFormat: 'bmp' }), file('e', { category: 'video', sourceFormat: 'mp4' })];
    assert.deepEqual(similarTo(model, all, capabilities).map((f) => f.id), ['b', 'a', 'c'], 'BMP cannot become PNG here, and a film is something else');
    assert.deepEqual(similarTo(model, all, capabilities).filter((f) => differs(f, model)).map((f) => f.id), ['b']);
    assert.ok(differs(file('x', { options: { quality: 80 } }), file('y')), 'same format, other settings');
  });
});
