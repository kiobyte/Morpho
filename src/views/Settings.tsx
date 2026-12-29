import { useEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { ArrowSquareOut, CheckCircle, DownloadSimple, FolderOpen, Lightning, Trash, UploadSimple, Warning } from '@phosphor-icons/react';
import type { InstallableTool, QuickConvertSettings, QuickHoldMode, SoughtTool, UserPreset } from '../../shared/types';
import { summarizePresetOptions } from '../../shared/presets';
import type { Converter } from '../hooks/useConverter';
import type { PresetStore } from '../hooks/usePresets';
import type { ThemeMode } from '../hooks/useTheme';
import { FormIcon } from '../form/FormIcon';
import { StageSlot } from '../form/StageCanvas';
import { categoryOf } from '../form/formats';
import { getLang, plural, said, tr, type Lang } from '../i18n/lang';
import { Wheel } from '../overlay/Wheel';
import { Choice, IconButton, Setting, SwitchLine, Toggle } from '../ui/controls';
import { InstallTool } from '../ui/InstallTool';
import { Confirm, useEscape } from '../ui/layers';
import { SETTLE } from '../ui/motion';
import { reasonOf } from '../utils/reason';
import { soundEngine } from '../utils/soundEngine';
import { isTakenByOthers } from '../../shared/shortcuts';
import { BackgroundSwitches } from './BackgroundSwitches';
import { NamingChoice, SaveChoice } from './Saving';

interface SettingsProps {
  conv: Converter;
  presets: PresetStore;
  lang: Lang;
  onLang: (lang: Lang) => void;
  theme: ThemeMode;
  onTheme: (theme: ThemeMode) => void;
  sound: boolean;
  onSound: (on: boolean) => void;
  quick: QuickConvertSettings;
  onQuick: (patch: Partial<QuickConvertSettings>) => Promise<void>;
}

type Part = 'saving' | 'quick' | 'presets' | 'looks' | 'background' | 'tools' | 'about';

export function Settings(props: SettingsProps) {
  const desktop = Boolean(window.mutaboDesktop);
  const [part, setPart] = useState<Part>('saving');
  const parts: Array<[Part, string, ReactNode]> = [
    ['saving', tr('保存和命名', 'Saving and naming'), <Saving key="saving" conv={props.conv} />],
    ['quick', tr('快转盘', 'Quick wheel'), <Quick key="quick" {...props} />],
    ['presets', tr('预设', 'Presets'), <Presets key="presets" {...props} />],
    ['looks', tr('外观、语言和声音', 'Look, language, sound'), <Looks key="looks" {...props} />],
    ...(desktop ? [['background', tr('后台和右键菜单', 'Background and menu'), <Background key="background" />] as [Part, string, ReactNode]] : []),
    ['tools', tr('转换用的组件', 'Components'), <Tools key="tools" conv={props.conv} />],
    ['about', tr('关于', 'About'), <About key="about" conv={props.conv} />],
  ];
  const shown = parts.find(([id]) => id === part)!;
  return (
    <div className="flex h-full gap-3 px-3 pb-3">
      <nav aria-label={tr('设置', 'Settings')} className="panel rise from-left relative z-10 w-[264px] shrink-0 self-start p-2">
        <div className="flex h-[50px] items-center pl-3">
          <h1 className="heading">{tr('设置', 'Settings')}</h1>
        </div>
        {parts.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={id === part ? 'page' : undefined}
            onClick={() => {
              soundEngine.playClick(560);
              setPart(id);
            }}
            className={`relative block w-full rounded-[14px] px-3 py-2.5 text-left font-medium -outline-offset-2 transition-colors ${id === part ? 'text-ink' : 'text-soft hover:text-ink'}`}
          >
            {id === part && <motion.span layoutId="settings-part" className="absolute inset-0 rounded-[14px] bg-well" transition={SETTLE} />}
            <span className="relative">{label}</span>
          </button>
        ))}
      </nav>
      {part === 'about' ? (
        <section aria-label={shown[1]} className="min-w-0 flex-1">
          {shown[2]}
        </section>
      ) : (
        <section aria-label={shown[1]} className="panel rise from-below relative z-10 min-w-0 flex-1 overflow-y-auto" style={{ '--d': 1 } as React.CSSProperties}>
          <div key={part} className="bloom mx-auto max-w-[640px] px-8 pb-14 pt-9">
            <h2 className="title mb-7">{shown[1]}</h2>
            {shown[2]}
          </div>
        </section>
      )}
    </div>
  );
}

