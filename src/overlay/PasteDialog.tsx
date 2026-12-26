import { useState } from 'react';
import { tr } from '../i18n/lang';
import { isComposing } from '../ui/controls';
import { Dialog } from '../ui/layers';

interface PasteDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (content: string, filename?: string) => Promise<void>;
}

const EXAMPLES: Array<[string, string, () => string]> = [
  ['JSON', 'json', () => `{\n  "name": "Mutabo",\n  "tags": ["blue", "wing"],\n  "size": { "width": 1920, "height": 1080 }\n}\n`],
  ['YAML', 'yaml', () => `name: Mutabo\ntags:\n  - blue\n  - wing\nsize:\n  width: 1920\n  height: 1080\n`],
  ['CSV', 'csv', () => tr(`品名,数量,单价\n铅笔,12,1.5\n笔记本,3,8\n`, `item,count,price\npencil,12,1.5\nnotebook,3,8\n`)],
  ['Markdown', 'md', () => tr(`# 会议记录\n\n- 时间：周三下午\n- 结论：**按原计划进行**\n`, `# Meeting notes\n\n- When: Wednesday afternoon\n- Outcome: **as planned**\n`)],
];

export function PasteDialog({ open, onClose, onSubmit }: PasteDialogProps) {
  const [content, setContent] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!content.trim() || busy) return;
    setBusy(true);
    await onSubmit(content, name.trim() || undefined);
    setBusy(false);
    setContent('');
    setName('');
    onClose();
  };

  return (
    <Dialog open={open} title={tr('粘贴文字或代码', 'Paste text or code')} width={620} onClose={onClose}>
      <textarea
        autoFocus
        rows={11}
        spellCheck={false}
        aria-label={tr('内容', 'Content')}
        className="field resize-none font-mono text-[13px] leading-relaxed"
        value={content}
        placeholder={tr('JSON、CSV、Markdown、HTML、字幕、Base64 都行，格式会自动认出来', 'JSON, CSV, Markdown, HTML, subtitles or Base64. The format is recognised by itself')}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || isComposing(e)) return;
          e.stopPropagation();
          void submit();
        }}
      />
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {EXAMPLES.map(([label, ext, code]) => (
          <button
            key={ext}
            type="button"
            className="chip"
            onClick={() => {
              setContent(code());
              setName(`${tr('示例', 'example')}.${ext}`);
            }}
          >
            {tr(`${label} 示例`, `${label} example`)}
          </button>
        ))}
      </div>
      <div className="mt-6 flex items-center gap-2">
        <input
          className="field flex-1"
          aria-label={tr('文件名', 'File name')}
          value={name}
          placeholder={tr('文件名，可以不填', 'File name, if you like')}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && void submit()}
        />
        <button type="button" className="btn btn-main px-6" disabled={!content.trim() || busy} onClick={() => void submit()}>
          {tr('加入列表', 'Add to the list')}
        </button>
      </div>
    </Dialog>
  );
}
