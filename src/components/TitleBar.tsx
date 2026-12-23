import { useEffect, useState } from 'react';
import {
  CornersOut,
  MagnifyingGlass,
  Minus,
  Moon,
  Square,
  Sun,
  X,
} from '@phosphor-icons/react';
import type { Lang } from '../i18n/strings';
import type { ThemeMode } from '../hooks/useTheme';

interface TitleBarProps {
  lang: Lang;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenCommand: () => void;
}

/**
 * Clean, optically-centered native top window bar (OpenAI Desktop + Fluent 2 Chrome).
 * Uses a 3-column symmetric grid so the Command Pill aligns cleanly on the main canvas center axis.
 */
export function TitleBar({
  lang,
  theme,
  onToggleTheme,
  onOpenCommand,
}: TitleBarProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    const api = window.morphoDesktop;
    if (!api) return;
    api.isMaximized().then(setIsMaximized).catch(() => {});
    return api.onMaximizeChange(setIsMaximized);
  }, []);

  return (
    <header className="app-drag grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-[var(--border)] bg-[var(--bg-canvas)] pl-4 pr-1.5 select-none">
      {/* Left: Quiet drag region */}
      <div className="min-w-0" />

      {/* Center: Optically centered Command Trigger */}
      <button
        type="button"
        onClick={onOpenCommand}
        className="app-no-drag flex h-8.5 w-72 sm:w-[348px] items-center justify-between gap-2 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 text-[13px] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 truncate">
          <MagnifyingGlass size={15} className="text-[var(--ink-3)]" />
          <span className="truncate">
            {lang === 'zh' ? '搜索格式或快捷指令...' : 'Search formats or actions...'}
          </span>
        </span>
        <kbd className="kbd-chip">Ctrl+K</kbd>
      </button>

      {/* Right: Ghost Theme Toggle + Native Windows Controls */}
      <div className="app-no-drag flex items-center justify-end gap-1">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={theme === 'dark' ? '切换到浅色外观' : '切换到深色外观'}
          className="mr-1 flex h-8.5 w-8.5 items-center justify-center rounded-lg bg-transparent text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] transition-colors cursor-pointer"
        >
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>

        <div className="flex h-12 items-center border-l border-[var(--border)] pl-1">
          <button
            type="button"
            aria-label="Minimize window"
            onClick={() => window.morphoDesktop?.minimize()}
            className="flex h-9 w-10 items-center justify-center rounded-md bg-transparent text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            aria-label="Maximize window"
            onClick={() => window.morphoDesktop?.toggleMaximize()}
            className="flex h-9 w-10 items-center justify-center rounded-md bg-transparent text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            {isMaximized ? <CornersOut size={13} /> : <Square size={12} />}
          </button>
          <button
            type="button"
            aria-label="Close window"
            onClick={() => window.morphoDesktop?.close()}
            className="flex h-9 w-10 items-center justify-center rounded-md bg-transparent text-[var(--ink-2)] hover:bg-[#dc2626] hover:text-white transition-colors cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>
      </div>
    </header>
  );
}
