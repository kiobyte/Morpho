import { useMemo, useRef } from 'react';

export interface Pane {
  title: string;
  text: string;
}

/** Side by side, and scrolled together. */
export function CodePanes({ panes }: { panes: Pane[] }) {
  const boxes = useRef<Array<HTMLDivElement | null>>([]);
  const leader = useRef<HTMLDivElement | null>(null);
  const follow = (from: HTMLDivElement) => {
    if (leader.current !== from) return;
    const share = from.scrollTop / Math.max(1, from.scrollHeight - from.clientHeight);
    for (const other of boxes.current) {
      if (other && other !== from) other.scrollTop = share * (other.scrollHeight - other.clientHeight);
    }
  };
  return (
    <div className="grid h-full auto-cols-fr grid-flow-col gap-3">
      {panes.map((pane, i) => (
        <section key={i} aria-label={pane.title} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[20px] bg-well">
          <h3 className="heading shrink-0 px-4 pb-1.5 pt-3">{pane.title}</h3>
          <div
            ref={(el) => void (boxes.current[i] = el)}
            tabIndex={0}
            className="copyable min-h-0 flex-1 overflow-auto px-4 pb-4 font-mono text-[12.5px] leading-[1.65]"
            onPointerEnter={(e) => (leader.current = e.currentTarget)}
            onFocus={(e) => (leader.current = e.currentTarget)}
            onScroll={(e) => follow(e.currentTarget)}
          >
            <Code text={pane.text} />
          </div>
        </section>
      ))}
    </div>
  );
}

const COMMENT = /^\s*(#|\/\/|--)/;
const PAIR = /^(\s*(?:- )?)("?[\w.@-]+"?)(\s*[:=]\s*)(.*)$/;
const LITERAL = /^(true|false|null|-?\d+(\.\d+)?),?$/i;

function Code({ text }: { text: string }) {
  const lines = useMemo(() => text.replace(/\n$/, '').split(/\r?\n/), [text]);
  return (
    <ol className="w-max min-w-full">
      {lines.map((line, i) => (
        <li key={i} className="flex gap-4">
          <span aria-hidden="true" className="w-7 shrink-0 select-none text-right text-edge">
            {i + 1}
          </span>
          <span className="whitespace-pre">{paint(line)}</span>
        </li>
      ))}
    </ol>
  );
}

function paint(line: string) {
  if (COMMENT.test(line)) return <span className="text-soft">{line}</span>;
  const pair = PAIR.exec(line);
  if (!pair) return line || ' ';
  const [, indent, key, sign, value] = pair;
  return (
    <>
      {indent}
      <span className="text-blue-ink">{key}</span>
      <span className="text-soft">{sign}</span>
      <span className={LITERAL.test(value.trim()) ? 'text-good' : ''}>{value}</span>
    </>
  );
}
