import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from '@phosphor-icons/react';
import type { FormatCategory } from '../../shared/types';
import type { Converter } from '../hooks/useConverter';
import { FormIcon } from '../form/FormIcon';
import { StageSlot } from '../form/StageCanvas';
import { labelOf } from '../form/formats';
import { CATEGORIES, categoryName, tr } from '../i18n/lang';
import { useAccent } from '../ui/accent';
import { Swap } from '../ui/motion';
import type { Only } from '../utils/readFiles';
import { soundEngine } from '../utils/soundEngine';

/** What stands for a family. */
const FIRST_OF: Record<FormatCategory, string> = { image: 'png', video: 'mp4', audio: 'mp3', document: 'pdf', data: 'json', archive: 'zip', code: 'ts' };

/** The part of the window that is left to the words, so that nothing blue lies behind them. */
const ROOM = 248;

interface EmptyProps {
  conv: Converter;
  /** What is being dragged over the window, as far as the system says. */
  dragged: FormatCategory | 'unknown' | null;
  onAdd: (only?: Only) => void;
  onPaste: () => void;
}

export function Empty({ conv, dragged, onAdd, onPaste }: EmptyProps) {
  const { formats, totalFormats } = conv.capabilities!;
  const [looked, setLooked] = useState<FormatCategory | null>(null);
  const away = useRef(0);
  useEffect(() => () => window.clearTimeout(away.current), []);
  const inputs = useMemo(() => Object.fromEntries(CATEGORIES.map((c) => [c, formats.filter((f) => f.category === c && f.canInput)])) as Record<FormatCategory, typeof formats>, [formats]);
  const wanted = conv.preferredTargetOverride;

  const family = dragged ? (dragged === 'unknown' ? null : dragged) : looked;
  useAccent(family);
  const form = family && { format: FIRST_OF[family], category: family };

  /** The butterfly comes back a moment after the pointer has gone, not between two names. */
  const look = (category: FormatCategory | null) => {
    window.clearTimeout(away.current);
    if (category) {
      if (category !== looked) soundEngine.playClick(480 + CATEGORIES.indexOf(category) * 42);
      setLooked(category);
    } else away.current = window.setTimeout(() => setLooked(null), 260);
  };

  const headline = dragged ? tr('松手就加进来', 'Let go to add them') : wanted ? tr(`放进来变成 ${labelOf(wanted)}`, `Drop to make ${labelOf(wanted)}`) : tr('把文件放进来', 'Drop files here');
  const labels = family ? inputs[family].slice(0, 7).map((f) => f.label) : [];

  return (
    <section data-land="start" tabIndex={-1} className="near dark relative h-full outline-none">
      <StageSlot id="start" near={{ margin: 'foot', room: ROOM }} colour={form} reaching={dragged !== null} className="absolute inset-0 -top-[60px]" />

      <div className="pointer-events-none absolute inset-x-0 bottom-0 px-[clamp(28px,4.4vw,64px)] pb-7">
        <div className="flex items-center justify-between gap-6">
          <div className="rise min-w-0" style={{ '--d': 5 } as React.CSSProperties}>
            <h1 className="whitespace-nowrap text-[clamp(28px,2.7vw,38px)] font-bold leading-[1.25] tracking-[-0.01em]">
              <Swap id={headline}>{headline}</Swap>
            </h1>
            <Swap id={family ?? 'all'} block className="mt-1.5 min-h-[24px] text-[14px] text-soft">
              {family
                ? tr(`${labels.join('、')}${inputs[family].length > labels.length ? ` 等 ${inputs[family].length} 种` : ''}`, `${labels.join(', ')}${inputs[family].length > labels.length ? ` and ${inputs[family].length - labels.length} more` : ''}`)
                : tr(`${totalFormats} 种格式互相转换，文件不离开这台电脑。`, `${totalFormats} formats, converted into each other on this computer.`)}
            </Swap>
          </div>
          <div className="rise pointer-events-auto flex shrink-0 items-center gap-3" style={{ '--d': 7 } as React.CSSProperties}>
            {wanted && (
              <button type="button" className="btn btn-quiet h-12 rounded-full px-5 text-soft" onClick={() => conv.setPreferredTargetOverride(null)}>
                <X size={14} weight="bold" />
                {tr(`不指定 ${labelOf(wanted)}`, `Any format`)}
              </button>
            )}
            <button type="button" className="btn btn-raised h-12 rounded-full px-[30px]" onClick={onPaste}>
              {tr('粘贴文字', 'Paste text')}
            </button>
            <button type="button" className="btn btn-white h-12 rounded-full px-9 text-[15px]" disabled={conv.uploading} onClick={() => onAdd()}>
              <Swap id={String(conv.uploading)}>{conv.uploading ? tr('正在读取', 'Reading') : tr('选择文件', 'Choose files')}</Swap>
            </button>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between gap-6">
          <ul className="pointer-events-auto -ml-3 flex" onPointerLeave={() => look(null)}>
            {CATEGORIES.map((c, i) => (
              <li key={c} className="rise" style={{ '--d': 8 + i } as React.CSSProperties}>
                <button
                  type="button"
                  title={tr(`选择${categoryName(c)}`, `Choose ${categoryName(c).toLowerCase()}`)}
                  onPointerEnter={(e) => e.pointerType === 'mouse' && look(c)}
                  onFocus={(e) => e.currentTarget.matches(':focus-visible') && look(c)}
                  onBlur={() => look(null)}
                  onClick={() => onAdd({ label: categoryName(c), ext: inputs[c][0]?.ext ?? '', aliases: inputs[c].flatMap((f) => [f.ext, ...(f.aliases ?? [])]).slice(1) })}
                  className={`btn h-10 gap-2.5 rounded-full px-3 font-medium ${family === c ? 'text-ink' : 'text-soft'}`}
                >
                  <FormIcon format={FIRST_OF[c]} category={c} size={18} className={`transition-[scale,rotate] duration-300 ease-out ${family === c ? 'rotate-[30deg] scale-[1.35]' : ''}`} />
                  {categoryName(c)}
                </button>
              </li>
            ))}
          </ul>
          <p className="rise hidden shrink-0 text-soft min-[1060px]:block" style={{ '--d': 15 } as React.CSSProperties}>
            {tr('也可以直接拖到翅膀上', 'Or drop them right on the wing')}
          </p>
        </div>
      </div>
    </section>
  );
}
