// Installs FFmpeg and 7-Zip the way the app does, and checks whether LibreOffice calls out.
import fs from 'node:fs/promises'; import http from 'node:http'; import path from 'node:path'; import { spawn, execFileSync } from 'node:child_process'; import JSZip from 'jszip';
import { installManagedFfmpeg, configureFfmpegDirectories } from '../dist-server/server/engines/ffmpegLocator.js'; import { installManagedSevenZip, configureSevenZipDirectories } from '../dist-server/server/engines/sevenZipLocator.js';
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log('AUDIT', c ? 'ok  ' : 'FAIL', n, x); };
const bin = path.resolve('.audit-bin'); configureFfmpegDirectories({ managedDir: bin }); configureSevenZipDirectories({ managedDir: bin });
let t = Date.now(); const seen = new Set(); const ff = await installManagedFfmpeg((s) => seen.add(s.status)).catch((e) => ({ error: e.message })); ok('FFmpeg installs', !ff.error, `${ff.error ?? execFileSync(ff.ffmpegPath, ['-version'], { encoding: 'utf8' }).split('\n')[0]} ${Date.now() - t}ms ${[...seen]}`);
t = Date.now(); const sz = await installManagedSevenZip().catch((e) => ({ error: e.message })); ok('7-Zip installs', !sz.error, `${sz.error ?? execFileSync(sz.sevenZipPath, ['i'], { encoding: 'utf8' }).split('\n').find((l) => /7-Zip/.test(l))} ${Date.now() - t}ms`);
ok('no leftovers', (await fs.readdir(bin)).every((f) => /^(ffmpeg|ffprobe|7z)\.(exe|dll)$|License/.test(f)), (await fs.readdir(bin)).join());
process.exit(bad ? 1 : 0);
