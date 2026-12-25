import { useEffect, useMemo, useRef, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import type { FormatDefinition } from '../../shared/types';
import type { Converter } from '../hooks/useConverter';
import { FormIcon } from '../form/FormIcon';
import { FormStage } from '../form/FormStage';
import { formatOf } from '../form/formats';
import { CATEGORIES, categoryName, tr } from '../i18n/lang';
import type { Picked } from '../utils/readFiles';
import { soundEngine } from '../utils/soundEngine';

interface FormatsProps {
  conv: Converter;
  reaching: boolean;
  /** Takes files that are dropped on this page. */
  dropRef: React.RefObject<((picked: Picked) => void) | null>;
  onBrowse: (target: string, only: FormatDefinition) => void;
  onGoConvert: () => void;
}

/** All formats at once. Picking one leaves lit what it can become. */
export function Formats({ conv, reaching, dropRef, onBrowse, onGoConvert }: FormatsProps) {
  const caps = conv.capabilities!;
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<'from' | 'to'>('from');
  const [query, setQuery] = useState('');

  const reachable = useMemo(() => new Set(from ? caps.conversionMap[from] : []), [caps, from]);
  const source = from ? formatOf(from)! : null;
  const target = to ? formatOf(to)! : null;

  const latest = useRef({ to, conv, onGoConvert });
  latest.current = { to, conv, onGoConvert };
  useEffect(() => {
    dropRef.current = (picked) => {
      const { to, conv, onGoConvert } = latest.current;
      onGoConvert();
      void conv.addFiles(picked, to ?? undefined);
    };
    return () => {
      dropRef.current = null;
    };
  }, [dropRef]);

  const pick = (f: FormatDefinition) => {
    soundEngine.playClick(600);
    if (choosing === 'to' && reachable.has(f.id)) {
      setTo(f.id);
      return;
    }
    if (!f.canInput) return;
    setFrom(f.id);
    setTo(null);
    setChoosing('to');
  };

  const q = query.trim().toLowerCase();
  const matches = (f: FormatDefinition) => !q || [f.id, f.label, f.ext, f.descriptionZh, f.descriptionEn, ...(f.aliases ?? [])].some((t) => t.toLowerCase().includes(q));

  return (
    <section className="mx-3 mb-3 flex h-[calc(100%-12px)] overflow-hidden rounded-[28px] bg-sheet">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-4 px-8 pb-3 pt-6">
          <div className="mr-auto">
            <h1 className="title">{choosing === 'from' || !source ? tr('你手上的是什么？', 'What do you have?') : tr(`${source.label} 能变成这些`, `What ${source.label} can become`)}</h1>
          </div>
          <label className="relative block w-52">
            <MagnifyingGlass size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-soft" />
            <input className="field pl-9" aria-label={tr('找格式', 'Find a format')} value={query} placeholder={tr('找格式', 'Find a format')} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
          {CATEGORIES.map((category) => {
            const formats = caps.formats.filter((f) => f.category === category && matches(f));
            if (formats.length === 0) return null;
            return (
              <div key={category} className="pt-4">
                <h2 className="heading px-2 pb-1">{categoryName(category)}</h2>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(82px,1fr))]">
                  {formats.map((f) => {
                    const lit = choosing === 'from' || !source ? f.canInput : reachable.has(f.id) || f.id === from;
                    const chosen = f.id === from ? 'from' : f.id === to ? 'to' : null;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        aria-pressed={chosen !== null}
                        title={tr(f.descriptionZh, f.descriptionEn)}
                        onClick={() => pick(f)}
                        className={`flex flex-col items-center gap-1 rounded-2xl py-2.5 transition-[background-color,transform] duration-150 active:scale-95 ${chosen ? 'bg-ink text-sheet' : 'hover:bg-well'}`}
                      >
                        <span className={`transition-[opacity,transform] duration-300 ease-out ${lit || chosen ? '' : 'scale-75 opacity-20'}`}>
                          <FormIcon format={f.id} category={f.category} size={42} />
                        </span>
                        <span className={`name text-[13px] ${lit || chosen ? '' : 'text-soft'}`}>{f.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <aside className="flex w-[336px] shrink-0 flex-col items-center border-l border-line px-7 pb-7 pt-5 text-center">
        {source ? (
          <>
            <div className="flex w-full gap-1.5">
              <Slot label={tr('从', 'From')} value={source.label} active={choosing === 'from'} onClick={() => setChoosing('from')} />
              <Slot label={tr('到', 'To')} value={target?.label ?? '?'} active={choosing === 'to'} onClick={() => setChoosing('to')} />
            </div>
            <div className="relative min-h-0 w-full flex-1">
              <FormStage
                id={source.id}
                from={{ format: source.id, category: source.category }}
                to={target && { format: target.id, category: target.category }}
                progress={target ? 1 : 0}
                reaching={reaching}
                size={360}
                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
              />
            </div>
            <p className="relative min-h-16 text-soft">{target ? tr(target.descriptionZh, target.descriptionEn) : tr(`${source.descriptionZh}。它能变成 ${reachable.size} 种格式，点一个亮着的。`, `${source.descriptionEn}. It can become ${reachable.size} formats. Pick one that is lit.`)}</p>
            {target && (
              <div className="mt-4 flex w-full flex-col gap-2">
                <button type="button" className="btn btn-main h-11 rounded-full" onClick={() => onBrowse(target.id, source)}>
                  {tr(`选择 ${source.label} 文件`, `Choose ${source.label} files`)}
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => {
                    const item = conv.selectedItem;
                    if (item && caps.conversionMap[item.sourceFormat]?.includes(target.id)) conv.setTargetFormatForItem(item.id, target.id);
                    conv.setPreferredTargetOverride(target.id);
                    onGoConvert();
                  }}
                >
                  {tr(`接下来都转成 ${target.label}`, `Turn what comes next into ${target.label}`)}
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="my-auto">
            <p className="name text-[64px] leading-none" style={{ fontStretch: '140%', fontWeight: 800 }}>
              {caps.totalFormats}
            </p>
            <p className="mt-2 text-soft">{tr(`种格式，${caps.totalPaths} 条转换路线，全部在这台电脑上完成。`, `formats and ${caps.totalPaths} ways between them, all on this computer.`)}</p>
          </div>
        )}
      </aside>
    </section>
  );
}

function Slot({ label, value, active, onClick }: { label: string; value: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`min-w-0 flex-1 rounded-2xl border-[1.5px] px-4 py-2.5 text-left transition-colors ${active ? 'border-blue bg-tint' : 'border-line hover:border-edge'}`}
    >
      <span className="block text-[13px] text-soft">{label}</span>
      <span className="name block truncate text-[19px]">{value}</span>
    </button>
  );
}
