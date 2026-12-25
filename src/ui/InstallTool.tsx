import { useState } from 'react';
import { DownloadSimple } from '@phosphor-icons/react';
import type { InstallableTool } from '../../shared/types';
import { said, tr } from '../i18n/lang';
import { soundEngine } from '../utils/soundEngine';

export const TOOL_NAMES: Record<InstallableTool, string> = { ffmpeg: 'FFmpeg', '7zip': '7-Zip' };

/** A button that fetches a program Morpho needs, with its progress on it and what went wrong below it. */
export function InstallTool({ tool, onDone }: { tool: InstallableTool; onDone: () => Promise<unknown> }) {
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
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new Error(data.error);
      soundEngine.playComplete();
      await onDone();
    } catch (err) {
      setError(err instanceof Error && err.message ? said(err.message) : tr('没有装上', 'Could not install it'));
    } finally {
      clearInterval(poll);
      setProgress(null);
    }
  };
  return (
    <>
      <button type="button" className="btn btn-main" disabled={progress !== null} onClick={() => void start()}>
        <DownloadSimple size={16} />
        {progress === null ? tr(`安装 ${TOOL_NAMES[tool]}`, `Install ${TOOL_NAMES[tool]}`) : tr(`正在安装 ${progress}%`, `Installing ${progress}%`)}
      </button>
      {error && (
        <p role="alert" className="mt-1.5 text-[13px] text-bad">
          {error}
        </p>
      )}
    </>
  );
}
