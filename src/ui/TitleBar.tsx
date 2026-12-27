import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  /** Lies on the wing itself. */
  near: boolean;
  onGo: (page: Page) => void;
  onSearch: () => void;
  /** With the place it was asked for, where the other theme spreads from. */
  onToggleTheme: (x: number, y: number) => void;
}

export function TitleBar({ page, pages, counts, dark, near, onGo, onSearch, onToggleTheme }: TitleBarProps) {
  const desktop = window.mutaboDesktop;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    desktop.isMaximized().then(setMaximized).catch(() => {});
    return desktop.onMaximizeChange(setMaximized);
  }, [desktop]);

  return (
    <header className={`drag ${near ? 'near dark' : ''} relative z-30 grid h-[60px] shrink-0 grid-cols-[1fr_auto_1fr] items-center`}>
      <button type="button" aria-label={tr('回到开始', 'Back to the start')} onClick={() => onGo('convert')} className="no-drag ml-4 w-fit rounded-[10px] transition-[scale] duration-150 ease-out active:scale-[0.92]">
        <BrandMark size={30} />
      </button>
      <Pages page={page} pages={pages} counts={counts} onGo={onGo} />
      <div className="flex items-center justify-end self-stretch">
        <div className={`no-drag flex items-center gap-0.5 ${near ? 'glass mr-3 rounded-full bg-sheet px-1 py-px shadow-[var(--raise)]' : 'pr-3'}`}>
          <button
            type="button"
            title={tr('搜索', 'Search')}
            onClick={onSearch}
            className="btn btn-quiet mr-0.5 min-h-[34px] px-2.5 font-medium text-soft hover:text-ink"
          >
            <MagnifyingGlass size={18} />
            <kbd className="hidden min-[1120px]:inline-block">Ctrl K</kbd>
          </button>
          <IconButton
            label={dark ? tr('换成浅色', 'Switch to light') : tr('换成深色', 'Switch to dark')}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              onToggleTheme(box.left + box.width / 2, box.top + box.height / 2);
            }}
          >
            <span className="grid [&>*]:col-start-1 [&>*]:row-start-1 [&>*]:transition-[opacity,rotate,scale] [&>*]:duration-300 [&>*]:ease-out">
              <Sun size={18} className={dark ? '' : 'rotate-90 scale-50 opacity-0'} />
              <Moon size={18} className={dark ? '-rotate-90 scale-50 opacity-0' : ''} />
            </span>
          </IconButton>
          <IconButton label={tr('设置', 'Settings')} aria-current={page === 'settings' ? 'page' : undefined} aria-pressed={page === 'settings'} onClick={() => onGo('settings')}>
            <GearSix size={18} weight={page === 'settings' ? 'fill' : 'regular'} />
          </IconButton>
        </div>
        {desktop && (
          <div className={`no-drag flex ${near ? 'glass overflow-hidden self-start rounded-bl-[18px] bg-sheet' : '-ml-1 self-stretch'}`}>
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
                className={`grid h-9 w-[46px] place-items-center text-soft -outline-offset-2 transition-colors ${i === 2 ? 'hover:bg-[#c42b1c] hover:text-white' : 'hover:bg-[color-mix(in_srgb,var(--ink)_9%,transparent)] hover:text-ink'}`}
              >
                {icon}
              </button>
            ))}
          </div>
        )}
      </div>
    </header>
  );
}

/**
 * The names lie there twice, once dark on light and once light on dark. Only a window over the chosen one shows the second
 * layer, and the window slides: so the colour changes exactly where its edge passes a letter.
 */
function Pages({ page, pages, counts, onGo }: Pick<TitleBarProps, 'page' | 'pages' | 'counts' | 'onGo'>) {
  const box = useRef<HTMLElement>(null);
  const over = useRef<HTMLDivElement>(null);
  const words = pages.map(([id, label]) => `${label}${counts[id] ?? ''}`).join('|');

  useLayoutEffect(() => {
    const place = () => {
      const chosen = box.current?.querySelector<HTMLElement>('[aria-current="page"]');
      const layer = over.current!;
      if (!chosen) {
        layer.style.opacity = '0';
        return;
      }
      const right = layer.offsetWidth - chosen.offsetLeft - chosen.offsetWidth;
      layer.style.opacity = '1';
      layer.style.clipPath = `inset(4px ${right}px 4px ${chosen.offsetLeft}px round 17px)`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [page, words]);

  const name = (id: Page, label: string) => (
    <>
      {label}
      {Boolean(counts[id]) && <span className="ml-1.5 text-[12px] font-medium">{counts[id]}</span>}
    </>
  );
  const shape = 'flex h-[34px] items-center whitespace-nowrap rounded-[17px] px-4 font-semibold';
  return (
    <nav ref={box} aria-label={tr('页面', 'Pages')} className="glass no-drag relative flex rounded-full bg-sheet p-1 shadow-[var(--raise)] transition-colors duration-500">
      {pages.map(([id, label]) => (
        <button key={id} type="button" aria-current={page === id ? 'page' : undefined} onClick={() => onGo(id)} className={`${shape} text-soft transition-colors duration-150 hover:text-ink`}>
          {name(id, label)}
        </button>
      ))}
      <div
        ref={over}
        aria-hidden="true"
        className="pages-over pointer-events-none absolute inset-0 flex rounded-full bg-ink p-1 text-[var(--on-ink,var(--sheet))] transition-[clip-path,opacity] duration-[340ms] ease-out"
      >
        {pages.map(([id, label]) => (
          <span key={id} className={shape}>
            {name(id, label)}
          </span>
        ))}
      </div>
    </nav>
  );
}
