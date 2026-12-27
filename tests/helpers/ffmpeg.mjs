import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveFfmpegCommand } from '../../dist-server/server/engines/ffmpegLocator.js';

let encoders;
export async function hasAudioEncoder(name) {
  if (!encoders) {
    const { stdout } = await promisify(execFile)(resolveFfmpegCommand(), ['-hide_banner', '-encoders']);
    encoders = new Set(Array.from(stdout.matchAll(/^\s*A\S*\s+(\S+)/gm), match => match[1]));
  }
  const present = encoders.has(name);
  if (process.env.REQUIRE_AUDIO_ENCODERS === '1' && !present) throw new Error(`The full media job requires ${name}`);
  return present;
}

// The built-in experimental "vorbis" encoder cannot stand in for libvorbis.
export const hasVorbis = () => hasAudioEncoder('libvorbis');
