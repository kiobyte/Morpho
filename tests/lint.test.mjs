import { it } from 'node:test';
import assert from 'node:assert/strict';
import { lintModules, lintReadme, lintWorkspace } from '../scripts/lint.mjs';

it('checks both parts of README badges and allows links into the repository', () => {
  assert.equal(lintReadme('README.md', '[![CI](../../badge.svg)](../../actions)').length, 2);
  assert.deepEqual(lintReadme('README.md', '[Docs](docs/CLI.md) [CI](https://github.com/org/repo/actions)'), []);
});

it('rejects pnpm placeholders and contradictory build permissions', () => {
  assert.deepEqual(lintWorkspace('allowBuilds: { sharp: true, installer: false }'), []);
  assert.equal(lintWorkspace('allowBuilds: { sharp: set this to true or false }').length, 1);
  assert.equal(lintWorkspace('allowBuilds: { sharp: false }\nonlyBuiltDependencies: [sharp]').length, 1);
});

it('distinguishes directories but rejects ambiguous extensionless imports on Windows', () => {
  const errors = lintModules(['a/stage.ts', 'b/Stage.tsx', 'A/Stage.tsx'], () => '');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /A\/Stage\.tsx.*a\/stage\.ts/);
});

it('finds clock-based paths in nested code without matching comments or unrelated timestamps', () => {
  const check = (code) => lintModules(['work.ts'], () => code);
  assert.equal(check('function work() { return path.join(dir, `frame-${Date.now()}.png`); }').length, 1);
  assert.equal(check('path.resolve(dir, "job-" + Date.now().toString())').length, 1);
  assert.equal(check('import p from "node:path"; p.join(dir, String(Date.now()))').length, 1);
  assert.equal(check('import { join as at } from "path"; at(dir, Date.now() + ".png")').length, 1);
  assert.deepEqual(check('import { join } from "./other"; join(Date.now())'), []);
  assert.deepEqual(check('const now = Date.now(); // path.join(dir, Date.now())'), []);
  assert.deepEqual(check('path.join(dir, `frame-${Date.now()}-${nanoid(6)}.png`)'), []);
});
