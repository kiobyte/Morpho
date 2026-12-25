import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from '@phosphor-icons/react';
import type { FormatCategory } from '../../shared/types';
import type { Converter } from '../hooks/useConverter';
import { FormStage } from '../form/FormStage';
import { formatOf, labelOf } from '../form/formats';
import { tr } from '../i18n/lang';
import { useSize } from '../ui/useSize';

/** One of each family, and some that people know. */
const TOYS = ['png', 'pdf', 'mp3', 'mp4', 'json', 'zip', 'webp', 'docx', 'flac', 'gif', 'xlsx', 'ts'];
const FIRST_OF: Record<FormatCategory, string> = { image: 'png', video: 'mp4', audio: 'mp3', document: 'pdf', data: 'json', archive: 'zip', code: 'ts' };

interface EmptyProps {
  conv: Converter;
  /** What is being dragged over the window, as far as the system says. */
  dragged: FormatCategory | 'unknown' | null;
  onAdd: () => void;
  onPaste: () => void;
}

export function Empty({ conv, dragged, onAdd, onPaste }: EmptyProps) {
  const area = useRef<HTMLDivElement>(null);
  const { width, height } = useSize(area);
  const [toy, setToy] = useState(0);
  const [turned, setTurned] = useState(false);
  const toys = useMemo(() => TOYS.filter((id) => formatOf(id)), []);
  const wanted = conv.preferredTargetOverride;

  // The form that was pressed becomes the next one, scale by scale
  const from = toys[toy % toys.length];
  const next = toys[(toy + 1) % toys.length];
  useEffect(() => {
    if (!turned) return;
    const t = window.setTimeout(() => {
      setToy((n) => n + 1);
      setTurned(false);
    }, 2100);
    return () => window.clearTimeout(t);
  }, [turned]);

  const shown = dragged && dragged !== 'unknown' ? FIRST_OF[dragged] : turned ? next : from;
  const of = (id: string) => ({ format: id, category: formatOf(id)!.category });
  const size = Math.round(Math.min(width * 1.25, height * 1.28, 1000));

  return (
    <section className="mx-3 mb-3 flex h-[calc(100%-12px)] overflow-hidden rounded-[28px] bg-sheet">
      <div className="relative z-10 flex w-[min(44%,520px)] shrink-0 flex-col justify-center pl-[clamp(36px,5vw,88px)]">
        <h1 className="text-[clamp(36px,4.2vw,60px)] font-black leading-[1.12] tracking-[-0.02em]">
          {dragged ? tr('松手就加进来', 'Let go to add them') : wanted ? tr(`要变成 ${labelOf(wanted)} 的文件，放进来`, `Drop files to make them ${labelOf(wanted)}`) : tr('把文件放进来', 'Drop files here')}
        </h1>
        <p className="mt-4 max-w-[30ch] text-[16px] text-soft">
          {tr(
            `图片、视频、音频、文档、表格和压缩包，${conv.capabilities!.totalFormats} 种格式在这台电脑上互相转换。`,
            `Pictures, video, audio, documents, tables and archives: ${conv.capabilities!.totalFormats} formats, converted on this computer.`
          )}
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-main h-12 rounded-full px-7 text-[15px]" disabled={conv.uploading} onClick={onAdd}>
            {conv.uploading ? tr('正在读取', 'Reading') : tr('选择文件', 'Choose files')}
          </button>
          <button type="button" className="btn btn-plain h-12 rounded-full px-5" onClick={onPaste}>
            {tr('粘贴文字', 'Paste text')}
          </button>
        </div>
        <div className="mt-3 flex items-center gap-1 text-soft">
          {wanted ? (
            <button type="button" className="btn btn-quiet -ml-3 text-soft" onClick={() => conv.setPreferredTargetOverride(null)}>
              <X size={14} weight="bold" />
              {tr(`不指定 ${labelOf(wanted)}`, `Any format instead of ${labelOf(wanted)}`)}
            </button>
          ) : (
            <button type="button" className="btn btn-quiet -ml-3 font-medium text-soft" onClick={() => void conv.loadBatchDemo()}>
              {tr('没有现成的？用示例文件试试', 'Nothing at hand? Try the samples')}
            </button>
          )}
        </div>
      </div>
      <div ref={area} className="relative min-w-0 flex-1">
        {width > 0 && (
          <FormStage
            id={`toy ${toy}`}
            from={dragged && dragged !== 'unknown' ? of(shown) : of(from)}
            to={of(shown)}
            progress={turned && !dragged ? 1 : 0}
            reaching={dragged !== null}
            size={size}
            onPoke={() => setTurned(true)}
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
          />
        )}
        <p className="name pointer-events-none absolute bottom-5 right-8 text-[22px] text-soft" style={{ fontStretch: '125%' }}>
          {labelOf(shown)}
        </p>
      </div>
    </section>
  );
}
