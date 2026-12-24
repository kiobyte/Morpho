import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Code,
  FlowArrow,
  FolderOpen,
  FolderSimpleStar,
  Lightning,
  MagnifyingGlass,
  Moon,
  Package,
  Sparkle,
  Swap,
  Trash,
} from '@phosphor-icons/react';
import type { EngineCapabilities } from '../../shared/types';
import type { Lang } from '../i18n/strings';
import { soundEngine } from '../utils/soundEngine';
import type { AppSection } from './Sidebar';

interface CommandEntry {
  id: string;
  section: string;
  title: string;
  subtitle?: string;
  icon: 'route' | 'action' | 'sample' | 'paste' | 'theme' | 'zip' | 'clear' | 'open' | 'pipeline' | 'watch';
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  capabilities: EngineCapabilities | null;
  hasActiveItem: boolean;
  validTargetsForActive: string[];
  pendingCount: number;
  doneCount: number;
  lang: Lang;
  onClose: () => void;
  onRouteTarget: (targetId: string) => void;
  onLoadSample: (sampleId: string) => void;
  onOpenPaste: () => void;
  onOpenFiles: () => void;
  onConvertAll: () => void;
  onDownloadZip: () => void;
  onClearQueue: () => void;
  onToggleTheme: () => void;
  onNavigateSection?: (section: AppSection) => void;
}

