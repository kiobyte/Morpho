export type SubtitleFormat = 'srt' | 'vtt' | 'ass';

export interface SubtitleCue {
  index: number;
  /** HH:MM:SS.mmm */
  start: string;
  end: string;
  /** May contain <b>, <i> and <u>; every other markup has been removed. */
  text: string;
}

const TIMECODE = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/;

/** Accepts every notation of the three formats, including WebVTT times without hours. */
function parseTimecode(raw: string): number | null {
  const m = raw.trim().match(TIMECODE);
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number((m[4] ?? '0').padEnd(3, '0'));
}

function formatTimecode(ms: number): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}

function formatAssTimecode(ms: number): string {
  const cs = Math.round(ms / 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360_000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

function cleanMarkup(text: string, format: SubtitleFormat): string {
  let out = text;
  if (format === 'ass') {
    out = out
      .replace(/\{\\([biu])([01])\}/g, (_m, tag: string, on: string) => (on === '1' ? `<${tag}>` : `</${tag}>`))
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N/gi, '\n')
      .replace(/\\h/g, ' ');
  }
  if (format === 'vtt') out = out.replace(/<v(?:\.[^\s>]*)?\s+([^>]+)>/g, (_m, speaker: string) => `${speaker.trim()}: `);
  // Class spans, languages, karaoke timestamps, <font>... have no counterpart in the other formats
  out = out.replace(/<(?!\/?[biu]>)\/?(?:[a-z][^>]*|\d[\d:.]*)>/gi, '');
  if (format === 'vtt') {
    out = out
      .replace(/&nbsp;/g, '\u00a0')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&(?:lrm|rlm);/g, '')
      .replace(/&amp;/g, '&');
  }
  return out.trim();
}

export function stripSubtitleMarkup(text: string): string {
  return text.replace(/<\/?[biu]>/g, '');
}

export function parseSubtitles(content: string, format: SubtitleFormat): { cues: SubtitleCue[]; unreadable: number } {
  const found: Array<{ start: number; end: number; text: string }> = [];
  let unreadable = 0;
  const add = (rawStart: string, rawEnd: string, rawText: string): void => {
    const start = parseTimecode(rawStart);
    const end = parseTimecode(rawEnd);
    const text = cleanMarkup(rawText, format);
    if (start === null || end === null) unreadable++;
    else if (text) found.push({ start, end, text });
  };

  const lines = content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  if (format === 'ass') {
    // Column order is declared by the "Format:" line of the events section; the text always comes last
    let columns = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
    let inEvents = false;
    for (const line of lines) {
      if (/^\s*\[/.test(line)) inEvents = /^\s*\[events\]/i.test(line);
      else if (inEvents && /^Format:/i.test(line)) columns = line.slice(7).split(',').map((c) => c.trim());
      else if (/^Dialogue:/i.test(line)) {
        const parts = line.slice(9).split(',');
        if (parts.length < columns.length) continue;
        add(parts[columns.indexOf('Start')] ?? '', parts[columns.indexOf('End')] ?? '', parts.slice(columns.length - 1).join(','));
      }
    }
    found.sort((a, b) => a.start - b.start); // events may be stored in any order, the other formats need them sorted
  } else {
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes('-->')) continue;
      const [start, rest] = lines[i].split('-->');
      const text: string[] = [];
      while (i + 1 < lines.length && lines[i + 1].trim() !== '' && !lines[i + 1].includes('-->')) text.push(lines[++i].trim());
      add(start, rest.trim().split(/\s+/)[0] ?? '', text.join('\n')); // cue settings follow the end time
    }
  }

  const cues = found.map((c, i) => ({ index: i + 1, start: formatTimecode(c.start), end: formatTimecode(c.end), text: c.text }));
  return { cues, unreadable };
}

const ASS_HEADER = [
  '[Script Info]',
  'ScriptType: v4.00+',
  'PlayResX: 1920',
  'PlayResY: 1080',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Microsoft YaHei,54,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,40,1',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
].join('\n');

export function formatSubtitles(cues: SubtitleCue[], target: SubtitleFormat): string {
  if (target === 'vtt') {
    const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/<(?!\/?[biu]>)/g, '&lt;');
    return `WEBVTT\n\n${cues.map((c) => `${c.start} --> ${c.end}\n${escape(c.text)}`).join('\n\n')}\n`;
  }
  if (target === 'ass') {
    const toAss = (time: string) => formatAssTimecode(parseTimecode(time) ?? 0);
    const markup = (text: string) =>
      text.replace(/<(\/?)([biu])>/g, (_m, close: string, tag: string) => `{\\${tag}${close ? 0 : 1}}`).replace(/\n/g, '\\N');
    const events = cues.map((c) => `Dialogue: 0,${toAss(c.start)},${toAss(c.end)},Default,,0,0,0,,${markup(c.text)}`);
    return `${ASS_HEADER}\n${events.join('\n')}\n`;
  }
  const srtTime = (time: string) => time.replace('.', ',');
  return cues.map((c) => `${c.index}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}`).join('\n\n') + '\n';
}
