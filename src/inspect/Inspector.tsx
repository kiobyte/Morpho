import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { ArrowClockwise, Check, Copy, DownloadSimple, File, Folder, FolderOpen, Warning, X } from '@phosphor-icons/react';
import { audioBitratesFor, fitAudioBitrate, fitSampleRate, hasChannelChoice } from '../../shared/mediaLimits';
import type { ConversionOptions, ConversionResult, FileMetadata, UploadedFileItem } from '../../shared/types';
import type { Converter } from '../hooks/useConverter';
import { FormIcon } from '../form/FormIcon';
import { labelOf } from '../form/formats';
import { calm, stage } from '../form/stage';
import { plural, said, tr } from '../i18n/lang';
import { Choice, IconButton, Ruler, Setting, SwitchLine } from '../ui/controls';
import { giveFocusBack, keepFocusInside, useEscape } from '../ui/layers';
import { Digits, SETTLE, Swap } from '../ui/motion';
import { describeChange, formatBytes, formatDuration, seconds } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';
import { CodePanes } from './CodePanes';
import { CompareAudio } from './CompareAudio';
import { CompareImages } from './CompareImages';
import { Pages } from './Pages';

interface InspectorProps {
  item: UploadedFileItem | null;
  conv: Converter;
  /** Still in the list, so its settings can be changed and tried at once. */
  live: boolean;
  /** Opened over the wing, and as dark as that. */
  near?: boolean;
  onClose: () => void;
  onGoConvert: () => void;
}

type Done = UploadedFileItem & { result: ConversionResult };

/** What the browser can draw by itself. */
const DRAWN = ['png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico', 'apng'];
/** Anything else (HEIC, TIFF) is drawn by the program. */
const visible = (format: string, previewUrl: string) => (DRAWN.includes(format) ? previewUrl : `${previewUrl.replace('/api/preview/', '/api/picture/')}?full=1`);
const SOUNDS = ['mp3', 'wav', 'flac', 'ogg', 'opus', 'aac', 'm4a'];
const FILMS = ['mp4', 'webm', 'mov', 'mkv', 'm4v'];

/** Below the title bar, which stays in reach. */
const TOP = 60;

interface Iris {
  folded: string;
  open: string;
}

/** A circle around the form. In shares of the window, so that it still covers everything after a change of size. */
function irisAt(at: { x: number; y: number } | null): Iris {
  const x = at ? at.x / window.innerWidth : 0.5;
  const y = at ? (at.y - TOP) / (window.innerHeight - TOP) : 0.5;
  const circle = (radius: number) => `circle(${radius.toFixed(1)}% at ${(x * 100).toFixed(1)}% ${(y * 100).toFixed(1)}%)`;
  const open = circle(142 * Math.max(x, 1 - x, y, 1 - y));
  return { folded: calm() ? open : circle(0), open };
}

const IRIS: Variants = {
  folded: (iris: Iris) => ({ clipPath: iris.folded, transition: { duration: 0.28, ease: [0.4, 0, 0.5, 1] } }),
  open: (iris: Iris) => ({ clipPath: iris.open, transition: { duration: 0.48, ease: [0.3, 0.7, 0.2, 1] } }),
};

