import { labelOf } from './formats';

const WORDS = 'words:';
const SOUND = 'sound:';
const [WIDTH, HEIGHT] = [1600, 1000];
/** So many lines, this long, are large enough to be read on the scales. */
const LINES = 12;
const COLUMNS = 38;
const BARS = 46;
/** Larger sounds take too long to read just to draw them. */
const LONGEST_SOUND = 40 * 1024 * 1024;

/** What is written on the wing for a file that does not look like anything: how it begins, or else its format. */
export const wordsOf = (format: string, beginning?: string): string => `${WORDS}${format}\n${(beginning ?? '').slice(0, 3000)}`;

/** A sound looks like its loudness from beginning to end. */
export const soundOf = (format: string, url: string | undefined, size: number): string =>
  url && size < LONGEST_SOUND ? `${SOUND}${format}\n${url}` : wordsOf(format);

/** Whether this is drawn here rather than fetched. Then all of it has to be seen. */
export const isDrawn = (url: string | null): url is string => Boolean(url?.startsWith(WORDS) || url?.startsWith(SOUND));

function sheet(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [WIDTH, HEIGHT];
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  return [canvas, g];
}

async function drawLines(g: CanvasRenderingContext2D, lines: string[]): Promise<void> {
  const font = `600 52px 'JetBrains Mono', 'Cascadia Mono', Consolas, 'Noto Sans SC Variable', monospace`;
  await document.fonts.load(font).catch(() => {});
  g.font = font;
  const pitch = HEIGHT / LINES;
  const top = (HEIGHT - (lines.length - 1) * pitch) / 2;
  lines.forEach((line, i) => g.fillText(line, 20, top + i * pitch));
}

async function drawName(g: CanvasRenderingContext2D, format: string): Promise<void> {
  const label = labelOf(format);
  await document.fonts.load(`800 100px 'Anybody Variable'`).catch(() => {});
  g.textAlign = 'center';
  g.fontStretch = 'extra-expanded';
  const fontOf = (size: number) => `800 ${size}px 'Anybody Variable', 'Noto Sans SC Variable', sans-serif`;
  g.font = fontOf(100);
  g.font = fontOf(Math.min(620, (100 * WIDTH * 0.94) / g.measureText(label).width));
  g.fillText(label, WIDTH / 2, HEIGHT / 2);
}

async function drawSound(g: CanvasRenderingContext2D, url: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status}`);
  const sound = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await response.arrayBuffer());
  const samples = sound.getChannelData(0);
  const each = Math.max(1, Math.floor(samples.length / BARS));
  const loud = Array.from({ length: BARS }, (_, bar) => {
    let sum = 0;
    for (let i = bar * each; i < Math.min(samples.length, (bar + 1) * each); i++) sum += samples[i] ** 2;
    return Math.sqrt(sum / each);
  });
  const most = Math.max(...loud, 1e-4);
  const pitch = WIDTH / BARS;
  g.beginPath();
  loud.forEach((v, i) => {
    const tall = Math.max(pitch * 0.6, (v / most) ** 0.8 * HEIGHT * 0.9);
    g.roundRect(i * pitch + pitch * 0.2, (HEIGHT - tall) / 2, pitch * 0.6, tall, pitch * 0.3);
  });
  g.fill();
}

export async function drawLook(url: string): Promise<ImageBitmap> {
  const [head, ...rest] = url.split('\n');
  const [canvas, g] = sheet();
  const format = head.slice(head.indexOf(':') + 1);
  if (url.startsWith(SOUND)) {
    await drawSound(g, rest[0]).catch(() => drawName(g, format));
  } else {
    const lines = rest
      .map((line) => line.replace(/\t/g, '  ').trimEnd())
      .filter(Boolean)
      .flatMap((line) => line.match(new RegExp(`.{1,${COLUMNS}}`, 'gu')) ?? [])
      .slice(0, LINES);
    if (lines.join('').length > 12) await drawLines(g, lines);
    else await drawName(g, format);
  }
  return createImageBitmap(canvas, { premultiplyAlpha: 'premultiply' });
}
