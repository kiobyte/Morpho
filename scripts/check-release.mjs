import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// List releases and tags instead of treating an ambiguous 404 as evidence that a version is free.
export async function checkRelease({ TAG, GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN }, version, request = fetch) {
  assert.equal(TAG, 'v' + version, 'The requested tag must match package.json');
  assert.match(TAG, /^v[0-9]+\.[0-9]+\.[0-9]+([+-][a-zA-Z0-9.-]+)?$/);
  assert.ok(GITHUB_REPOSITORY && GITHUB_SHA && GH_TOKEN, 'Missing CI repository, commit or token');
  const find = async (type, field) => {
    for (let page = 1; ; page++) {
      const url = `https://api.github.com/repos/${GITHUB_REPOSITORY}/${type}?per_page=100&page=${page}`;
      const response = await request(url, {
        headers: { Authorization: 'Bearer ' + GH_TOKEN },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Cannot check GitHub ${type} (HTTP ${response.status})`);
      const entries = await response.json();
      assert.ok(Array.isArray(entries) && entries.every(entry => typeof entry?.[field] === 'string'), 'Invalid GitHub ' + type + ' response');
      const found = entries.find(entry => entry[field] === TAG);
      if (found || entries.length < 100) return found;
    }
  };
  assert.ok(!(await find('releases', 'tag_name')), TAG + ' is already published or drafted');
  const tag = await find('tags', 'name');
  if (tag) assert.equal(tag.commit?.sha, GITHUB_SHA, TAG + ' points to a different commit');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkRelease(process.env, JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
}
