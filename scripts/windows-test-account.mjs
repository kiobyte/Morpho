import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

/** These jobs exercise real HKCU, installers, AppX trust and login settings. */
export function requireDisposableWindows(env = process.env) {
  assert.ok(env.CI === 'true' && env.GITHUB_ACTIONS === 'true' && env.MUTABO_RUNNER === 'github-hosted' && env.RUNNER_OS === 'Windows',
    'Windows integration tests require a disposable GitHub-hosted Windows account');
}

// Preserve profiles left by a prior launch in the same job. Remove only the new test profiles.
export async function withCleanProfiles(root, run) {
  const backup = await fs.mkdtemp(path.join(root, 'mutabo-profile-backup-'));
  const restore = [];
  const failures = [];
  let result;
  try {
    for (const name of ['Morpho', 'Mutabo']) {
      const original = path.join(root, name);
      const saved = path.join(backup, name);
      let moved = false;
      try {
        await fs.rename(original, saved);
        moved = true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      restore.push(async () => {
        await fs.rm(original, { recursive: true, force: true, maxRetries: 5 });
        if (moved) await fs.rename(saved, original);
      });
    }
    result = await run();
  } catch (error) {
    failures.push(error);
  }
  for (const task of await Promise.allSettled(restore.map(f => f()))) {
    if (task.status === 'rejected') failures.push(task.reason);
  }
  try {
    await fs.rmdir(backup);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Test or profile recovery failed. Check ' + backup);
  return result;
}