export function CommandPalette({
  open,
  capabilities,
  hasActiveItem,
  validTargetsForActive,
  pendingCount,
  doneCount,
  lang,
  onClose,
  onRouteTarget,
  onLoadSample,
  onOpenPaste,
  onOpenFiles,
  onConvertAll,
  onDownloadZip,
  onClearQueue,
  onToggleTheme,
  onNavigateSection,
}: CommandPaletteProps) {
  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setActiveIdx(0);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  const entries = useMemo<CommandEntry[]>(() => {
    const term = q.trim().toLowerCase();
    const list: CommandEntry[] = [];

    const actions: CommandEntry[] = [
      ...(pendingCount > 0
        ? [
            {
              id: 'act-convert',
              section: lang === 'zh' ? '工作台指令' : 'Commands',
              title: lang === 'zh' ? `开始转换全部 (${pendingCount})` : `Convert All (${pendingCount})`,
              subtitle: 'Ctrl+Enter',
              icon: 'action' as const,
              run: onConvertAll,
            },
          ]
        : []),
      ...(onNavigateSection
        ? [
            {
              id: 'nav-pipeline',
              section: lang === 'zh' ? '工作台指令' : 'Commands',
              title: lang === 'zh' ? '打开可视化流水线 (Pipeline Studio)' : 'Open Visual Pipeline Studio',
              subtitle: lang === 'zh' ? '多步串联裁剪 / 压缩 / PDF / OCR / 打包' : 'Multi-step workflow builder',
              icon: 'pipeline' as const,
              run: () => onNavigateSection('pipeline'),
            },
            {
              id: 'nav-watch',
              section: lang === 'zh' ? '工作台指令' : 'Commands',
              title: lang === 'zh' ? '打开自动监控文件夹 (Watch Folders)' : 'Open Watch Folder Automation',
              subtitle: lang === 'zh' ? '新文件落入目录自动后台转换' : 'Automatic background folder watchers',
              icon: 'watch' as const,
              run: () => onNavigateSection('watch'),
            },
          ]
        : []),
      {
        id: 'act-open',
        section: lang === 'zh' ? '工作台指令' : 'Commands',
        title: lang === 'zh' ? '打开本地文件...' : 'Open Local Files...',
        icon: 'open',
        run: onOpenFiles,
      },
      {
        id: 'act-paste',
        section: lang === 'zh' ? '工作台指令' : 'Commands',
        title: lang === 'zh' ? '粘贴文本 / 代码新建输入' : 'Create Input from Clipboard / Code',
        icon: 'paste',
        run: onOpenPaste,
      },
      ...(doneCount >= 2
        ? [
            {
              id: 'act-zip',
              section: lang === 'zh' ? '工作台指令' : 'Commands',
              title: lang === 'zh' ? `打包下载全部 ZIP (${doneCount})` : `Export All as ZIP (${doneCount})`,
              icon: 'zip' as const,
              run: onDownloadZip,
            },
          ]
        : []),
      {
        id: 'act-theme',
        section: lang === 'zh' ? '工作台指令' : 'Commands',
        title: lang === 'zh' ? '切换深色 / 浅色外观' : 'Toggle Dark / Light Appearance',
        icon: 'theme',
        run: onToggleTheme,
      },
      ...(hasActiveItem
        ? [
            {
              id: 'act-clear',
              section: lang === 'zh' ? '工作台指令' : 'Commands',
              title: lang === 'zh' ? '清空当前队列' : 'Clear Workbench Queue',
              icon: 'clear' as const,
              run: onClearQueue,
            },
          ]
        : []),
    ];

    for (const a of actions) {
      if (!term || a.title.toLowerCase().includes(term) || a.id.includes(term)) list.push(a);
    }

    if (capabilities) {
      const fmts = hasActiveItem
        ? capabilities.formats.filter((f) => validTargetsForActive.includes(f.id))
        : capabilities.formats.filter((f) => f.canOutput);

      fmts
        .filter(
          (f) =>
            !term ||
            f.id.includes(term) ||
            f.label.toLowerCase().includes(term) ||
            f.descriptionZh.toLowerCase().includes(term) ||
            f.descriptionEn.toLowerCase().includes(term)
        )
        .slice(0, 8)
        .forEach((f) => {
          list.push({
            id: `fmt-${f.id}`,
            section: hasActiveItem
              ? lang === 'zh'
                ? '目标格式'
                : 'Target Format'
              : lang === 'zh'
                ? '锁定输出格式'
                : 'Lock Output Format',
            title: f.label,
            subtitle: lang === 'zh' ? f.descriptionZh : f.descriptionEn,
            icon: 'route',
            run: () => onRouteTarget(f.id),
          });
        });

      capabilities.samples
        .filter(
          (s) =>
            !term ||
            s.format.includes(term) ||
            s.labelZh.toLowerCase().includes(term) ||
            s.labelEn.toLowerCase().includes(term)
        )
        .slice(0, 4)
        .forEach((s) => {
          list.push({
            id: `smp-${s.id}`,
            section: lang === 'zh' ? '体验样本' : 'Specimens',
            title: lang === 'zh' ? s.labelZh : s.labelEn,
            subtitle: `${s.format.toUpperCase()} -> ${s.suggestedTarget.toUpperCase()}`,
            icon: 'sample',
            run: () => onLoadSample(s.id),
          });
        });
    }

    return list;
  }, [
    capabilities,
    doneCount,
    hasActiveItem,
    lang,
    onClearQueue,
    onConvertAll,
    onDownloadZip,
    onLoadSample,
    onNavigateSection,
    onOpenFiles,
    onOpenPaste,
    onRouteTarget,
    onToggleTheme,
    pendingCount,
    q,
    validTargetsForActive,
  ]);

  useEffect(() => {
    setActiveIdx(0);
  }, [q]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (entries.length > 0 ? (i + 1) % entries.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (entries.length > 0 ? (i - 1 + entries.length) % entries.length : 0));
      } else if (e.key === 'Enter' && entries[activeIdx]) {
        e.preventDefault();
        soundEngine.playSnap();
        entries[activeIdx].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIdx, entries, onClose, open]);

  if (!open) return null;

  const renderIcon = (kind: CommandEntry['icon']) => {
    switch (kind) {
      case 'route':
        return <Swap size={14} className="shrink-0 text-[var(--accent)]" />;
      case 'pipeline':
        return <FlowArrow size={14} className="shrink-0 text-[var(--accent)]" />;
      case 'watch':
        return <FolderSimpleStar size={14} className="shrink-0 text-[var(--success)]" />;
      case 'action':
        return <Lightning size={14} className="shrink-0 text-[var(--ink)]" />;
      case 'open':
        return <FolderOpen size={14} className="shrink-0 text-[var(--ink-2)]" />;
      case 'zip':
        return <Package size={14} className="shrink-0 text-[var(--ink-2)]" />;
      case 'paste':
        return <Code size={14} className="shrink-0 text-[var(--ink-2)]" />;
      case 'theme':
        return <Moon size={14} className="shrink-0 text-[var(--ink-2)]" />;
      case 'clear':
        return <Trash size={14} className="shrink-0 text-[var(--danger)]" />;
      default:
        return <Sparkle size={13} className="shrink-0 text-[var(--ink-3)]" />;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-[2px]">
      <div className="absolute inset-0" onClick={onClose} />
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: -6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.14 }}
        className="relative z-10 w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-3">
          <MagnifyingGlass size={15} className="text-[var(--ink-3)]" />
          <input
            ref={inputRef}
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={lang === 'zh' ? '输入目标格式或命令...' : 'Type a format or command...'}
            className="w-full bg-transparent text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:outline-none"
          />
          <kbd className="font-mono-tech rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--ink-3)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[52vh] overflow-y-auto p-1.5">
          {entries.map((entry, idx) => {
            const prevSection = idx > 0 ? entries[idx - 1].section : null;
            const showHeader = entry.section !== prevSection;
            const isActive = idx === activeIdx;

            return (
              <div key={entry.id}>
                {showHeader && (
                  <p className="px-2.5 pt-2 pb-1 text-[10px] font-semibold tracking-wide text-[var(--ink-3)]">
                    {entry.section}
                  </p>
                )}
                <button
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    soundEngine.playSnap();
                    entry.run();
                    onClose();
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                    isActive ? 'bg-[var(--bg-active)] text-[var(--ink)]' : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {renderIcon(entry.icon)}
                    <span className="font-mono-tech text-[12px] font-medium text-[var(--ink)] shrink-0">
                      {entry.title}
                    </span>
                    {entry.subtitle && (
                      <span className="truncate text-[11.5px] text-[var(--ink-3)]">{entry.subtitle}</span>
                    )}
                  </div>
                  <ArrowRight size={12} className={isActive ? 'text-[var(--ink)]' : 'text-[var(--ink-3)] opacity-40'} />
                </button>
              </div>
            );
          })}
          {entries.length === 0 && (
            <p className="py-6 text-center text-[12px] text-[var(--ink-3)]">
              {lang === 'zh' ? '无匹配项' : 'No matches'}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--bg-rail)]/60 px-3.5 py-1.5 font-mono-tech text-[10px] text-[var(--ink-3)]">
          <span>↑↓ {lang === 'zh' ? '移动' : 'Navigate'}</span>
          <span>Enter {lang === 'zh' ? '执行' : 'Run'}</span>
        </div>
      </motion.div>
    </div>
  );
}
