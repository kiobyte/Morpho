import { useEffect, useRef, useState } from 'react';
import { pictureTooLarge } from '../../shared/preview';
import type { FormatDefinition, UploadedFileItem } from '../../shared/types';
import { makeDefaultOptions } from './useConverter';

/** What the engine can judge without converting everything. */
const POSSIBLE = ['jpg', 'png', 'webp', 'avif'];
/** While a setting is being dragged, nobody waits for a number. */
const PAUSE = 240;

/** About how large the file becomes in the chosen format and in the ones next to it, in bytes. */
export function useEstimates(item: UploadedFileItem, formats: FormatDefinition[]): Record<string, number> {
  const known = useRef(new Map<string, number>());
  const [, renew] = useState(0);
  const at = formats.findIndex((f) => f.id === item.targetFormat);
  const near = item.category === 'image' && !pictureTooLarge(item.size, item.metadata) ? [at, at + 1, at - 1].map((i) => formats[i]?.id).filter((id) => POSSIBLE.includes(id)) : [];
  const wanted = near.map((format) => {
    const options = format === item.targetFormat ? item.options : makeDefaultOptions(format, item.sourceFormat);
    return { format, options, key: `${item.id} ${format} ${JSON.stringify(options)}` };
  });

  const asked = wanted.map(({ key }) => key).join('\n');
  const latest = useRef(wanted);
  latest.current = wanted;
  useEffect(() => {
    if (!asked) return;
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      // One after the other: the chosen one comes first
      for (const { format, options, key } of latest.current) {
        if (known.current.has(key)) continue;
        try {
          const res = await fetch(`/api/estimate/${item.id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targets: [format], options }),
            signal: stop.signal,
          });
          const { sizes } = (await res.json()) as { sizes?: Record<string, number> };
          known.current.set(key, sizes?.[format] ?? 0);
          renew((n) => n + 1);
        } catch {
          return; // asked for something else in the meantime
        }
      }
    }, PAUSE);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [asked, item.id]);

  return Object.fromEntries(wanted.map(({ format, key }) => [format, known.current.get(key) ?? 0]).filter(([, size]) => size));
}
