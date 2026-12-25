import { useEffect, useState } from 'react';
import { tr } from '../i18n/lang';

/** A PDF as its pages, drawn by the program itself: looks the same everywhere and needs no viewer. */
export function Pages({ jobId, name }: { jobId: string; name: string }) {
  const [pages, setPages] = useState<Array<{ width: number; height: number }> | null>(null);
  const [error, setError] = useState(false);
  const [wide, setWide] = useState(false);
  const base = `/api/pages/${encodeURIComponent(jobId)}`;
  useEffect(() => {
    let current = true;
    setPages(null);
    setError(false);
    fetch(base)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((data) => current && setPages(data.pages))
      .catch(() => current && setError(true));
    return () => {
      current = false;
    };
  }, [base]);

  return (
    <div className="size-full overflow-y-auto rounded-[20px] bg-well p-6" tabIndex={0} aria-label={name}>
      {error && <p className="grid h-full place-content-center text-soft">{tr('这份 PDF 在这里打不开', 'This PDF cannot be shown here')}</p>}
      <div className={`mx-auto space-y-5 ${wide ? 'max-w-none' : 'max-w-[620px]'}`}>
        {pages?.map((page, i) => (
          <figure key={i}>
            <button
              type="button"
              className="block w-full overflow-hidden rounded-[4px] bg-white outline-offset-4"
              style={{ aspectRatio: `${page.width} / ${page.height}`, cursor: wide ? 'zoom-out' : 'zoom-in' }}
              aria-label={tr(`第 ${i + 1} 页，点一下${wide ? '缩小' : '放大'}`, `Page ${i + 1}, click to zoom ${wide ? 'out' : 'in'}`)}
              onClick={() => setWide(!wide)}
            >
              <img src={`${base}/${i}?width=${wide ? 2000 : 1240}`} alt="" loading="lazy" className="size-full" />
            </button>
            {pages.length > 1 && (
              <figcaption className="mt-1.5 text-center text-[13px] text-soft">
                {i + 1} / {pages.length}
              </figcaption>
            )}
          </figure>
        ))}
      </div>
    </div>
  );
}
