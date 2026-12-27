import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { startMutaboServer } from '../dist-server/server/createApp.js';
import { summarizePresetOptions, doesPresetMatchSources } from '../dist-server/shared/presets.js';

describe('User Custom Presets & Alt+Q QuickOverlay Sync', () => {
  let workBase = '';
  let userDataDir = '';
  let customOut = '';
  let fixtures = '';
  let handle;
  let baseUrl = '';
  const AUTH_TOKEN = 'presets-overlay-test-token-22334455';

  const authHeaders = (extra = {}) => ({
    'X-Mutabo-Token': AUTH_TOKEN,
    ...extra,
  });

  before(async () => {
    workBase = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-test-presets-'));
    userDataDir = path.join(workBase, 'userdata');
    customOut = path.join(workBase, 'custom-out');
    fixtures = path.join(workBase, 'fixtures');
    await fs.mkdir(userDataDir, { recursive: true });
    await fs.mkdir(customOut, { recursive: true });
    await fs.mkdir(fixtures, { recursive: true });

    handle = await startMutaboServer({
      projectRoot: workBase,
      userDataDir,
      port: 0,
      serveDist: false,
      authToken: AUTH_TOKEN,
    });
    baseUrl = handle.url;
  });

  after(async () => {
    if (handle) await handle.close();
    if (workBase) await fs.rm(workBase, { recursive: true, force: true }).catch(() => {});
  });

  it('formats concise option summaries and matches source categories strictly', () => {
    const summary = summarizePresetOptions(
      {
        targetFormat: 'webp',
        options: { targetSizeKB: 200, cropAspect: '1:1', stripMetadata: true, watermarkText: 'Mutabo' },
        namingTemplate: '{name}_{width}x{height}',
      },
      'zh'
    );
    assert.ok(summary.includes('WEBP'));
    assert.ok(summary.includes('≤200KB'));
    assert.ok(summary.includes('1:1'));
    const named = { targetFormat: 'webp', options: {}, namingTemplate: '{name}_{width}x{height}' };
    assert.equal(summarizePresetOptions(named, 'zh'), 'WEBP，命名为 原名_宽x高');
    assert.equal(summarizePresetOptions(named, 'en'), 'WEBP, named name_width x height');

    const map = { png: ['webp', 'jpg'], jpg: ['webp', 'png'], json: ['yaml'] };
    assert.equal(
      doesPresetMatchSources(
        { sourceCategories: ['image'], targetFormat: 'webp' },
        [
          { sourceFormat: 'png', category: 'image' },
          { sourceFormat: 'jpg', category: 'image' },
        ],
        map
      ),
      true
    );
    assert.equal(
      doesPresetMatchSources(
        { sourceCategories: ['image'], targetFormat: 'webp' },
        [
          { sourceFormat: 'png', category: 'image' },
          { sourceFormat: 'json', category: 'data' },
        ],
        map
      ),
      false
    );
  });

  it('supports full CRUD + JSON import, enforces auth/validation/prototype-safety, and persists across restarts', async () => {
    // 1) Auth boundary: missing token -> 401
    const unauthResp = await fetch(`${baseUrl}/api/presets`);
    assert.equal(unauthResp.status, 401);

    // 2) Initially empty
    const initResp = await fetch(`${baseUrl}/api/presets`, { headers: authHeaders() });
    assert.equal(initResp.status, 200);
    const initData = await initResp.json();
    assert.deepEqual(initData.presets, []);

    // 3) Invalid payloads rejected cleanly
    const badName = await fetch(`${baseUrl}/api/presets`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: '   ', targetFormat: 'webp' }),
    });
    assert.equal(badName.status, 400);

    const badFmt = await fetch(`${baseUrl}/api/presets`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Invalid', targetFormat: 'nonexistent_fmt' }),
    });
    assert.equal(badFmt.status, 400);

    // 4) Create preset with prototype-pollution probe in options -> sanitized cleanly
    const createResp = await fetch(`${baseUrl}/api/presets`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: '社媒方图 ≤120KB',
        sourceCategories: ['image'],
        targetFormat: 'webp',
        options: JSON.parse('{"cropAspect":"1:1","targetSizeKB":120,"stripMetadata":true,"__proto__":{"polluted":true}}'),
        namingTemplate: '{name}_{width}x{height}_social',
        pinToQuickOverlay: true,
      }),
    });
    assert.equal(createResp.status, 201);
    const { preset } = await createResp.json();
    assert.ok(preset.id.startsWith('preset-'));
    assert.equal(preset.name, '社媒方图 ≤120KB');
    assert.equal(preset.pinToQuickOverlay, true);
    assert.equal(Object.prototype.hasOwnProperty.call(preset.options, '__proto__'), false);
    assert.equal(({}).polluted, undefined);
    assert.ok(existsSync(path.join(userDataDir, 'presets.json')));

    // 5) Update preset (rename & toggle pin)
    const updResp = await fetch(`${baseUrl}/api/presets/${encodeURIComponent(preset.id)}`, {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: '小红书 1:1 轻图', pinToQuickOverlay: false }),
    });
    assert.equal(updResp.status, 200);
    const { preset: updated } = await updResp.json();
    assert.equal(updated.name, '小红书 1:1 轻图');
    assert.equal(updated.pinToQuickOverlay, false);

    // 6) Restart server with same userDataDir -> preset persists on disk!
    await handle.close();
    handle = await startMutaboServer({
      projectRoot: workBase,
      userDataDir,
      port: 0,
      serveDist: false,
      authToken: AUTH_TOKEN,
    });
    baseUrl = handle.url;

    const afterRestart = await (await fetch(`${baseUrl}/api/presets`, { headers: authHeaders() })).json();
    assert.equal(afterRestart.presets.length, 1);
    assert.equal(afterRestart.presets[0].name, '小红书 1:1 轻图');
    assert.equal(afterRestart.presets[0].pinToQuickOverlay, false);

    // 7) Import batch JSON (ignores invalid entries, imports valid ones)
    const impResp = await fetch(`${baseUrl}/api/presets/import`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        presets: [
          {
            name: '导入方案 A',
            sourceCategories: ['image'],
            targetFormat: 'jpg',
            options: { quality: 82 },
            pinToQuickOverlay: true,
          },
          { name: '', targetFormat: 'jpg' }, // invalid, skipped
        ],
      }),
    });
    assert.equal(impResp.status, 200);
    const impData = await impResp.json();
    assert.equal(impData.importedCount, 1);
    assert.equal(impData.presets.length, 2);

    // 8) Delete imported preset
    const delId = impData.presets.find((p) => p.name === '导入方案 A').id;
    const delResp = await fetch(`${baseUrl}/api/presets/${encodeURIComponent(delId)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    assert.equal(delResp.status, 200);

    // Clean up first preset too
    await fetch(`${baseUrl}/api/presets/${encodeURIComponent(preset.id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
  });

  it('syncs pinned User Presets into /api/quick-inspect and executes preset conversion with options + namingTemplate', async () => {
    // Create 2 pinned image presets, 1 unpinned image preset, and 1 pinned audio preset
    const p1 = (
      await (
        await fetch(`${baseUrl}/api/presets`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            name: '1:1 头像 WebP',
            sourceCategories: ['image'],
            targetFormat: 'webp',
            options: { cropAspect: '1:1', resizePercent: 50, quality: 85 },
            namingTemplate: '{name}_{width}x{height}_avatar',
            pinToQuickOverlay: true,
          }),
        })
      ).json()
    ).preset;

    await fetch(`${baseUrl}/api/presets`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: '未固定图像预设',
        sourceCategories: ['image'],
        targetFormat: 'jpg',
        options: { quality: 70 },
        pinToQuickOverlay: false,
      }),
    });

    await fetch(`${baseUrl}/api/presets`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'MP3 320K 音频',
        sourceCategories: ['audio'],
        targetFormat: 'mp3',
        options: { audioBitrate: '320k' },
        pinToQuickOverlay: true,
      }),
    });

    // Write sample 800x600 PNG + JSON fixtures
    const pngPath = path.join(fixtures, 'portrait.png');
    await fs.writeFile(
      pngPath,
      await sharp({
        create: { width: 800, height: 600, channels: 3, background: { r: 45, g: 95, b: 165 } },
      })
        .png()
        .toBuffer()
    );
    const jsonPath = path.join(fixtures, 'meta.json');
    await fs.writeFile(jsonPath, JSON.stringify({ ok: true }));

    // 1) Quick-inspect PNG -> returns ONLY pinned matching image preset
    const inspectPng = await fetch(`${baseUrl}/api/quick-inspect`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths: [pngPath] }),
    });
    assert.equal(inspectPng.status, 200);
    const pngPayload = await inspectPng.json();
    assert.equal(pngPayload.matchingPresets.length, 1);
    assert.equal(pngPayload.matchingPresets[0].id, p1.id);

    // 2) Execute the matched preset (exactly as QuickOverlay does) -> verify 300x300 output + naming template
    const matched = pngPayload.matchingPresets[0];
    const convResp = await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        uploadId: pngPayload.files[0].uploadId,
        targetFormat: matched.targetFormat,
        options: matched.options,
        namingTemplate: matched.namingTemplate,
        batchSeq: 1,
        outputMode: 'custom',
        customOutputDir: customOut,
      }),
    });
    assert.equal(convResp.status, 200);
    const { result } = await convResp.json();
    assert.equal(result.outputName, 'portrait_300x300_avatar.webp');
    const meta = await sharp(result.savedPath).metadata();
    assert.equal(meta.width, 300);
    assert.equal(meta.height, 300);
    assert.equal(meta.format, 'webp');

    // 3) Mixed selection (PNG + JSON) -> matchingPresets is empty
    const inspectMixed = await fetch(`${baseUrl}/api/quick-inspect`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ paths: [pngPath, jsonPath] }),
    });
    assert.equal(inspectMixed.status, 200);
    const mixedPayload = await inspectMixed.json();
    assert.deepEqual(mixedPayload.matchingPresets, []);
  });

  it('offers one target for all selected files, or one for each kind if they have none in common', async () => {
    const dir = await fs.mkdtemp(path.join(workBase, 'mixed-'));
    const write = async (name, content) => {
      const file = path.join(dir, name);
      await fs.writeFile(file, content);
      return file;
    };
    const picture = (r, format) => sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 90, b: 60 } } })[format]().toBuffer();
    const pngs = await Promise.all(Array.from({ length: 30 }, async (_, i) => write(`p${i}.png`, await picture(i, 'png'))));
    const jpg = await write('p.jpg', await picture(200, 'jpeg'));
    const markdown = await write('note.md', '# Title\n\nText\n');
    const wav = await write('sound.wav', Buffer.concat([Buffer.from('RIFF\x2c\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x08\0\0\0', 'latin1'), Buffer.alloc(8)]));
    const inspect = async (paths) => (await fetch(`${baseUrl}/api/quick-inspect`, { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ paths }) })).json();
    const names = (payload, group) => payload.files.filter((f) => group.uploadIds.includes(f.uploadId)).map((f) => f.originalName);

    // Every file counts, however many there are
    const alike = await inspect(pngs);
    assert.equal(alike.files.length, 30);
    assert.equal(alike.together.uploadIds.length, 30);
    assert.equal(alike.apart.length, 1);

    // PNG and JPG: both can become JPG, although one of them is already
    const pictures = await inspect([...pngs.slice(0, 3), jpg]);
    assert.equal(pictures.together.targets[0].id, 'jpg');
    assert.ok(pictures.together.targets.some((t) => t.id === 'png'));
    assert.equal(pictures.apart.length, 1);

    // A picture and a text have PDF in common, and can be told apart as well
    const both = await inspect([pngs[0], markdown]);
    assert.ok(both.together.targets.some((t) => t.id === 'pdf'));
    assert.deepEqual(both.apart.map((g) => names(both, g)), [['p0.png'], ['note.md']]);

    // Nothing in common with a sound: one choice for each kind, each with its own targets
    const mixed = await inspect([pngs[0], wav, jpg, markdown]);
    assert.equal(mixed.together, null);
    assert.deepEqual(mixed.apart.map((g) => names(mixed, g)), [['p0.png', 'p.jpg'], ['sound.wav'], ['note.md']]);
    assert.ok(mixed.apart[1].targets.every((t) => t.category === 'audio'));
    for (const group of mixed.apart) assert.ok(group.targets.length > 0 && group.totalTargets >= group.targets.length);
  });
});
