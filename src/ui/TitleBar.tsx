import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { CornersIn, GearSix, MagnifyingGlass, Minus, Moon, Square, Sun, X } from '@phosphor-icons/react';
import { tr } from '../i18n/lang';
import { BrandMark } from './BrandMark';
import { IconButton } from './controls';

export type Page = 'convert' | 'pipeline' | 'watch' | 'history' | 'formats' | 'settings';

interface TitleBarProps {
  page: Page;
  pages: Array<[Page, string]>;
  /** Number of files, of watched folders and so on. */
  counts: Partial<Record<Page, number>>;
  dark: boolean;
  onGo: (page: Page) => void;
  onSearch: () => void;
  onToggleTheme: () => void;
}

export function TitleBar({ page, pages, counts, dark, onGo, onSearch, onToggleTheme }: TitleBarProps) {
  const desktop = window.morphoDesktop;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    desktop.isMaximized().then(setMaximized).catch(() => {});
    return desktop.onMaximizeChange(setMaximized);
  }, [desktop]);

  return (
    <header className="drag flex h-[52px] shrink-0 items-center gap-4 pl-4">
      <BrandMark size={26} />
      <nav aria-label={tr('页面', 'Pages')} className="no-drag flex items-center">
        {pages.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={page === id ? 'page' : undefined}
            onClick={() => onGo(id)}
            className={`relative h-9 rounded-xl px-3.5 font-medium transition-colors ${page === id ? 'text-ink' : 'text-soft hover:text-ink'}`}
          >
            {page === id && (
              <motion.span layoutId="page" className="absolute inset-0 rounded-xl bg-sheet" transition={{ type: 'spring', duration: 0.38, bounce: 0.18 }} />
            )}
            <span className="relative">
              {label}
              {Boolean(counts[id]) && <span className="ml-1.5 text-[12px] text-soft">{counts[id]}</span>}
            </span>
          </button>
        ))}
      </nav>
      <div className="flex-1" />
      <div className="no-drag flex items-center gap-0.5 pr-2">
        <button
          type="button"
          onClick={onSearch}
          className="mr-1 flex h-[34px] items-center gap-2 rounded-xl px-3 text-soft transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_8%,transparent)] hover:text-ink"
        >
          <MagnifyingGlass size={17} />
          {tr('搜索', 'Search')}
          <kbd>Ctrl K</kbd>
        </button>
        <IconButton label={dark ? tr('换成浅色', 'Switch to light') : tr('换成深色', 'Switch to dark')} onClick={onToggleTheme}>
          {dark ? <Sun size={18} /> : <Moon size={18} />}
        </IconButton>
        <IconButton label={tr('设置', 'Settings')} aria-current={page === 'settings' ? 'page' : undefined} onClick={() => onGo('settings')} className={page === 'settings' ? 'bg-sheet text-ink' : ''}>
          <GearSix size={18} />
        </IconButton>
      </div>
      {desktop && (
        <div className="no-drag -ml-4 flex self-stretch">
          {(
            [
              [tr('最小化', 'Minimize'), desktop.minimize, <Minus key="i" size={15} />],
              [maximized ? tr('还原', 'Restore') : tr('最大化', 'Maximize'), desktop.toggleMaximize, maximized ? <CornersIn key="i" size={14} /> : <Square key="i" size={13} />],
              [tr('关闭', 'Close'), desktop.close, <X key="i" size={15} />],
            ] as Array<[string, () => Promise<unknown>, React.ReactNode]>
          ).map(([label, act, icon], i) => (
            <button
              key={i}
              type="button"
              aria-label={label}
              title={label}
              onClick={() => void act()}
              className={`grid w-[46px] place-items-center text-soft -outline-offset-2 transition-colors ${i === 2 ? 'hover:bg-[#c42b1c] hover:text-white' : 'hover:bg-[color-mix(in_srgb,var(--ink)_9%,transparent)] hover:text-ink'}`}
            >
              {icon}
            </button>
          ))}
        </div>
      )}
    </header>
  );
}
