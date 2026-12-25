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

/** Letters and digits are about half as wide as Chinese characters. */
const widthOf = (text: string) => Array.from(text).reduce((sum, c) => sum + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.56), 0);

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
  const size = `clamp(44px, min(${Math.min(9.4, 62 / widthOf(headline))}vw, 15.5vh), 168px)`;
  const labels = family ? inputs[family].slice(0, 7).map((f) => f.label) : [];

  return (
    <section className="flex h-full flex-col items-center px-6 pb-5">
      <StageSlot id="start" from={form ?? undefined} reaching={dragged !== null} className="w-full min-h-0 flex-1" />

      {/* Lies below the scales, so the wings reach over the letters */}
      <h1 className="relative -z-10 -mt-[4.6vh] whitespace-nowrap text-center font-black leading-[1.1] tracking-[-0.045em]" style={{ fontSize: size }}>
        <Swap id={headline} className="justify-items-center">
          {headline}
        </Swap>
      </h1>

      <div className="rise relative z-10 mt-[1.6vh] flex flex-col items-center text-center" style={{ '--d': 3 } as React.CSSProperties}>
        <Swap id={family ?? 'all'} block className="flex min-h-[26px] w-[min(720px,90vw)] justify-center text-[16px] text-soft">
          {family
            ? tr(`${labels.join('、')}${inputs[family].length > labels.length ? ` 等 ${inputs[family].length} 种` : ''}`, `${labels.join(', ')}${inputs[family].length > labels.length ? ` and ${inputs[family].length - labels.length} more` : ''}`)
            : tr(`${totalFormats} 种格式互相转换，文件不离开这台电脑。`, `${totalFormats} formats, converted into each other on this computer.`)}
        </Swap>
        <div className="mt-[2.2vh] flex items-center justify-center gap-2">
          <button type="button" className="btn btn-main h-[52px] rounded-full px-8 text-[16px]" disabled={conv.uploading} onClick={() => onAdd()}>
            <Swap id={String(conv.uploading)}>{conv.uploading ? tr('正在读取', 'Reading') : tr('选择文件', 'Choose files')}</Swap>
          </button>
          <button type="button" className="btn btn-raised h-[52px] rounded-full px-6 text-[15px]" onClick={onPaste}>
            {tr('粘贴文字', 'Paste text')}
          </button>
          {wanted ? (
            <button type="button" className="btn btn-quiet h-[52px] rounded-full px-5 text-soft" onClick={() => conv.setPreferredTargetOverride(null)}>
              <X size={14} weight="bold" />
              {tr(`不指定 ${labelOf(wanted)}`, `Any format`)}
            </button>
          ) : (
            <button type="button" className="btn btn-quiet h-[52px] rounded-full px-5 font-medium text-soft" onClick={() => void conv.loadBatchDemo()}>
              {tr('用示例试试', 'Try the samples')}
            </button>
          )}
        </div>
      </div>

      <ul className="relative z-10 mt-[3vh] flex justify-center" onPointerLeave={() => look(null)}>
        {CATEGORIES.map((c, i) => (
          <li key={c} className="rise from-below" style={{ '--d': 5 + i } as React.CSSProperties}>
            <button
              type="button"
              title={tr(`选择${categoryName(c)}`, `Choose ${categoryName(c).toLowerCase()}`)}
              onPointerEnter={(e) => e.pointerType === 'mouse' && look(c)}
              onFocus={(e) => e.currentTarget.matches(':focus-visible') && look(c)}
              onBlur={() => look(null)}
              onClick={() => onAdd({ label: categoryName(c), ext: inputs[c][0]?.ext ?? '', aliases: inputs[c].flatMap((f) => [f.ext, ...(f.aliases ?? [])]).slice(1) })}
              className="group flex w-[clamp(84px,8.4vw,122px)] flex-col items-center gap-1.5 rounded-2xl py-2 active:scale-[0.96]"
              style={{ transition: 'scale 160ms var(--ease-out)' }}
            >
              <span className="transition-[scale,translate] duration-300 ease-out group-hover:-translate-y-1 group-hover:scale-[1.16] group-focus-visible:-translate-y-1 group-focus-visible:scale-[1.16]">
                <FormIcon format={FIRST_OF[c]} category={c} size={30} />
              </span>
              <span className={`text-[13px] font-medium transition-colors duration-200 ${family === c ? 'text-hue-ink' : 'text-soft'}`}>{categoryName(c)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
