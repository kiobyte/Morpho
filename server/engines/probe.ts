import { ConversionCancelledError } from './cancellation.js';
import { resolveFfprobeCommand } from './ffmpegLocator.js';
import { MissingToolError } from './missingTool.js';
import { DAMAGED_FILE } from './plainFailure.js';
import { startProgram, versionOf } from './startProgram.js';

export interface ProbeResult {
  streams: Array<Record<string, any>>;
  format?: Record<string, any>;
}

type Mode = 'metadata' | 'streams' | 'merge';
export class ProbeError extends Error {}
export class UnreadableMediaError extends ProbeError {}

/** Runs FFprobe. A file that it refuses is told by the code. */
function runProbe(command: string, args: string[], signal?: AbortSignal): Promise<{ code: number; text: string }> {
  return new Promise((resolve, reject) => {
    const proc = startProgram(command, ['-v', 'quiet', ...args], { timeout: 20_000, killSignal: 'SIGKILL' });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    const cancel = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    proc.once('error', (err: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', cancel);
      reject(new MissingToolError('ffmpeg', err.code !== 'ENOENT'));
    });
    proc.once('close', (code, exitSignal) => {
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) return reject(new ConversionCancelledError());
      // Windows can return a numeric exit code when Node enforces the timeout.
      if (proc.killed) return reject(new ProbeError('读取媒体信息超时'));
      if (exitSignal || code === null) return reject(new ProbeError('读取媒体信息时进程意外退出'));
      resolve({ code, text: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

/** Whether the first pictures of a track are there but not to be shown. In doubt they are taken for hidden. */
export async function startsHidden(filePath: string, track: number, signal?: AbortSignal): Promise<boolean> {
  const { code, text } = await runProbe(
    resolveFfprobeCommand(),
    ['-select_streams', String(track), '-read_intervals', '%+#1', '-show_entries', 'packet=flags', '-of', 'csv=p=0', filePath],
    signal
  ).catch((err: unknown) => {
    if (err instanceof ProbeError) return { code: 1, text: '' };
    throw err;
  });
  return code !== 0 || !text.trim() || /^[^,\n]*D/.test(text.trim());
}

/** Only a normal rejection of the input may leave optional metadata unavailable.
 * Never use partial stdout from an interrupted process to choose tracks or to decide a stream copy is safe. */
export function readProbe(filePath: string, mode: 'metadata', signal?: AbortSignal): Promise<ProbeResult | undefined>;
export function readProbe(filePath: string, mode: 'streams' | 'merge', signal?: AbortSignal): Promise<ProbeResult>;
export async function readProbe(filePath: string, mode: Mode, signal?: AbortSignal): Promise<ProbeResult | undefined> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const extra = mode === 'merge' ? ['-show_data_hash', 'md5'] : [];
  const command = resolveFfprobeCommand();
  const { code, text: json } = await runProbe(command, ['-print_format', 'json', ...extra, '-show_format', '-show_streams', filePath], signal);
  if (code !== 0) {
    if (mode === 'metadata' && code === 1) return undefined;
    if (!json.trim() && !(await versionOf(command))) throw new MissingToolError('ffmpeg', true);
    throw new UnreadableMediaError(DAMAGED_FILE);
  }
  let result: ProbeResult;
  try {
    result = JSON.parse(json);
  } catch (cause) {
    throw new ProbeError('媒体探测程序返回了无效数据', { cause });
  }
  if (!Array.isArray(result?.streams) || !result.streams.every(s =>
    Number.isInteger(s?.index) && s.index >= 0 && typeof s.codec_type === 'string' &&
    (s.side_data_list === undefined || Array.isArray(s.side_data_list))
  )) {
    throw new ProbeError('媒体探测程序返回了无效数据');
  }
  return result;
}