function Block({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-9">
      <h3 className="heading">{title}</h3>
      {hint && <p className="text-soft">{hint}</p>}
      <div className="mt-3">{children}</div>
    </div>
  );
}

function Saving({ conv }: { conv: Converter }) {
  const [confirmPrivacy, setConfirmPrivacy] = useState(false);
  return (
    <>
      {window.mutaboDesktop && (
        <Block title={tr('转好的文件放在哪', 'Where results go')} hint={tr('粘贴进来的内容没有原位置，会放进 Mutabo 文件夹。', 'Pasted content has no place of its own and goes to the Mutabo folder.')}>
          <div className="-mx-2.5">
            <SaveChoice conv={conv} />
          </div>
          <button type="button" className="btn btn-plain mt-3" onClick={() => void conv.openOutputDirectory()}>
            <FolderOpen size={16} />
            {tr('打开 Mutabo 文件夹', 'Open the Mutabo folder')}
          </button>
        </Block>
      )}
      <Block
        title={tr('转换记录与隐私', 'Conversion history and privacy')}
        hint={tr('最多保留 1000 条。最近 100 条默认可保存原文和结果摘要，各 3000 字。解锁过的文件和衍生结果不留摘要。', 'Up to 1000 entries. The latest 100 can keep 3000 characters each of input and output text. Unlocked files and their results are excluded from previews.')}
      >
        <div className="space-y-4">
          <SwitchLine
            label={tr('仅保存文件信息', 'File information only')}
            hint={tr('保留名称、位置、格式、大小和用时等信息，移除已有文字摘要和警告详情。', 'Keep details such as names, paths, formats, sizes and times. Remove saved previews and warning details.')}
            disabled={conv.historyUnreadable}
            checked={conv.metadataOnly}
            onChange={(value) => value && conv.history.length ? setConfirmPrivacy(true) : conv.setMetadataOnly(value)}
          />
          <SwitchLine
            label={tr('本次不记录', 'Pause history for this session')}
            hint={tr('开启期间完成的转换、合并、快转和流水线不加入记录。重启后恢复。已保存的文件和监控文件夹记录不受影响。', 'Skip conversions, merges, quick actions and pipelines completed while paused. Recording resumes on restart. Saved files and watch folder records are unaffected.')}
            checked={conv.historyPaused}
            onChange={conv.setHistoryPaused}
          />
        </div>
        <Confirm
          open={confirmPrivacy}
          title={tr('移除记录中的摘要？', 'Remove saved previews?')}
          text={tr('已有摘要和警告详情将从记录中永久移除。原文件和转换结果不会改动。', 'This permanently removes previews and warning details from history. Original files and results stay intact.')}
          action={tr('仅保存文件信息', 'Keep file information only')}
          onConfirm={() => conv.setMetadataOnly(true)}
          onClose={() => setConfirmPrivacy(false)}
        />
      </Block>
      <Block title={tr('转好的文件叫什么', 'What results are called')} hint={tr('已经有同名文件时会自动加编号，不会覆盖。', 'If the name is taken a number is added. Nothing is overwritten.')}>
        <div className="-mx-2.5">
          <NamingChoice conv={conv} />
        </div>
      </Block>
    </>
  );
}

const SHORTCUTS = ['Alt+Q', 'Alt+M', 'Ctrl+Shift+M', 'Alt+E'];

/** The way Electron writes a key combination, or null if this cannot be one. */
function shortcutOf(e: KeyboardEvent): string | null {
  const held = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
  // By place on the keyboard: with Alt held some layouts type another letter
  const key = /^(Key|Digit)(.)$/.exec(e.code)?.[2] ?? (/^F([1-9]|1[0-2])$/.test(e.code) ? e.code : e.code === 'Space' ? 'Space' : null);
  return held.length > 0 && key ? [...held, key].join('+') : null;
}

