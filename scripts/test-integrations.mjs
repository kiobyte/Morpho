// These tests can skip unavailable programs on developer machines. In this job every case must run.
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const tests = run({
  concurrency: 1,
  files: [
    'tests/archive7z-ocr.test.mjs',
    'tests/data-fidelity.test.mjs',
    'tests/documents.test.mjs',
    'tests/tables-archives-ocr.test.mjs',
    'tests/watch-pipeline-cli.test.mjs',
  ],
});
tests.on('test:fail', () => { process.exitCode = 1; });
tests.on('test:pass', ({ skip, todo, name }) => {
  if (skip || todo) {
    console.error(`Required integration test did not run: ${name}`);
    process.exitCode = 1;
  }
});
tests.compose(spec).pipe(process.stdout);