export function Inspector({ item, conv, live, near, onClose, onGoConvert }: InspectorProps) {
  const done = item?.result ? (item as Done) : null;
  useEscape(done !== null, onClose);
  const box = useRef<HTMLDivElement>(null);
  const shown = done !== null;
  useEffect(() => {
    if (!shown) return;
    const before = document.activeElement as HTMLElement | null;
    const layer = box.current;
    layer?.focus({ preventScroll: true });
    return () => {
      stage.cover(false);
      giveFocusBack(before, layer);
    };
  }, [shown]);
  // It unfolds out of the form, and folds up into it again
  const iris = useRef<Iris>(null);
  iris.current = shown ? (iris.current ?? irisAt(stage.where())) : null;

  return createPortal(
    <AnimatePresence>
      {done && (
        <motion.div
          ref={box}
          key="inspector"
          role="dialog"
          aria-modal="true"
          aria-label={done.result.outputName}
          tabIndex={-1}
          onKeyDown={keepFocusInside}
          custom={iris.current}
          variants={IRIS}
          initial="folded"
          animate="open"
          exit="folded"
          onAnimationComplete={(name) => stage.cover(name === 'open')}
          style={{ top: TOP }}
          className={`fixed inset-x-0 bottom-0 z-30 flex gap-3 px-3 pb-3 outline-none ${near ? 'near dark bg-[#06070d]' : 'bg-ground'}`}
        >
          <Viewer key={done.id} item={done} />
          <Side item={done} conv={conv} live={live} onClose={onClose} onGoConvert={onGoConvert} />
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

function Viewer({ item }: { item: Done }) {
  const { result } = item;
  const [source, setSource] = useState(false);
  const from = labelOf(item.sourceFormat);
  const to = labelOf(result.outputFormat);
  const drawn = result.outputCategory === 'image' || result.outputFormat === 'apng';
  const page = result.outputFormat === 'html';

  let body: ReactNode;
  if (drawn && item.category === 'image' && item.previewUrl) {
    body = <CompareImages before={visible(item.sourceFormat, item.previewUrl)} after={visible(result.outputFormat, result.previewUrl)} beforeLabel={tr(`原来的 ${from}`, `Original ${from}`)} afterLabel={tr(`转好的 ${to}`, `New ${to}`)} busy={item.status === 'converting'} />;
  } else if (SOUNDS.includes(result.outputFormat) && item.previewUrl) {
    body = (
      <CompareAudio
        before={{ url: item.previewUrl, format: item.sourceFormat, category: item.category, meta: item.metadata }}
        after={{ url: result.previewUrl, format: result.outputFormat, category: result.outputCategory, meta: result.metadata }}
      />
    );
  } else if (FILMS.includes(result.outputFormat)) {
    body = <video key={result.previewUrl} src={result.previewUrl} controls autoPlay loop className="size-full rounded-[14px] bg-black" />;
  } else if (drawn) {
    body = (
      <div className="checker size-full overflow-hidden rounded-[14px]">
        <img src={visible(result.outputFormat, result.previewUrl)} alt={result.outputName} className="size-full object-contain" />
      </div>
    );
  } else if (result.outputFormat === 'pdf') {
    body = <Pages jobId={result.jobId} name={result.outputName} />;
  } else if (page && !source) {
    body = <iframe title={result.outputName} src={result.previewUrl} sandbox="allow-same-origin" className="size-full rounded-[14px] border-0 bg-white" />;
  } else if (result.archiveEntries?.length) {
    body = (
      <div className="size-full overflow-y-auto rounded-[14px] bg-well p-3">
        <h3 className="heading px-2 pb-1.5 pt-1">{tr(`里面有 ${result.archiveEntries.length} 项`, `${plural(result.archiveEntries.length, 'entry', 'entries')} inside`)}</h3>
        <ul>
          {result.archiveEntries.map((entry) => (
            <li key={entry.name} className="flex items-center gap-2.5 rounded-lg px-2 py-1">
              {entry.isDir ? <Folder size={17} weight="fill" className="shrink-0 text-hue-ink" /> : <File size={17} className="shrink-0 text-soft" />}
              <span className="copyable min-w-0 flex-1 truncate" title={entry.name}>
                {entry.name}
              </span>
              {!entry.isDir && <span className="text-[13px] text-soft">{formatBytes(entry.size)}</span>}
            </li>
          ))}
        </ul>
      </div>
    );
  } else if (result.textPreview) {
    const panes = [{ title: tr(`转好的 ${to}`, `New ${to}`), text: result.textPreview }];
    if (item.textSnippet) panes.unshift({ title: tr(`原来的 ${from}`, `Original ${from}`), text: item.textSnippet });
    body = <CodePanes panes={panes} />;
  } else {
    body = (
      <div className="grid size-full place-content-center justify-items-center gap-4 text-center">
        <FormIcon format={result.outputFormat} category={result.outputCategory} size={180} />
        <p className="max-w-[36ch] text-soft">{tr(`${to} 在这里看不了。文件已经转好，可以用别的程序打开。`, `${to} cannot be shown here. The file is ready to be opened in another program.`)}</p>
      </div>
    );
  }

  return (
    <div className="panel flex min-w-0 flex-1 flex-col rounded-[24px] p-2.5">
      {page && result.textPreview && (
        <div className="shrink-0 pb-3">
          <Choice
            label={tr('怎么看', 'Show as')}
            value={source ? 'source' : 'page'}
            options={[
              { value: 'page', label: tr('网页', 'Page') },
              { value: 'source', label: tr('源码', 'Source') },
            ]}
            onChange={(v) => setSource(v === 'source')}
          />
        </div>
      )}
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}

/** What is known about a file, in the order people ask. */
function facts(meta?: FileMetadata): Record<string, string | undefined> {
  if (!meta) return {};
  return {
    [tr('画面', 'Picture')]: meta.width && meta.height ? `${meta.width}×${meta.height}` : undefined,
    [tr('时长', 'Length')]: formatDuration(meta.duration) || undefined,
    [tr('帧率', 'Frame rate')]: meta.fps ? `${meta.fps} fps` : undefined,
    [tr('画面编码', 'Video codec')]: meta.videoCodec,
    [tr('声音编码', 'Audio codec')]: meta.audioCodec,
    [tr('采样率', 'Sample rate')]: meta.sampleRate ? `${Math.round(meta.sampleRate / 100) / 10} kHz` : undefined,
    [tr('码率', 'Bit rate')]: meta.bitrate ? `${meta.bitrate} kbps` : undefined,
    [tr('页数', 'Pages')]: meta.pages ? String(meta.pages) : undefined,
    [tr('行数', 'Lines')]: meta.lines?.toLocaleString(),
  };
}

function Side({ item, conv, live, onClose, onGoConvert }: { item: Done; conv: Converter; live: boolean; onClose: () => void; onGoConvert: () => void }) {
  const { result } = item;
  const change = describeChange(result.sourceSize, result.outputSize);
  const before = facts(item.metadata);
  const after = facts(result.metadata);
  const rows = Object.keys({ ...before, ...after }).filter((k) => before[k] || after[k]);
  // The areas of the two forms are to each other as the sizes of the files
  const largest = Math.max(result.sourceSize, result.outputSize, 1);
  const across = (size: number) => Math.max(14, Math.sqrt(size / largest) * 92);

  return (
    <aside className="panel rise from-right flex max-h-full w-[304px] shrink-0 flex-col self-start" style={{ '--d': 2 } as React.CSSProperties} aria-label={tr('关于这个结果', 'About this result')}>
      <div className="flex shrink-0 items-start gap-2 pl-5 pr-3 pt-4">
        <div className="min-w-0 flex-1">
          <h2 className="copyable pt-1 text-[17px] font-bold leading-snug [overflow-wrap:anywhere]">{result.outputName}</h2>
          <p className="mt-0.5 text-[13px] text-soft">
            {tr(
              `${labelOf(item.sourceFormat)} 变成 ${labelOf(result.outputFormat)}，用时 ${seconds(result.durationMs)}`,
              `${labelOf(item.sourceFormat)} to ${labelOf(result.outputFormat)} in ${seconds(result.durationMs)}`
            )}
          </p>
        </div>
        <IconButton label={tr('关闭', 'Close')} onClick={onClose}>
          <X size={18} />
        </IconButton>
      </div>
      <div className="edge-fade min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pb-6 pt-4">
        <div>
          <div className="grid grid-cols-2 items-end text-center">
            {([[item.sourceFormat, item.category, result.sourceSize], [result.outputFormat, result.outputCategory, result.outputSize]] as const).map(([format, category, size], i) => (
              <div key={i}>
                <div className="grid h-24 place-items-center">
                  <motion.span className="grid" animate={{ width: across(size), height: across(size) }} transition={{ ...SETTLE, visualDuration: 0.5 }}>
                    <FormIcon format={format} category={category} size={24} className="size-full" />
                  </motion.span>
                </div>
                <p className="mt-1 flex justify-center">
                  <Digits value={formatBytes(size)} className="name text-[17px]" />
                </p>
              </div>
            ))}
          </div>
          {change.text && (
            <p className={`mt-1 text-center font-semibold ${change.smaller ? 'text-good' : 'text-soft'}`}>
              <Swap id={change.text}>{change.text}</Swap>
            </p>
          )}
        </div>

        {result.warnings?.map((w) => (
          <p key={w} className="flex items-start gap-2 text-warn">
            <Warning size={17} weight="fill" className="mt-0.5 shrink-0" />
            {said(w)}
          </p>
        ))}

        {live && (
          <div>
            <Tune item={item} conv={conv} />
            {result.savedPath && <p className="mt-3 text-[13px] text-soft first:hidden">{tr('保存好的文件会跟着更新', 'The saved file changes along')}</p>}
          </div>
        )}

        {rows.length > 0 && (
          <table className="w-full text-[13px]">
            <thead className="sr-only">
              <tr>
                <th />
                <th>{tr('原来', 'Before')}</th>
                <th>{tr('现在', 'After')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((k) => (
                <tr key={k}>
                  <th scope="row" className="py-1 pr-2 text-left font-normal text-soft">
                    {k}
                  </th>
                  {before[k] === after[k] || !before[k] || !after[k] ? (
                    <td colSpan={2} className="py-1 text-right">
                      {after[k] ?? before[k]}
                    </td>
                  ) : (
                    <>
                      <td className="py-1 pr-3 text-right text-soft">{before[k]}</td>
                      <td className="py-1 text-right font-medium">{after[k]}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="space-y-1.5 text-[13px]">
          {result.textPreview && <CopyButton text={result.textPreview} label={tr(`复制 ${labelOf(result.outputFormat)} 内容`, `Copy the ${labelOf(result.outputFormat)}`)} />}
          {result.savedPath && <CopyButton text={result.savedPath} label={tr('复制文件位置', 'Copy the file path')} />}
          {result.commandSummary && <CopyButton text={result.commandSummary} label={tr('复制处理命令', 'Copy the command')} title={`${result.engineUsed}\n${result.commandSummary}`} />}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-line p-3">
        <button type="button" className="btn btn-main h-12 rounded-full text-[15px]" onClick={() => void conv.saveOrDownloadResult(result)}>
          <DownloadSimple size={17} />
          {window.mutaboDesktop ? tr('另存一份', 'Save a copy') : tr('下载', 'Download')}
        </button>
        <div className="flex gap-1">
          {window.mutaboDesktop && result.savedPath && (
            <button type="button" className="btn btn-quiet flex-1 px-2" onClick={() => void conv.revealOutput(result)}>
              <FolderOpen size={17} />
              {tr('打开文件夹', 'Show in folder')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet flex-1 px-2"
            onClick={() => {
              onClose();
              onGoConvert();
              void conv.chainOutputToInput(result.jobId, result.savedPath, result.sensitive);
            }}
          >
            <ArrowClockwise size={17} />
            {tr('接着转换', 'Convert again')}
          </button>
        </div>
      </div>
    </aside>
  );
}

function CopyButton({ text, label, title }: { text: string; label: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={title}
      className="btn btn-plain min-h-8 w-full justify-start px-3 text-[13px] font-medium"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          soundEngine.playSnap();
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      <Swap id={String(copied)} className="gap-[7px]">
        {copied ? <Check size={15} weight="bold" className="text-good" /> : <Copy size={15} />}
        {copied ? tr('复制好了', 'Copied') : label}
      </Swap>
    </button>
  );
}

/** Settings that show their effect next to the original right away. */
function Tune({ item, conv }: { item: Done; conv: Converter }) {
  const { result, options } = item;
  const busy = item.status === 'converting';
  const [quality, setQuality] = useState(options.quality ?? 84);
  useEffect(() => setQuality(options.quality ?? 84), [options.quality]);
  const retry = (patch: Partial<ConversionOptions>, format?: string) => void conv.reconvertWithChanges(item.id, patch, format);
  const format = result.outputFormat;

  if (item.category === 'image' && result.outputCategory === 'image') {
    const hasQuality = ['jpg', 'webp', 'avif'].includes(format) || (format === 'png' && Boolean(options.pngPalette || options.targetSizeKB));
    return (
      <div className="space-y-4">
        <Setting label={tr('换一种试试', 'Try another')} value={busy ? tr('正在转', 'Working') : undefined}>
          <Choice
            label={tr('格式', 'Format')}
            value={format}
            disabled={busy}
            options={['webp', 'avif', 'jpg', 'png'].map((value) => ({ value, label: labelOf(value) }))}
            onChange={(next) => next !== format && retry({ quality }, next)}
          />
        </Setting>
        {hasQuality && <Ruler label={tr('画质', 'Quality')} value={quality} min={10} max={100} marks={[60, 75, 84, 95]} disabled={busy} onChange={setQuality} onRelease={(v) => v !== (options.quality ?? 84) && retry({ quality: v })} />}
      </div>
    );
  }
  if (SOUNDS.includes(format)) {
    const rate = fitSampleRate(format, options.sampleRate);
    const channels = options.channels === 'mono' ? 1 : 2;
    const bitrates = [...audioBitratesFor(format, rate, channels)].reverse();
    return (
      <div className="space-y-4">
        {bitrates.length > 0 && (
          <Setting label={tr('码率', 'Bit rate')} value={busy ? tr('正在转', 'Working') : 'kbps'}>
            <Choice
              label={tr('码率', 'Bit rate')}
              value={fitAudioBitrate(format, options.audioBitrate, rate, channels)}
              disabled={busy}
              options={bitrates.map((value) => ({ value, label: value.replace('k', '') }))}
              onChange={(audioBitrate) => retry({ audioBitrate })}
            />
          </Setting>
        )}
        {hasChannelChoice(format) && (
          <Choice
            label={tr('声道', 'Channels')}
            value={options.channels ?? 'stereo'}
            disabled={busy}
            options={[
              { value: 'stereo', label: tr('立体声', 'Stereo') },
              { value: 'mono', label: tr('单声道', 'Mono') },
            ]}
            onChange={(v) => retry({ channels: v as ConversionOptions['channels'] })}
          />
        )}
        <SwitchLine label={tr('音量拉平', 'Even out the loudness')} disabled={busy} checked={Boolean(options.normalizeAudio)} onChange={(normalizeAudio) => retry({ normalizeAudio })} />
      </div>
    );
  }
  const indents = ['json', 'yaml', 'xml', 'css'].includes(format);
  const minifies = ['json', 'xml', 'css'].includes(format);
  if (result.textPreview && (indents || item.category === 'data')) {
    return (
      <div className="space-y-4">
        {indents && (
          <Setting label={tr('排版', 'Layout')}>
            <Choice
              label={tr('排版', 'Layout')}
              value={options.pretty === false && minifies ? 0 : (options.indent ?? 2)}
              disabled={busy}
              options={[
                { value: 2, label: tr('缩进 2 格', '2 spaces') },
                { value: 4, label: tr('缩进 4 格', '4 spaces') },
                ...(minifies ? [{ value: 0, label: tr('压成一行', 'One line') }] : []),
              ]}
              onChange={(v) => retry(v === 0 ? { pretty: false } : { pretty: true, indent: v as ConversionOptions['indent'] })}
            />
          </Setting>
        )}
        {item.category === 'data' && <SwitchLine label={tr('按名字排序', 'Sort by name')} disabled={busy} checked={Boolean(options.sortKeys)} onChange={(sortKeys) => retry({ sortKeys })} />}
      </div>
    );
  }
  return null;
}