function Quick({ quick, onQuick }: SettingsProps) {
  const desktop = window.mutaboDesktop;
  const [recording, setRecording] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => setRefused(null), [recording]);
  useEscape(recording, () => setRecording(false));
  const latest = useRef(onQuick);
  latest.current = onQuick;
  useEffect(() => {
    if (!recording) return;
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      const shortcut = shortcutOf(e);
      if (!shortcut) return;
      if (isTakenByOthers(shortcut)) return setRefused(shortcut);
      setRecording(false);
      soundEngine.playSnap();
      void latest.current({ shortcut });
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [recording]);

  const own = !SHORTCUTS.includes(quick.shortcut);
  const modes: Record<QuickHoldMode, [string, string]> = {
    smart: [tr('都可以', 'Either way'), tr('按住时显示，松开就收起；轻按一下会留在屏幕上，再按一下、按 Esc 或点别处就收起。', 'Shows while you hold the keys. A short press leaves it open until you press again, hit Esc or click elsewhere.')],
    hold: [tr('按住才显示', 'Only while held'), tr('松开就收起。已经开始的转换会做完。', 'Closes when you let go. A conversion that has begun is finished.')],
    toggle: [tr('按一下打开', 'Press to open'), tr('再按一下、按 Esc 或点别处就收起。', 'Press again, hit Esc or click elsewhere to close.')],
  };

  return (
    <>
      <div className="mb-8 flex items-center gap-6">
        <div className="min-w-0 flex-1">
          <p className="text-[17px] leading-relaxed">
            {tr('在文件夹里选中文件，按住 ', 'Select files in a folder, hold ')}
            <kbd className="text-[15px]">{quick.shortcut}</kbd>
            {tr('，朝想要的格式点一下。结果就放在旁边，不用打开 Mutabo。', ' and click towards the format you want. The result appears next to them without opening Mutabo.')}
          </p>
          {desktop ? (
            <button type="button" className="btn btn-plain mt-4" onClick={() => void desktop.testQuickOverlay()}>
              {tr('试一下真的', 'Try the real one')}
            </button>
          ) : (
            <p className="mt-3 text-soft">{tr('要用 Windows 桌面版。右边这个可以先玩玩。', 'Needs the Windows app. The one on the right is for trying.')}</p>
          )}
        </div>
        <WheelDemo />
      </div>
      <div className="space-y-7">
        <SwitchLine
          label={tr('开启快转盘', 'Quick wheel on')}
          hint={
            desktop && quick.enabled && !quick.registered ? (
              <span className="flex items-center gap-1.5 text-warn">
                <Warning size={15} weight="fill" />
                {tr(`${quick.shortcut} 被别的程序占用了，换一个快捷键`, `Another program uses ${quick.shortcut}. Choose a different one`)}
              </span>
            ) : tr('开启后会注册全局快捷键。按下时会读取前台程序、所选文件及位置，检查快捷键与 Esc 状态，并将快捷键交还给 Office。', 'Registers a global shortcut. When pressed, it reads the active app, selected files and positions, checks the shortcut and Esc, and passes the shortcut back to Office.')
          }
          disabled={!desktop}
          checked={Boolean(desktop) && quick.enabled}
          onChange={(enabled) => void onQuick({ enabled })}
        />
        <Setting label={tr('快捷键', 'Shortcut')} hint={
            refused ? (
              <span className="text-warn">
                {tr(`${refused} 是 Windows 和别的软件常用的，用了会影响它们。换一个，比如 Alt 加一个字母。`, `Windows and other programs need ${refused}. Choose another one, such as Alt with a letter.`)}
              </span>
            ) : recording ? (
              tr('现在按下你想要的组合键，比如 Alt 加一个字母。按 Esc 取消。', 'Press the keys you want, such as Alt with a letter. Esc cancels.')
            ) : (
              tr('在 Word、Excel 这些 Office 软件里，这个快捷键仍然归它们用。', 'In Word, Excel and the rest of Office the shortcut stays theirs.')
            )
          }>
          <div className="flex flex-wrap items-center gap-1.5">
            <Choice label={tr('快捷键', 'Shortcut')} value={recording ? undefined : quick.shortcut} disabled={!desktop} options={SHORTCUTS.map((value) => ({ value: value as string | undefined, label: value }))} onChange={(shortcut) => void onQuick({ shortcut })} />
            <Toggle label={recording ? tr('请按键', 'Press keys') : own ? quick.shortcut : tr('自己定', 'Your own')} on={recording || own} disabled={!desktop} onChange={() => setRecording(!recording)} />
          </div>
        </Setting>
        <Setting label={tr('怎么打开', 'How it opens')} hint={modes[quick.holdMode][1]}>
          <Choice
            label={tr('怎么打开', 'How it opens')}
            value={quick.holdMode}
            disabled={!desktop}
            options={(Object.keys(modes) as QuickHoldMode[]).map((value) => ({ value, label: modes[value][0] }))}
            onChange={(holdMode) => void onQuick({ holdMode })}
          />
        </Setting>
      </div>
    </>
  );
}

