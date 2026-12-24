import { motion } from 'motion/react';
import {
  ArrowsLeftRight,
  ClockCounterClockwise,
  FlowArrow,
  FolderOpen,
  FolderSimpleStar,
  GearSix,
  SquaresFour,
} from '@phosphor-icons/react';
import type { OutputMode } from '../hooks/useConverter';
import type { Lang } from '../i18n/strings';
import { soundEngine } from '../utils/soundEngine';
import { SPRING_TACTILE } from '../utils/motionConfig';
import { BrandMark } from './BrandMark';

export type AppSection = 'convert' | 'pipeline' | 'watch' | 'formats' | 'history' | 'settings';

interface SidebarProps {
  activeSection: AppSection;
  onChangeSection: (section: AppSection) => void;
  lang: Lang;
  queueCount: number;
  activeWatchCount?: number;
  historyCount: number;
  totalFormats: number;
  outputMode: OutputMode;
  customOutputDir: string;
  defaultOutputDir: string;
  onPickOutputFolder: () => void;
  onOpenOutputFolder: () => void;
}

/**
 * Spacious, calm native desktop Sidebar (256px wide, 44px Fluent 2 / Material 3 nav targets).
 * Features a tactile shared-element spring pill (`layoutId`) and live Watch Folder telemetry.
 */
export function Sidebar({
  activeSection,
  onChangeSection,
  lang,
  queueCount,
  activeWatchCount = 0,
  historyCount,
  totalFormats,
  outputMode,
  customOutputDir,
  defaultOutputDir,
  onPickOutputFolder,
  onOpenOutputFolder,
}: SidebarProps) {
  const navItems: Array<{
    id: AppSection;
    label: string;
    icon: typeof ArrowsLeftRight;
    badge?: number;
    livePulse?: boolean;
  }> = [
    {
      id: 'convert',
      label: lang === 'zh' ? '格式转换' : 'Convert',
      icon: ArrowsLeftRight,
      badge: queueCount > 0 ? queueCount : undefined,
    },
    {
      id: 'pipeline',
      label: lang === 'zh' ? '流水线' : 'Pipelines',
      icon: FlowArrow,
    },
    {
      id: 'watch',
      label: lang === 'zh' ? '监控目录' : 'Watch Folders',
      icon: FolderSimpleStar,
      badge: activeWatchCount > 0 ? activeWatchCount : undefined,
      livePulse: activeWatchCount > 0,
    },
    {
      id: 'formats',
      label: lang === 'zh' ? '支持格式' : 'Formats',
      icon: SquaresFour,
      badge: totalFormats || undefined,
    },
    {
      id: 'history',
      label: lang === 'zh' ? '转换记录' : 'History',
      icon: ClockCounterClockwise,
      badge: historyCount > 0 ? historyCount : undefined,
    },
    {
      id: 'settings',
      label: lang === 'zh' ? '保存与偏好' : 'Settings',
      icon: GearSix,
    },
  ];

  const saveLabel =
    outputMode === 'source'
      ? lang === 'zh'
        ? '源文件同目录'
        : 'Same as source'
      : outputMode === 'custom' && customOutputDir
        ? customOutputDir.split(/[\\/]/).pop() || customOutputDir
        : defaultOutputDir.split(/[\\/]/).pop() || 'Morpho Output';

  const saveTooltip =
    outputMode === 'custom' && customOutputDir
      ? customOutputDir
      : outputMode === 'source'
        ? lang === 'zh'
          ? '自动保存在源文件所在文件夹'
          : 'Saves next to the original file'
        : defaultOutputDir || 'Documents\\Morpho Output';

  return (
    <aside className="flex w-[256px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-rail)] select-none">
      {/* Brand Header (Draggable on frameless Electron window) */}
      <div className="app-drag flex h-16 shrink-0 items-center gap-3 px-5">
        <BrandMark size={30} />
        <div className="flex flex-col">
          <span className="font-display text-[17px] font-bold tracking-tight leading-none text-[var(--ink)]">
            Morpho
          </span>
          <span className="mt-1 text-[11.5px] leading-none text-[var(--ink-3)]">
            {lang === 'zh' ? '万物格式工厂' : 'Format Studio'}
          </span>
        </div>
      </div>

      {/* Primary Navigation — Generous 42px Targets with Shared-Element Spring Pill */}
      <nav aria-label="Main navigation" className="flex-1 px-3.5 pt-2 space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <motion.button
              key={item.id}
              type="button"
              whileTap={{ scale: 0.985 }}
              onClick={() => {
                soundEngine.playClick(540);
                onChangeSection(item.id);
              }}
              className={`group relative flex h-10.5 w-full items-center justify-between rounded-xl px-3.5 text-[14px] font-medium transition-colors cursor-pointer ${
                active
                  ? 'text-[var(--ink)]'
                  : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)]/75 hover:text-[var(--ink)]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="sidebar-active-pill"
                  transition={SPRING_TACTILE}
                  className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--bg-active)]"
                />
              )}

              <span className="relative z-10 flex items-center gap-3">
                <Icon
                  size={19}
                  weight={active ? 'fill' : 'regular'}
                  className={`transition-transform duration-150 group-hover:scale-105 ${
                    active ? 'text-[var(--accent)]' : 'text-[var(--ink-3)] group-hover:text-[var(--ink-2)]'
                  }`}
                />
                <span>{item.label}</span>
              </span>

              <span className="relative z-10 flex items-center gap-1.5">
                {item.livePulse && (
                  <span className="relative flex h-2 w-2">
                    <span className="morpho-radar-ring absolute inset-0 rounded-full bg-[var(--success)]" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--success)]" />
                  </span>
                )}
                {item.badge !== undefined && (
                  <span
                    className={`font-mono-tech rounded-full px-2 py-0.5 text-[11.5px] font-medium ${
                      active
                        ? 'bg-[var(--bg-canvas)] text-[var(--ink)]'
                        : 'text-[var(--ink-3)]'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </span>
            </motion.button>
          );
        })}
      </nav>

      {/* Pinned Save-Location Card at Bottom */}
      <div className="p-3.5 space-y-3">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-[var(--ink-3)]">
              {lang === 'zh' ? '转换保存位置' : 'Save Location'}
            </span>
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick(560);
                onPickOutputFolder();
              }}
              className="text-[12px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              {lang === 'zh' ? '更改' : 'Change'}
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenOutputFolder}
            title={saveTooltip}
            className="flex w-full items-center gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <FolderOpen size={16} className="shrink-0 text-[var(--accent)]" />
            <span className="truncate">{saveLabel}</span>
          </button>
        </div>

        <div className="flex items-center justify-between px-1.5 text-[12px] text-[var(--ink-3)]">
          <span className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-[var(--success)]" />
            <span>{lang === 'zh' ? '本地引擎就绪' : 'Local Engine Ready'}</span>
          </span>
          <span className="font-mono-tech text-[11px]">v2.0</span>
        </div>
      </div>
    </aside>
  );
}
