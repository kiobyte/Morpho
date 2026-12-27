import { useState } from 'react';
import { DownloadSimple } from '@phosphor-icons/react';
import type { InstallableTool } from '../../shared/types';
import { said, tr } from '../i18n/lang';
import { reasonOf } from '../utils/reason';
import { soundEngine } from '../utils/soundEngine';

export const TOOL_NAMES: Record<InstallableTool, string> = { ffmpeg: 'FFmpeg', '7zip': '7-Zip' };

/** What pressing the button means, so that nobody on a metered line is surprised. */
const DOWNLOADS: Record<InstallableTool, { megabytes: number; from: string }> = {
  ffmpeg: { megabytes: 35, from: 'gyan.dev' },
  '7zip': { megabytes: 2, from: 'github.com' },
};

/** A button that fetches a program Mutabo needs, with its progress on it and what went wrong below it. */
export function InstallTool({ tool, update, onDone }: { tool: InstallableTool; update?: string; onDone: () => Promise<unknown> }) {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const url = `/api/engines/install-${tool}`;
  const start = async () => {
    setError('');
    setProgress(0);
    const poll = setInterval(() => {
      void fetch(`${url}/status`)
        .then((r) => r.json())
        .then((s: { progress?: number }) => typeof s.progress === 'number' && setProgress((p) => (p === null ? p : s.progress!)))
        .catch(() => {});
    }, 500);
    try {
      const res = await fetch(url, { method: 'POST' });
      const data = (await res.json()) as { ok?: boolean; cancelled?: boolean; error?: string };
      if (data.cancelled) return;
      if (!data.ok) throw new Error(data.error);
      soundEngine.playComplete();
      await onDone();
    } catch (err) {
      setError(said(reasonOf(err, tr('没有装上', 'Could not install it'))));
    } finally {
      clearInterval(poll);
      setProgress(null);
    }
  };
  const name = TOOL_NAMES[tool];
  const { megabytes, from } = DOWNLOADS[tool];
  return (
    <>
      <span className="inline-flex items-center gap-2">
        {progress !== null && (
          <button type="button" className="btn btn-plain" onClick={() => void fetch(url, { method: 'DELETE' }).catch(() => {})}>
            {tr('取消', 'Cancel')}
          </button>
        )}
        <button type="button" className={update ? 'btn btn-plain' : 'btn btn-main'} disabled={progress !== null} onClick={() => void start()}>
          <DownloadSimple size={16} />
          {progress !== null
            ? tr(`正在安装 ${progress}%`, `Installing ${progress}%`)
            : update
              ? tr(`更新到 ${update}`, `Update to ${update}`)
              : tr(`安装 ${name}`, `Install ${name}`)}
        </button>
      </span>
      <p className="mt-1.5 text-[13px] text-soft">{tr(`约 ${megabytes} MB，从 ${from} 等官方来源下载`, `About ${megabytes} MB, from ${from} or another official source`)}</p>
      {error && (
        <p role="alert" className="mt-1.5 text-[13px] text-bad">
          {error}
        </p>
      )}
    </>
  );
}
