/**
 * Draws the pictures the Microsoft Store and the Start menu show, from assets/icon.png. Run it after the icon has changed:
 *
 *   node scripts/make-store-images.mjs
 */
import fs from 'node:fs/promises';
import sharp from 'sharp';

const ICON = 'assets/icon.png';
const TILES = 'build/appx';
const clear = { r: 0, g: 0, b: 0, alpha: 0 };

/** The icon in the middle of an empty picture. */
async function draw(file, width, height, iconSize) {
  const icon = await sharp(ICON).resize(iconSize, iconSize).toBuffer();
  await sharp({ create: { width, height, channels: 4, background: clear } }).composite([{ input: icon }]).png().toFile(file);
}

await fs.rm(TILES, { recursive: true, force: true });
await fs.mkdir(TILES, { recursive: true });
await fs.mkdir('store', { recursive: true });

for (const scale of [1, 2]) {
  const name = (tile) => `${TILES}/${tile}.scale-${scale * 100}.png`;
  await draw(name('StoreLogo'), 50 * scale, 50 * scale, 50 * scale);
  await draw(name('Square44x44Logo'), 44 * scale, 44 * scale, 44 * scale);
  await draw(name('SmallTile'), 71 * scale, 71 * scale, 48 * scale);
  await draw(name('Square150x150Logo'), 150 * scale, 150 * scale, 96 * scale);
  await draw(name('Wide310x150Logo'), 310 * scale, 150 * scale, 96 * scale);
}
// Taskbar, Start menu and Alt+Tab. "Unplated" keeps Windows from putting a coloured square behind the icon
for (const size of [16, 20, 24, 32, 40, 48, 64, 256]) {
  for (const form of ['', '_altform-unplated', '_altform-lightunplated']) {
    await draw(`${TILES}/Square44x44Logo.targetsize-${size}${form}.png`, size, size, size);
  }
}
// Uploaded by hand in Partner Center
await draw('store/logo-300.png', 300, 300, 256);