/** The wheel itself, to play with. */
function WheelDemo() {
  const [picked, setPicked] = useState<string | null>(null);
  const ids = ['webp', 'jpg', 'avif', 'pdf', 'ico', 'gif'];
  return (
    <Wheel
      hole={53}
      outer={134}
      source={{ format: picked ?? 'png', category: categoryOf(picked ?? 'png'), label: picked ? (ids.includes(picked) ? picked.toUpperCase() : 'PNG') : 'PNG' }}
      choices={ids.map((id) => ({ id, format: id, category: categoryOf(id), label: id.toUpperCase() }))}
      onPick={(id) => {
        soundEngine.playSnap();
        setPicked(id);
      }}
    />
  );
}

function Presets({ presets, quick }: SettingsProps) {
  const file = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const [leaving, setLeaving] = useState<UserPreset | null>(null);
  const list = presets.presets;

  const read = async (chosen: File) => {
    try {
      const data = JSON.parse(await chosen.text());
      const found = Array.isArray(data) ? data : data?.presets;
      if (!Array.isArray(found)) throw new Error(tr('这不是 Mutabo 的预设文件', 'This is not a file of Mutabo presets'));
      const count = await presets.importPresets(found);
      setMessage({ text: tr(`导入了 ${count} 个预设`, `${plural(count, 'preset')} imported`) });
    } catch (err) {
      setMessage({ text: err instanceof SyntaxError ? tr('这个文件不是有效的 JSON', 'This file is not valid JSON') : said(reasonOf(err, String(err))), bad: true });
    }
  };
  const write = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ presets: list }, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `mutabo-presets-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <p className="mb-5 max-w-[60ch] text-soft">
        {list.length > 0
          ? tr(`点亮闪电，预设就会出现在 ${quick.shortcut} 快转盘上。`, `With the lightning on, a preset is also on the quick wheel (${quick.shortcut}).`)
          : tr('在转换页把参数调好，点“预设”起个名字，就会存在这里，下次一点就能用。', 'Set things up on the Convert page, choose "Presets" and give them a name. They are kept here, one click away.')}
      </p>
      <ul className="-mx-2.5 mb-5">
        {list.map((p) => (
          <li key={p.id} className="flex items-center gap-3 rounded-[14px] px-2.5 py-2 transition-colors hover:bg-well">
            <FormIcon format={p.targetFormat} category={categoryOf(p.targetFormat)} size={36} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{p.name}</p>
              <p className="truncate text-[13px] text-soft">{summarizePresetOptions(p, getLang())}</p>
            </div>
            <IconButton
              label={p.pinToQuickOverlay ? tr('从快转盘上拿掉', 'Take off the quick wheel') : tr('放到快转盘上', 'Put on the quick wheel')}
              aria-pressed={p.pinToQuickOverlay}
              className={p.pinToQuickOverlay ? 'text-hue-ink!' : ''}
              onClick={() => void presets.updatePreset(p.id, { pinToQuickOverlay: !p.pinToQuickOverlay }).catch((err) => setMessage({ text: said(reasonOf(err, String(err))), bad: true }))}
            >
              <Lightning size={18} weight={p.pinToQuickOverlay ? 'fill' : 'regular'} />
            </IconButton>
            <IconButton label={tr(`删除「${p.name}」`, `Delete "${p.name}"`)} onClick={() => setLeaving(p)}>
              <Trash size={18} />
            </IconButton>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <button type="button" className="btn btn-plain" onClick={() => file.current!.click()}>
          <UploadSimple size={16} />
          {tr('从文件导入', 'Import from a file')}
        </button>
        {list.length > 0 && (
          <button type="button" className="btn btn-plain" onClick={write}>
            <DownloadSimple size={16} />
            {tr('导出全部', 'Export all')}
          </button>
        )}
        <p role="status" className={`ml-2 ${message?.bad ? 'text-bad' : 'text-good'}`}>
          {message?.text}
        </p>
      </div>
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          e.target.value = '';
          if (chosen) void read(chosen);
        }}
      />
      <Confirm
        open={leaving !== null}
        title={tr(`删除「${leaving?.name}」？`, `Delete "${leaving?.name}"?`)}
        text={tr('用到它的监控规则会停下来，等你重新选格式。', 'Watch rules that use it stop until you choose a format for them.')}
        action={tr('删除预设', 'Delete preset')}
        onConfirm={() => void presets.deletePreset(leaving!.id)}
        onClose={() => setLeaving(null)}
      />
    </>
  );
}

function Looks({ theme, onTheme, lang, onLang, sound, onSound }: SettingsProps) {
  return (
    <div className="space-y-8">
      <Setting label={tr('外观', 'Look')}>
        <div role="radiogroup" aria-label={tr('外观', 'Look')} className="grid grid-cols-2 gap-3">
          {(['light', 'dark'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={theme === mode}
              onClick={() => {
                soundEngine.playClick(580);
                onTheme(mode);
              }}
              className={`rounded-[20px] border-[2.5px] p-1.5 text-left transition-colors ${theme === mode ? 'border-hue' : 'border-line hover:border-edge'}`}
            >
              {/* The real colours of the other theme */}
              <span className={`${mode === 'dark' ? 'dark' : 'light'} flex h-28 items-end gap-2 rounded-[14px] bg-ground p-3 pb-0`}>
                <span className="flex h-full flex-1 items-center justify-center gap-3 rounded-t-xl bg-sheet">
                  <FormIcon format="png" category="image" size={38} />
                  <FormIcon format="mp3" category="audio" size={38} />
                  <FormIcon format="pdf" category="document" size={38} />
                </span>
              </span>
              <span className="block px-2 pb-1 pt-2 font-medium">{mode === 'light' ? tr('浅色', 'Light') : tr('深色', 'Dark')}</span>
            </button>
          ))}
        </div>
      </Setting>
      <Setting label={tr('语言', 'Language')}>
        <Choice
          label={tr('语言', 'Language')}
          value={lang}
          options={[
            { value: 'zh', label: '简体中文' },
            { value: 'en', label: 'English' },
          ]}
          onChange={onLang}
        />
      </Setting>
      <SwitchLine label={tr('声音', 'Sound')} hint={tr('点按和转换完成时轻轻响一下', 'A quiet sound when you press something and when a file is done')} checked={sound} onChange={onSound} />
    </div>
  );
}

function Background() {
  return <BackgroundSwitches menu />;
}

const LANGUAGES: Array<[RegExp, string, string]> = [
  [/^(zh.*(hant|tw|hk)|chi_tra)/i, '繁体中文', 'Traditional Chinese'],
  [/^(zh|chi_)/i, '简体中文', 'Simplified Chinese'],
  [/^en/i, '英文', 'English'],
  [/^(ja|jpn)/i, '日文', 'Japanese'],
  [/^(ko|kor)/i, '韩文', 'Korean'],
  [/^(fr|fra)/i, '法文', 'French'],
  [/^(de|deu)/i, '德文', 'German'],
  [/^(es|spa)/i, '西班牙文', 'Spanish'],
  [/^(ru|rus)/i, '俄文', 'Russian'],
];

export function Tools({ conv }: { conv: Pick<Converter, 'capabilities' | 'refreshCapabilities'> }) {
  const caps = conv.capabilities!;
  const looking = (tool: SoughtTool) => Boolean(caps.looking?.includes(tool));
  const source = (s?: string) =>
    s === 'managed' ? tr('Mutabo 下载的', 'downloaded by Mutabo') : s === 'bundled' ? tr('随 Mutabo 安装的', 'came with Mutabo') : s === 'system' ? tr('电脑上原有的', 'already on this computer') : '';
  const version = /version\s+(\S+?)(-|\s|$)/i.exec(caps.ffmpegVersion ?? '')?.[1];
  const languages = [...new Set((caps.ocrLanguages ?? []).filter((l) => l !== 'osd').map((l) => LANGUAGES.find(([re]) => re.test(l))).map((l, i) => (l ? tr(l[1], l[2]) : caps.ocrLanguages![i])))];
  const readsChinese = (caps.ocrLanguages ?? []).some((l) => /^(zh|chi_)/i.test(l));
  const gpu = (caps.hwEncoders ?? []).map((h) => h.label).join(tr('、', ', '));
  const list: Array<{ name: string; use: string; ok: boolean; looking?: boolean; detail: string; warn?: string; install?: InstallableTool; optional?: boolean }> = [
    {
      name: version ? `FFmpeg ${version}` : 'FFmpeg',
      use: tr('视频、音频、动图', 'Video, audio, animation'),
      ok: caps.ffmpegAvailable,
      looking: looking('ffmpeg'),
      detail: [source(caps.ffmpegSource), gpu && tr(`用 ${gpu} 加速`, `sped up by ${gpu}`)].filter(Boolean).join(tr('，', ', ')),
      install: 'ffmpeg',
    },
    {
      name: '7-Zip',
      use: tr('打开 7Z、RAR，做 7Z', 'Opens 7Z and RAR, makes 7Z'),
      ok: Boolean(caps.sevenZipAvailable),
      looking: looking('7zip'),
      detail: source(caps.sevenZipSource),
      install: '7zip',
    },
    {
      name: tr('网页和文档排版', 'Page layout'),
      use: tr('把文档、网页、表格变成 PDF', 'Turns documents, pages and tables into PDF'),
      ok: caps.chromePdfAvailable,
      detail: tr('可以用', 'Ready'),
    },
    {
      name: tr('文字识别', 'Text recognition'),
      use: tr('认出图片和扫描件里的字', 'Reads text in pictures and scans'),
      ok: Boolean(caps.ocrAvailable),
      looking: looking('ocr'),
      detail: tr(`能认${languages.join('、')}`, `Reads ${languages.join(', ')}`),
      warn: caps.ocrNativeIssue ? said(caps.ocrNativeIssue) : caps.ocrAvailable && !readsChinese ? tr('没有中文识别包，图里的中文认不出来。在 Windows 设置的“语言”里添加中文就有了。', 'No Chinese recognition. Add Chinese under Language in the Windows settings.') : undefined,
    },
    {
      name: 'LibreOffice',
      use: tr('打开 PPTX、DOC、ODT', 'Opens PPTX, DOC and ODT'),
      ok: Boolean(caps.libreOfficeAvailable),
      looking: looking('libreoffice'),
      detail: caps.libreOfficeVersion ?? tr('可以用', 'Ready'),
      optional: true,
    },
  ];
  return (
    <>
      <p className="mb-5 max-w-[60ch] text-soft">{tr('图片、PDF、数据和 ZIP 不需要别的东西，一直可以用。下面这些看电脑上有没有。', 'Pictures, PDF, data and ZIP need nothing else. The rest depends on what this computer has.')}</p>
      <ul className="divide-y divide-line">
        {list.map((t) => (
          <li key={t.name} className="py-4">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{t.name}</p>
                <p className="text-soft">{t.use}</p>
                {t.ok && t.detail && <p className="copyable text-[13px] text-soft">{t.detail}</p>}
                {t.warn && <p className="mt-1 text-[13px] text-warn">{t.warn}</p>}
                {t.looking && <p className="text-[13px] text-soft">{tr('正在看这台电脑上有没有', 'Looking for it on this computer')}</p>}
                {!t.ok && !t.looking && !t.install && !t.warn && (
                  <p className="mt-1 text-[13px] text-warn">
                    {t.optional
                      ? tr('没有装。需要这些格式的话，装上 LibreOffice 再打开 Mutabo 就行。', 'Not installed. If you need these formats, install LibreOffice and open Mutabo again.')
                      : tr('这台电脑上没有', 'Not on this computer')}
                  </p>
                )}
              </div>
              {t.ok ? (
                <div className="flex max-w-64 shrink-0 flex-col items-end text-right">
                  <CheckCircle size={22} weight="fill" className="text-good" aria-label={tr('可以用', 'Ready')} />
                  {t.install && caps.updates?.[t.install] && (
                    <div className="mt-2">
                      <InstallTool tool={t.install} update={caps.updates[t.install]} onDone={conv.refreshCapabilities} />
                    </div>
                  )}
                </div>
              ) : (
                t.install &&
                !t.looking && (
                  <div className="max-w-64 shrink-0 text-right">
                    <InstallTool tool={t.install} onDone={conv.refreshCapabilities} />
                  </div>
                )
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function About({ conv }: { conv: Converter }) {
  const desktop = window.mutaboDesktop;
  const [app, setApp] = useState<{ appVersion: string; fromStore: boolean }>();
  useEffect(() => {
    void desktop?.getInfo().then(setApp);
  }, [desktop]);
  const open = (page: string) => void (desktop ? desktop.openProjectPage(page) : window.open(`https://github.com/kiobyte/Mutabo/${page}`, '_blank', 'noopener'));
  const links: Array<[page: string, label: string]> = [['issues', tr('反馈问题和建议', 'Send feedback')]];
  if (!app?.fromStore) links.push(['releases', tr('看看有没有新版本', 'Look for a new version')]);
  links.push(['blob/main/PRIVACY.md', tr('隐私政策', 'Privacy policy')]);
  const caps = conv.capabilities!;
  return (
    <div className="flex h-full flex-col items-center pb-6 text-center">
      <StageSlot id="start" className="min-h-0 w-full flex-1" />
      <p className="name relative -z-10 -mt-[3vh] text-[clamp(56px,8.6vw,132px)] leading-none" style={{ fontStretch: '125%', fontWeight: 900 }}>
        Mutabo
      </p>
      {app && (
        <p className="copyable relative z-10 mt-3 text-soft">
          {tr(`版本 ${app.appVersion}`, `Version ${app.appVersion}`)}
          {app.fromStore && tr('，由微软商店自动更新', ', kept up to date by the Microsoft Store')}
        </p>
      )}
      <div className="rise relative z-10 mt-5 max-w-[60ch] space-y-3" style={{ '--d': 2 } as React.CSSProperties}>
        <p>
          {tr(
            `Mutabo 是拉丁语，意思是“我会改变”。翅膀来自大蓝闪蝶：它没有蓝色素，颜色来自鳞片的结构。同一份内容，换个结构就是另一种样子，这里有 ${caps.totalFormats} 种。`,
            `Mutabo is Latin for "I will change". The wing is that of a blue morpho butterfly. It holds no blue pigment: the colour comes from the structure of the scales. The same content in another structure looks like something else, here in ${caps.totalFormats} ways.`
          )}
        </p>
        <p className="text-soft">{tr('文件只在这台电脑上处理，不会上传。以 MIT 许可证开源。', 'Files are worked on here and never uploaded. Open source under the MIT licence.')}</p>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          {links.map(([page, label]) => (
            <button key={page} type="button" className="btn btn-raised rounded-full" title={tr('在浏览器里打开 GitHub', 'Opens GitHub in your browser')} onClick={() => open(page)}>
              {label}
              <ArrowSquareOut size={15} className="text-soft" />
            </button>
          ))}
          {desktop && (
            <button type="button" className="btn btn-raised rounded-full" onClick={() => void desktop.openLicences()}>
              {tr('第三方软件的许可证', 'Third-party licences')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
