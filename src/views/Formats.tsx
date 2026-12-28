import { requiredTools, type ConversionTool } from '../../shared/conversionTools';
import { conversionNote } from '../../shared/conversionNotes.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import type { FormatDefinition } from '../../shared/types';
import type { Converter } from '../hooks/useConverter';
import { FormIcon } from '../form/FormIcon';
import { StageSlot } from '../form/StageCanvas';
import { formatOf } from '../form/formats';
import { CATEGORIES, categoryName, said, tr } from '../i18n/lang';
import { useAccent } from '../ui/accent';
import { Digits, Swap } from '../ui/motion';
import { useLens } from '../ui/useLens';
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
  const note = source && target ? conversionNote(source.id, target.id) : undefined;
  const tools: Record<ConversionTool, [string, boolean | undefined]> = {
    ffmpeg: ['FFmpeg', caps.ffmpegAvailable],
    '7zip': ['7-Zip', caps.sevenZipAvailable],
    ocr: ['OCR', caps.ocrAvailable],
    libreoffice: ['LibreOffice', caps.libreOfficeAvailable],
  };
  const required = source && target ? requiredTools(source, target.id) : [];

  useAccent(target?.category ?? source?.category);
  const wall = useRef<HTMLDivElement>(null);
  useLens(wall, query);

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

  const asking = choosing === 'from' || !source;
  const question = asking ? tr('你手上的是什么？', 'What do you have?') : tr(`${source.label} 能变成这些`, `What ${source.label} can become`);
  return (
    <div className="flex h-full px-3 pb-3">
      <section className="panel rise from-left relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex shrink-0 items-center gap-4 px-7 pb-2 pt-6">
          <h1 className="title mr-auto">
            <Swap id={question}>{question}</Swap>
          </h1>
          <label className="relative block w-52 shrink-0">
            <MagnifyingGlass size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-soft" />
            <input className="field pl-9" aria-label={tr('找格式', 'Find a format')} value={query} placeholder={tr('找格式', 'Find a format')} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </header>
        <div ref={wall} className="edge-fade min-h-0 flex-1 overflow-y-auto px-5 pb-8">
          {CATEGORIES.map((category) => {
            const formats = caps.formats.filter((f) => f.category === category && matches(f));
            if (formats.length === 0) return null;
            return (
              <div key={category} className="pt-4">
                <h2 className="heading px-2 pb-1">{categoryName(category)}</h2>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(80px,1fr))]">
                  {formats.map((f) => {
                    const lit = asking ? f.canInput : reachable.has(f.id) || f.id === from;
                    const chosen = f.id === from ? 'from' : f.id === to ? 'to' : null;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        aria-pressed={chosen !== null}
                        title={[tr(f.descriptionZh, f.descriptionEn), f.canInput && tr('可读取', 'Input'), f.canOutput && tr('可写入', 'Output')].filter(Boolean).join(' · ')}
                        onClick={() => pick(f)}
                        className={`relative flex flex-col items-center gap-1.5 rounded-[18px] py-2.5 transition-[background-color,color,scale] duration-200 ease-out active:scale-95 ${chosen ? (chosen === 'from' ? 'bg-ink text-sheet' : 'bg-tint text-hue-ink') : ''}`}
                      >
                        <span data-lens="" className="will-change-transform">
                          <span className={`block transition-[opacity,scale] duration-[420ms] ease-out ${lit || chosen ? '' : 'scale-[0.6] opacity-20'}`}>
                            <FormIcon format={f.id} category={f.category} size={42} />
                          </span>
                        </span>
                        <span className={`name max-w-full truncate px-1 text-[13px] transition-colors duration-300 ${lit || chosen ? '' : 'text-soft'}`} style={{ fontStretch: f.label.length > 6 ? '72%' : undefined }}>
                          {f.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {!caps.formats.some(matches) && <p className="py-16 text-center text-soft">{tr(`没有叫「${query.trim()}」的格式，换个说法试试`, `No format called "${query.trim()}". Try another word`)}</p>}
        </div>
      </section>
      <aside className="flex w-[348px] shrink-0 flex-col items-center pb-3 pl-3 text-center">
        <div className={`relative z-10 flex w-full gap-1.5 transition-[opacity,translate] duration-300 ease-out ${source ? '' : 'pointer-events-none -translate-y-2 opacity-0'}`} aria-hidden={!source}>
          <Slot label={tr('从', 'From')} value={source?.label ?? ''} active={asking} disabled={!source} onClick={() => setChoosing('from')} />
          <Slot label={tr('到', 'To')} value={target?.label ?? '?'} active={!asking} disabled={!source} onClick={() => setChoosing('to')} />
        </div>
        <StageSlot
          id={source?.id ?? 'formats'}
          from={source ? { format: source.id, category: source.category } : undefined}
          to={target && { format: target.id, category: target.category }}
          progress={target ? 1 : 0}
          reaching={reaching}
          className="mx-3 min-h-0 w-[calc(100%-24px)] flex-1"
        />
        {source ? (
          <div className="relative z-10 w-full px-3">
            <Swap id={to ?? source.id} block inner="flex min-h-[66px] items-start justify-center text-soft">
              {note ? said(note) : target ? tr(target.descriptionZh, target.descriptionEn) : tr(`${source.descriptionZh}。它能变成 ${reachable.size} 种格式，点一个亮着的。`, `${source.descriptionEn}. It can become ${reachable.size} formats. Pick one that is lit.`)}
            </Swap>
            {required.map((id) => {
              const [name, available] = tools[id];
              const looking = caps.looking?.includes(id);
              return <p key={id} className={`pb-2 text-[13px] ${looking || available ? 'text-soft' : 'text-warn'}`}>
                {name} · {looking ? tr('检查中', 'Checking') : available ? tr('已安装', 'Installed') : tr('需要安装', 'Required, missing')}
              </p>;
            })}
            <div className={`flex w-full flex-col gap-2 transition-[opacity,translate] duration-300 ease-out ${target ? '' : 'pointer-events-none translate-y-3 opacity-0'}`} aria-hidden={!target}>
              <button type="button" disabled={!target} className="btn btn-main h-[52px] rounded-full text-[15px]" onClick={() => onBrowse(target!.id, source)}>
                {tr(`选择 ${source.label} 文件`, `Choose ${source.label} files`)}
              </button>
              <button
                type="button"
                disabled={!target}
                className="btn btn-quiet"
                onClick={() => {
                  const item = conv.selectedItem;
                  if (item && caps.conversionMap[item.sourceFormat]?.includes(target!.id)) conv.setTargetFormatForItem(item.id, target!.id);
                  conv.setPreferredTargetOverride(target!.id);
                  onGoConvert();
                }}
              >
                {tr(`接下来都转成 ${target?.label ?? ''}`, `Turn what comes next into ${target?.label ?? ''}`)}
              </button>
            </div>
          </div>
        ) : (
          <div className="rise relative z-10 pb-8" style={{ '--d': 2 } as React.CSSProperties}>
            <p className="name text-[76px] leading-none" style={{ fontStretch: '140%', fontWeight: 800 }}>
              <Digits value={String(caps.totalFormats)} />
            </p>
            <p className="mt-2 max-w-[24ch] text-soft">{tr(`种格式，${caps.totalPaths} 条转换路线，全部在这台电脑上完成。`, `formats and ${caps.totalPaths} ways between them, all on this computer.`)}</p>
          </div>
        )}
      </aside>
    </div>
  );
}

function Slot({ label, value, active, disabled, onClick }: { label: string; value: string; active: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`relative min-w-0 flex-1 rounded-[18px] px-4 py-2.5 text-left transition-[background-color,box-shadow,scale] duration-200 ease-out active:scale-[0.97] ${active ? 'bg-sheet shadow-[0_0_0_2px_var(--hue)]' : 'bg-sheet shadow-[var(--raise)]'}`}
    >
      <span className="block text-[13px] text-soft">{label}</span>
      <Swap id={value} className="name text-[19px]">
        {value}
      </Swap>
    </button>
  );
}
