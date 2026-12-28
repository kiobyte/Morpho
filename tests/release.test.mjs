import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { load } from 'js-yaml';
import { checkRelease } from '../scripts/check-release.mjs';

const { version } = JSON.parse(await fs.readFile('package.json', 'utf8'));
const workflow = load(await fs.readFile('.github/workflows/release-windows.yml', 'utf8'));
const env = { TAG: 'v' + version, GITHUB_REPOSITORY: 'test/repo', GITHUB_SHA: 'abc', GH_TOKEN: 'sample' };

it('limits write access to publication on a clean runner with no checkout or installer execution', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const { build, publish } = workflow.jobs;
  assert.equal(build.permissions, undefined);
  assert.equal(build.steps.find(s => s.uses?.startsWith('actions/checkout@')).with['persist-credentials'], false);
  assert.ok(build.steps.some(s => s.run === 'node scripts/check-release.mjs'));
  assert.ok(build.steps.some(s => s.run === 'node scripts/generate-release-notes.mjs'));
  assert.equal(publish.needs, 'build');
  assert.deepEqual(publish.permissions, { contents: 'write' });
  assert.equal(publish.steps.length, 2);
  assert.match(publish.steps[0].uses, /^actions\/download-artifact@[0-9a-f]{40}$/);
  assert.equal(publish.steps[0].with.name, build.steps.find(s => s.uses?.startsWith('actions/upload-artifact@')).with.name);
  assert.match(publish.steps[1].run, /sha256sum .*diff -u SHA256SUMS.txt -[\s\S]+gh release create/);
  assert.doesNotMatch(publish.steps[1].run, /--clobber|\b(?:node|pnpm|powershell|pwsh)\b/);
});

it('stops for failed lookups, malformed responses, previous releases on later pages and tag mismatches', async () => {
  const ok = async entries => Response.json(entries);
  for (const status of [401, 403, 404, 500]) {
    await assert.rejects(checkRelease(env, version, async () => new Response(null, { status })), new RegExp('HTTP ' + status));
  }
  await assert.rejects(checkRelease(env, version, async () => { throw new Error('network failure'); }), /network failure/);
  await assert.rejects(checkRelease(env, version, () => ok({})), /Invalid GitHub/);
  await assert.rejects(checkRelease(env, '0.0.0', () => ok([])), /must match/);
  await assert.rejects(checkRelease(env, version, url => ok(url.endsWith('page=1')
    ? Array(100).fill({ tag_name: 'another' }) : [{ tag_name: env.TAG }])), /already published/);
  const tags = sha => url => ok(url.includes('/releases?') ? [] : [{ name: env.TAG, commit: { sha } }]);
  await assert.rejects(checkRelease(env, version, tags('different')), /different commit/);
  await checkRelease(env, version, tags(env.GITHUB_SHA));
  await checkRelease(env, version, () => ok([]));
});

it('requires exact, nonempty Setup EXE, Portable EXE and ZIP artifacts and hashes the bytes in the notes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mutabo-release-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const files = ['Setup.exe', 'Portable.exe', 'Portable.zip'].map(name => {
    const [kind, ext] = name.split('.');
    return `Mutabo-${kind}-${version}-win-x64.${ext}`;
  });
  const notes = path.join(dir, 'release-notes.md');
  const stage = () => spawnSync(process.execPath, ['scripts/generate-release-notes.mjs', dir, notes], { encoding: 'utf8' });
  for (const file of files) await fs.writeFile(path.join(dir, file), file);
  for (const file of files) {
    const target = path.join(dir, file);
    await fs.unlink(target);
    assert.equal(stage().status, 1, 'missing ' + file);
    await fs.writeFile(target, '');
    assert.equal(stage().status, 1, 'empty ' + file);
    await fs.writeFile(target, file);
  }
  const extra = path.join(dir, 'Mutabo-Setup-stale.exe');
  await fs.writeFile(extra, 'stale');
  assert.equal(stage().status, 1, 'unexpected stale artifact');
  await fs.unlink(extra);
  const valid = stage();
  assert.equal(valid.status, 0, valid.stderr);
  const expected = files.map(name => createHash('sha256').update(name).digest('hex') + '  ' + name).join('\n') + '\n';
  assert.equal(await fs.readFile(path.join(dir, 'SHA256SUMS.txt'), 'utf8'), expected);
  assert.ok((await fs.readFile(notes, 'utf8')).includes(expected));
});
