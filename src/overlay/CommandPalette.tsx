import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ClipboardText, FolderOpen, MagnifyingGlass, Moon, Package, Play, Sun, Trash } from '@phosphor-icons/react';
import { FormIcon } from '../form/FormIcon';
import { labelOf } from '../form/formats';
import type { Converter } from '../hooks/useConverter';
import { plural, tr } from '../i18n/lang';
import { isComposing } from '../ui/controls';
import { giveFocusBack, useEscape } from '../ui/layers';
import type { Page } from '../ui/TitleBar';
import { isPending } from '../views/FileList';
import { soundEngine } from '../utils/soundEngine';

interface Entry {
  id: string;
  group: string;
  title: string;
  hint?: string;
  icon: ReactNode;
  words?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  conv: Converter;
  dark: boolean;
  pages: Array<[Page, string]>;
  onClose: () => void;
  onGo: (page: Page) => void;
  onAdd: () => void;
  onPaste: () => void;
  onToggleTheme: () => void;
}

/** Everything the program does, by name. */
export function CommandPalette({ open, conv, dark, pages, onClose, onGo, onAdd, onPaste, onToggleTheme }: CommandPaletteProps) {
  // Noted while drawing, because the field in it takes the focus as soon as it is there
  const before = useRef<Element | null>(null);
  if (open) before.current ??= document.activeElement;
  useEffect(() => {
    if (!open) return;
    return () => {
      giveFocusBack(before.current);
      before.current = null;
    };
  }, [open]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex justify-center bg-[var(--veil)] px-6 pt-[12vh]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.1 } }}
          transition={{ duration: 0.09 }}
          onPointerDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <Palette {...{ conv, dark, pages, onClose, onGo, onAdd, onPaste, onToggleTheme }} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Palette({ conv, dark, pages, onClose, onGo, onAdd, onPaste, onToggleTheme }: Omit<CommandPaletteProps, 'open'>) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEscape(true, onClose);
  const item = conv.selectedItem;

  const entries = useMemo<Entry[]>(() => {
    const caps = conv.capabilities;
    const pending = conv.items.filter(isPending).length;
    const done = conv.items.filter((i) => i.status === 'done').length;
    const actions = tr('操作', 'Actions');
    const all: Entry[] = [];
    if (pending > 0) all.push({ id: 'convert', group: actions, title: tr(`转换 ${pending} 个文件`, `Convert ${plural(pending, 'file')}`), hint: 'Ctrl Enter', icon: <Play size={18} />, run: () => void conv.convertAllPending() });
    all.push({ id: 'add', group: actions, title: tr('添加文件', 'Add files'), icon: <FolderOpen size={18} />, run: onAdd });
    all.push({ id: 'paste', group: actions, title: tr('粘贴文字或代码', 'Paste text or code'), icon: <ClipboardText size={18} />, run: onPaste });
    if (done > 1) all.push({ id: 'zip', group: actions, title: tr(`把 ${done} 个结果打包成 ZIP`, `Pack ${plural(done, 'result')} into a ZIP`), icon: <Package size={18} />, run: () => void conv.downloadBatchZip() });
    if (item) all.push({ id: 'clear', group: actions, title: tr('清空文件列表', 'Clear the list of files'), icon: <Trash size={18} />, run: conv.clearQueue });
    all.push({ id: 'theme', group: actions, title: dark ? tr('换成浅色', 'Switch to light') : tr('换成深色', 'Switch to dark'), icon: dark ? <Sun size={18} /> : <Moon size={18} />, run: () => onToggleTheme() });

    const targets = caps?.formats.filter((f) => (item ? caps.conversionMap[item.sourceFormat]?.includes(f.id) : f.canOutput)) ?? [];
    for (const f of targets) {
      all.push({
        id: `to-${f.id}`,
        group: item ? tr(`把 ${item.originalName} 变成`, `Turn ${item.originalName} into`) : tr('接下来的文件变成', 'Turn the next files into'),
        title: f.label,
        hint: tr(f.descriptionZh, f.descriptionEn),
        words: `${f.id} ${f.descriptionZh} ${f.descriptionEn}`,
        icon: <FormIcon format={f.id} category={f.category} size={24} />,
        run: () => {
          if (item) conv.setTargetFormatForItem(item.id, f.id);
          else conv.setPreferredTargetOverride(f.id);
          onGo('convert');
        },
      });
    }
    for (const [page, title] of pages) {
      all.push({ id: page, group: tr('前往', 'Go to'), title, icon: <span className="size-2 rounded-full bg-edge" />, run: () => onGo(page) });
    }
    for (const s of caps?.samples ?? []) {
      all.push({
        id: s.id,
        group: tr('示例文件', 'Sample files'),
        title: tr(s.labelZh, s.labelEn),
        hint: tr(`${labelOf(s.format)} 转 ${labelOf(s.suggestedTarget)}`, `${labelOf(s.format)} to ${labelOf(s.suggestedTarget)}`),
        words: s.format,
        icon: <FormIcon format={s.format} category={s.category} size={24} />,
        run: () => {
          onGo('convert');
          void conv.loadSample(s.id);
        },
      });
    }

    const term = query.trim().toLowerCase();
    if (!term) return all.filter((e) => !e.id.startsWith('to-') || targets.slice(0, 8).some((f) => e.id === `to-${f.id}`));
    const rank = (e: Entry) => {
      const title = e.title.toLowerCase();
      if (title === term || e.id === `to-${term}`) return 0;
      if (title.startsWith(term)) return 1;
      if (title.includes(term)) return 2;
      return e.words?.toLowerCase().includes(term) ? 3 : 9;
    };
    // The best match leads, with the rest of its group behind it
    const found = all.map((e) => [e, rank(e)] as const).filter(([, r]) => r < 9);
    const best = new Map<string, number>();
    for (const [e, r] of found) best.set(e.group, Math.min(best.get(e.group) ?? 9, r));
    return found.sort((a, b) => best.get(a[0].group)! - best.get(b[0].group)! || a[0].group.localeCompare(b[0].group) || a[1] - b[1]).map(([e]) => e);
  }, [conv, dark, item, onAdd, onGo, onPaste, onToggleTheme, pages, query]);

  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = (entry?: Entry) => {
    if (!entry) return;
    soundEngine.playSnap();
    onClose();
    entry.run();
  };

  return (
    <div
      role="dialog"
      aria-label={tr('搜索', 'Search')}
      className="float flex h-fit max-h-[64vh] w-full max-w-[620px] flex-col overflow-hidden rounded-[24px]"
    >
      <div className="flex items-center gap-3 border-b border-line px-5">
        <MagnifyingGlass size={19} className="shrink-0 text-soft" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette"
          aria-activedescendant={entries[active] && `palette-${entries[active].id}`}
          aria-label={tr('搜索格式和操作', 'Search formats and actions')}
          value={query}
          placeholder={tr('格式、操作、页面', 'Formats, actions, pages')}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (isComposing(e)) return;
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (step && entries.length > 0) {
              e.preventDefault();
              setActive((active + step + entries.length) % entries.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(entries[active]);
            }
          }}
          className="h-[58px] min-w-0 flex-1 bg-transparent text-[17px] outline-none placeholder:text-soft"
        />
        <kbd>Esc</kbd>
      </div>
      <div ref={list} id="palette" role="listbox" aria-label={tr('结果', 'Results')} className="min-h-0 flex-1 overflow-y-auto p-2">
        {entries.map((entry, i) => (
          <div key={entry.id}>
            {entry.group !== entries[i - 1]?.group && <p className="truncate px-2.5 pb-1 pt-3 text-[13px] text-soft">{entry.group}</p>}
            <button
              type="button"
              id={`palette-${entry.id}`}
              role="option"
              aria-selected={i === active}
              data-active={i === active}
              tabIndex={-1}
              className="menu-item"
              onPointerMove={() => i !== active && setActive(i)}
              onClick={() => run(entry)}
            >
              <span className="grid size-6 shrink-0 place-items-center text-soft">{entry.icon}</span>
              <span className={`shrink-0 font-medium ${entry.id.startsWith('to-') ? 'name' : ''}`}>{entry.title}</span>
              {entry.hint && <span className="min-w-0 flex-1 truncate text-right text-[13px] text-soft">{entry.hint}</span>}
            </button>
          </div>
        ))}
        {entries.length === 0 && <p className="px-3 py-10 text-center text-soft">{tr('没有找到，换个说法试试', 'Nothing found. Try another word')}</p>}
      </div>
    </div>
  );
}
