import { it } from 'node:test';
import assert from 'node:assert/strict';
import { lintModules, lintReadme, lintWorkspace } from '../scripts/lint.mjs';

it('rejects shell launches but lets a direct program receive a command as data', () => {
  const check = (code, file = 'server/helper.ts') => lintModules([file], () => code);
  const run = 'import { spawn as run } from "node:child_process"; ';
  for (const code of [
    run + 'run("PowerShell.EXE", ["-File", path])',
    'const {spawn: start} = require("node:child_process"); start("PowerShell", args)',
    'const cp = require("child_process"); (0, cp.spawn)("cmd", args)',
    run + 'run("cmd", ["/c", text])',
    run + 'run(program, args, { shell: true })',
    run + 'const opts = {shell: true}; run(program, args, opts)',
    run + 'const opts = {shell: true}; run(program, args, {...opts})',
    run + 'const cmd = "PowerShell"; run(cmd, [])',
    'import * as cp from "child_process"; cp.execFileSync("C:\\\\Windows\\\\reg.exe", args)',
    'import cp from "node:child_process"; cp.exec(text)',
  ]) assert.equal(check(code).length, 1, code);
  assert.deepEqual(check(run + 'run("helper.exe", ["cmd", "PowerShell"], { shell: false })'), []);
  assert.equal(check(run + 'run("reg.exe", args)', 'electron/installedMenu.ts').length, 1);
  assert.deepEqual(check(run + 'const opts = {shell: false}; run(program, args, opts)'), []);
  assert.deepEqual(check('const cmd = /PowerShell/.exec(text)'), []);
});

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
  assert.equal(check('const stamp = Date.now(); const file = `name-${stamp}`; path.join(dir, file)').length, 1);
  assert.deepEqual(check('const now = Date.now(); // path.join(dir, Date.now())'), []);
  assert.deepEqual(check('path.join(dir, `frame-${Date.now()}-${nanoid(6)}.png`)'), []);
});
