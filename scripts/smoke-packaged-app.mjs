import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const rawAppDir = process.argv[2];
if (!rawAppDir) {
  console.error('Usage: node scripts/smoke-packaged-app.mjs <path-to-resources/app>');
  process.exit(1);
}

const appDir = path.resolve(rawAppDir);
console.log(`[Morpho Smoke] Verifying packaged app at: ${appDir}`);

const requiredFiles = [
  'package.json',
  'dist/index.html',
  'dist-electron/package.json',
  'dist-electron/main.js',
  'dist-electron/preload.js',
  'dist-electron/explorer-helper.ps1',
  'dist-server/server/createApp.js',
  'dist-server/server/engines/win-ocr.ps1',
  'dist-server/cli/morpho.js',
  'assets/icon.ico',
];

for (const rel of requiredFiles) {
  const fullPath = path.join(appDir, rel);
  assert.ok(existsSync(fullPath), `Missing required packaged file: ${fullPath}`);
}

// Ensure every critical runtime dependency is genuinely bundled inside resources/app/node_modules
// (never accidentally falling back to the repository root node_modules)
const pkgRequire = createRequire(path.join(appDir, 'package.json'));
const expectedRuntimeDeps = [
  'express',
  'cors',
  'multer',
  'sharp',
  '@embedpdf/pdfium',
  'pdf-lib',
  'docx',
  'xlsx',
  'jszip',
  'tar',
  'smol-toml',
  'js-yaml',
  'marked',
  'svgo',
];

const normalizedAppDir = appDir.toLowerCase();
for (const dep of expectedRuntimeDeps) {
  let resolved;
  try {
    resolved = pkgRequire.resolve(dep);
  } catch (err) {
    // ESM-only packages without CJS main may throw ERR_PACKAGE_PATH_NOT_EXPORTED; fall back to package.json check
    resolved = path.join(appDir, 'node_modules', dep, 'package.json');
    assert.ok(
      existsSync(resolved),
      `Runtime dependency "${dep}" not found inside packaged node_modules (${err instanceof Error ? err.message : String(err)})`
    );
  }
  assert.ok(
    path.resolve(resolved).toLowerCase().startsWith(normalizedAppDir),
    `Runtime dependency "${dep}" resolved outside packaged appDir: ${resolved}`
  );
}
console.log(`[Morpho Smoke] Verified ${expectedRuntimeDeps.length} bundled runtime dependencies inside resources/app/node_modules`);

// Boot the packaged Express/API server using a separate writable userDataDir (simulates read-only Program Files install)
const tmpUserData = await fs.mkdtemp(path.join(os.tmpdir(), 'morpho-pkg-smoke-'));
const modUrl = pathToFileURL(path.join(appDir, 'dist-server', 'server', 'createApp.js')).href;
const { startMorphoServer } = await import(modUrl);

const token = 'morpho-packaged-smoke-token';
const handle = await startMorphoServer({
  projectRoot: appDir,
  port: 0,
  serveDist: true,
  authToken: token,
  managedBinDir: path.join(tmpUserData, 'bin'),
  userDataDir: tmpUserData,
});

try {
  // 1. Packaged frontend UI loads
  const htmlRes = await fetch(handle.url);
  assert.equal(htmlRes.status, 200, 'Packaged root HTML should return 200');
  const html = await htmlRes.text();
  assert.ok(html.includes('Morpho'), 'Packaged index.html should contain Morpho title');

  // 2. Capabilities API reports full format matrix
  const capRes = await fetch(`${handle.url}/api/capabilities`, {
    headers: { 'X-Morpho-Token': token },
  });
  assert.equal(capRes.status, 200, '/api/capabilities should return 200');
  const caps = await capRes.json();
  assert.ok(caps.totalFormats >= 74, `Expected >= 74 formats, got ${caps.totalFormats}`);

  // 3. Real sharp native conversion inside packaged bundle (PNG -> WebP)
  const smpRes = await fetch(`${handle.url}/api/sample/sample-poster-png`, {
    method: 'POST',
    headers: { 'X-Morpho-Token': token },
  });
  assert.equal(smpRes.status, 200, 'Sample PNG generation should succeed');
  const { file } = await smpRes.json();

  const outDir = path.join(tmpUserData, 'out');
  const convRes = await fetch(`${handle.url}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Morpho-Token': token },
    body: JSON.stringify({
      uploadId: file.id,
      targetFormat: 'webp',
      outputMode: 'custom',
      customOutputDir: outDir,
    }),
  });
  assert.equal(convRes.status, 200, 'Packaged PNG -> WebP conversion should succeed');
  const { result: webpResult } = await convRes.json();
  assert.equal(webpResult.outputFormat, 'webp');
  assert.ok(webpResult.outputSize > 0, 'WebP output should be non-empty');

  // 4. Real PDF + PDFium check (PNG -> PDF -> PNG rasterized via PDFium WASM)
  const pdfConvRes = await fetch(`${handle.url}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Morpho-Token': token },
    body: JSON.stringify({
      uploadId: file.id,
      targetFormat: 'pdf',
      outputMode: 'custom',
      customOutputDir: outDir,
    }),
  });
  assert.equal(pdfConvRes.status, 200, 'Packaged PNG -> PDF conversion should succeed');
  const { result: pdfResult } = await pdfConvRes.json();
  assert.equal(pdfResult.outputFormat, 'pdf');
  assert.ok(pdfResult.outputSize > 0, 'PDF output should be non-empty');

  const regPdfRes = await fetch(`${handle.url}/api/register-paths`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Morpho-Token': token },
    body: JSON.stringify({ paths: [pdfResult.savedPath] }),
  });
  assert.equal(regPdfRes.status, 200, 'Packaged PDF registration should succeed');
  const pdfFile = (await regPdfRes.json()).files[0];
  assert.equal(pdfFile.metadata?.pages, 1, 'PDFium should read the page count inside the package');
  const rasterRes = await fetch(`${handle.url}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Morpho-Token': token },
    body: JSON.stringify({ uploadId: pdfFile.id, targetFormat: 'png', outputMode: 'custom', customOutputDir: outDir }),
  });
  assert.equal(rasterRes.status, 200, 'Packaged PDF -> PNG rasterization should succeed');
  assert.equal((await rasterRes.json()).result.outputFormat, 'png');

  console.log(
    `[Morpho Smoke] PASS! formats=${caps.totalFormats}, sharp WebP=${webpResult.outputSize}B, pdf-lib PDF=${pdfResult.outputSize}B`
  );
} finally {
  await handle.close();
  await fs.rm(tmpUserData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}
