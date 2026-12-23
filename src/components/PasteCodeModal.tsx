import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { X } from '@phosphor-icons/react';
import type { Lang } from '../i18n/strings';

interface PasteCodeModalProps {
  open: boolean;
  lang: Lang;
  onClose: () => void;
  onSubmit: (content: string, filename?: string, formatHint?: string) => Promise<void>;
}

const SNIPPETS: Array<{ label: string; ext: string; code: string }> = [
  {
    label: 'JSON',
    ext: 'json',
    code: JSON.stringify(
      {
        project: 'Morpho',
        engine: 'local-desktop',
        workers: [
          { id: 'img', tool: 'Sharp', concurrency: 4 },
          { id: 'media', tool: 'FFmpeg', concurrency: 2 },
        ],
      },
      null,
      2
    ),
  },
  {
    label: 'YAML',
    ext: 'yaml',
    code: `app: morpho-desktop\nmode: local-first\nfeatures:\n  - native-fs\n  - split-diff\n  - chained-pipeline\n`,
  },
  {
    label: 'CSV',
    ext: 'csv',
    code: `tool,category,speed_ms,local_only\nSharp,Image,42,true\nFFmpeg,Media,260,true\nSheetJS,Data,12,true\n`,
  },
  {
    label: 'Markdown',
    ext: 'md',
    code: `# Morpho 技术文档\n\n将任意 **Markdown** 本地渲染为排版精良的 **PDF** 或 **DOCX**。\n\n- 100% 本地离线\n- 完整中文字体支持\n`,
  },
];

export function PasteCodeModal({ open, lang, onClose, onSubmit }: PasteCodeModalProps) {
  const [content, setContent] = useState('');
  const [filename, setFilename] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(content, filename.trim() || undefined);
      setContent('');
      setFilename('');
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]">
      <div className="absolute inset-0" onClick={onClose} />
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.14 }}
        className="relative z-10 w-full max-w-xl rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h2 className="text-[14.5px] font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '从剪贴板或代码新建输入' : 'Create Input from Text / Code'}
            </h2>
            <p className="mt-0.5 text-[11.5px] text-[var(--ink-3)]">
              {lang === 'zh'
                ? '自动识别 JSON / YAML / TOML / XML / CSV / Markdown / HTML / SVG / SRT / Base64'
                : 'Auto-detects JSON, YAML, TOML, XML, CSV, Markdown, HTML, SVG, SRT, Base64'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="desk-ghost flex h-7 w-7 items-center justify-center rounded-md cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[var(--ink-3)] mr-1">
            {lang === 'zh' ? '快捷示例：' : 'Examples:'}
          </span>
          {SNIPPETS.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => {
                setContent(s.code);
                setFilename(`snippet.${s.ext}`);
              }}
              className="desk-btn font-mono-tech rounded px-2 py-0.5 text-[11px] text-[var(--ink-2)] cursor-pointer"
            >
              {s.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-3.5 space-y-3">
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '文件名（可选）' : 'Filename (optional)'}
            </label>
            <input
              type="text"
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              placeholder="config.yaml / notes.md / data.csv"
              className="desk-input font-mono-tech h-8 w-full rounded-md px-2.5 text-[12px]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '文本或源码' : 'Content'}
            </label>
            <textarea
              rows={9}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={lang === 'zh' ? '在此粘贴内容...' : 'Paste raw text or code...'}
              className="desk-input font-mono-tech w-full resize-none rounded-md p-2.5 text-[12px] leading-relaxed"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="desk-btn h-8 rounded-md px-3.5 text-[12px] font-medium cursor-pointer"
            >
              {lang === 'zh' ? '取消' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={!content.trim() || submitting}
              className="desk-btn-primary h-8 rounded-md px-4 text-[12px] font-medium cursor-pointer"
            >
              {submitting ? '...' : lang === 'zh' ? '载入工作台' : 'Add to Workbench'}
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}
