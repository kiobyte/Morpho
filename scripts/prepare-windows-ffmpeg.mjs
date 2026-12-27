// Give the Windows test suite the same FFmpeg that users get when 7-Zip is unavailable.
// Only the download is cached. Recheck its digest and exercise the ZIP reader on every build.
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractFfmpegZip, WIN_FFMPEG_ZIP } from '../server/engines/ffmpegLocator.ts';
import { downloadPinned } from '../server/engines/pinnedDownload.ts';

const cache = path.join(process.env.RUNNER_TEMP, 'ffmpeg-archives');
const archive = path.join(cache, WIN_FFMPEG_ZIP.fileName);
await fs.mkdir(cache, { recursive: true });
await downloadPinned(WIN_FFMPEG_ZIP, archive);
const bin = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP, 'ffmpeg-bin-'));
await extractFfmpegZip(archive, bin, new AbortController().signal);
await fs.appendFile(process.env.GITHUB_PATH, bin + '\n');
