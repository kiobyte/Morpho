import { useMemo, useRef, useState } from 'react';
import { ArrowRight, FolderOpen, MagnifyingGlass } from '@phosphor-icons/react';
import type { EngineCapabilities, FormatCategory, FormatDefinition } from '../../shared/types';
import type { Lang } from '../i18n/strings';
import { CATEGORY_LABELS } from '../i18n/strings';
import { FORMAT_SHORT_TAG } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';

interface FormatDirectoryViewProps {
  capabilities: EngineCapabilities;
  lang: Lang;
  onPickFilesForRoute: (src: FormatDefinition, targetId: string) => Promise<boolean>;
  onDropFilesForRoute: (sourceId: string, targetId: string, files: FileList) => void;
  onSelectRoutePreset: (sourceId: string, targetId: string) => void;
}

const CATEGORIES: Array<FormatCategory | 'all'> = [
  'all',
  'image',
  'video',
  'audio',
  'document',
  'data',
  'archive',
  'code',
];

/**
 * Clean, spacious 2-pane Format Encyclopedia.
 * Pick any source format on the left -> inspect every single genuinely convertible target on the right.
 */
export function FormatDirectoryView({
  capabilities,
  lang,
  onPickFilesForRoute,
  onDropFilesForRoute,
  onSelectRoutePreset,
}: FormatDirectoryViewProps) {
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const [cat, setCat] = useState<FormatCategory | 'all'>('all');
  const [search, setSearch] = useState('');
  const [selectedSrcId, setSelectedSrcId] = useState('pdf');
  const [selectedTgtId, setSelectedTgtId] = useState('docx');

  const formatById = useMemo(
    () => Object.fromEntries(capabilities.formats.map((f) => [f.id, f])),
    [capabilities.formats]
  );

  const inputFormats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return capabilities.formats.filter((f) => {
      if (!f.canInput) return false;
      if (cat !== 'all' && f.category !== cat) return false;
      if (!q) return true;
      return (
        f.id.includes(q) ||
        f.label.toLowerCase().includes(q) ||
        f.descriptionZh.toLowerCase().includes(q) ||
        f.descriptionEn.toLowerCase().includes(q)
      );
    });
  }, [capabilities.formats, cat, search]);

  const activeSrc = formatById[selectedSrcId] ?? inputFormats[0] ?? capabilities.formats[0];
  const validTargets = useMemo(
    () =>
      (capabilities.conversionMap[activeSrc.id] || [])
        .map((id) => formatById[id])
        .filter((f): f is FormatDefinition => Boolean(f)),
    [activeSrc.id, capabilities.conversionMap, formatById]
  );

  const activeTgt = validTargets.find((t) => t.id === selectedTgtId) ?? validTargets[0];

  const groupedInputs = useMemo(() => {
    const order: FormatCategory[] = ['image', 'video', 'audio', 'document', 'data', 'archive', 'code'];
    return order
      .map((category) => ({
        category,
        title: CATEGORY_LABELS[category]?.[lang] ?? category,
        items: inputFormats.filter((f) => f.category === category),
      }))
      .filter((g) => g.items.length > 0);
  }, [inputFormats, lang]);

  const groupedTargets = useMemo(() => {
    if (activeSrc.id === 'pdf' || activeSrc.id === 'html') {
      return [
        { key: 'doc', title: lang === 'zh' ? '文档与文本格式' : 'Documents & Text', items: validTargets.filter((f) => f.category === 'document' || f.category === 'data') },
        { key: 'img', title: lang === 'zh' ? '渲染为高清图片' : 'Render as Images', items: validTargets.filter((f) => f.category === 'image') },
      ].filter((g) => g.items.length > 0);
    }
    if (activeSrc.category === 'video') {
      const animIds = new Set(['gif', 'webp', 'apng']);
      return [
        { key: 'vid', title: lang === 'zh' ? '视频格式' : 'Video Formats', items: validTargets.filter((f) => f.category === 'video' && !animIds.has(f.id)) },
        { key: 'anim', title: lang === 'zh' ? '动态图像' : 'Animated Images', items: validTargets.filter((f) => animIds.has(f.id)) },
        { key: 'aud', title: lang === 'zh' ? '提取音频轨' : 'Extract Audio', items: validTargets.filter((f) => f.category === 'audio') },
        { key: 'img', title: lang === 'zh' ? '提取画面帧' : 'Extract Frame', items: validTargets.filter((f) => f.category === 'image' && !animIds.has(f.id)) },
      ].filter((g) => g.items.length > 0);
    }
    if (activeSrc.category === 'image') {
      const devIds = new Set(['ascii', 'base64', 'datauri', 'hash']);
      return [
        { key: 'img', title: lang === 'zh' ? '图像格式' : 'Image Formats', items: validTargets.filter((f) => f.category === 'image') },
        { key: 'other', title: lang === 'zh' ? '文档与视频封装' : 'Documents & Video', items: validTargets.filter((f) => f.category === 'document' || f.category === 'video') },
        { key: 'dev', title: lang === 'zh' ? '开发者编码' : 'Developer Encoding', items: validTargets.filter((f) => devIds.has(f.id)) },
      ].filter((g) => g.items.length > 0);
    }
    if (activeSrc.category === 'data') {
      const codeIds = new Set(['sql', 'ts']);
      return [
        { key: 'data', title: lang === 'zh' ? '数据与表格格式' : 'Data & Spreadsheets', items: validTargets.filter((f) => f.category === 'data') },
        { key: 'doc', title: lang === 'zh' ? '文档导出' : 'Document Export', items: validTargets.filter((f) => f.category === 'document') },
        { key: 'code', title: lang === 'zh' ? '代码生成' : 'Code Generation', items: validTargets.filter((f) => codeIds.has(f.id)) },
      ].filter((g) => g.items.length > 0);
    }
    return [{ key: 'all', title: '', items: validTargets }];
  }, [activeSrc.category, activeSrc.id, lang, validTargets]);

  const routeEngineLabel = useMemo(() => {
    if (!activeTgt) return activeSrc.engine;
    if (activeSrc.id === 'pdf' && activeTgt.category === 'image') return 'PDFium WASM + Sharp';
    if (activeSrc.id === 'pdf' && activeTgt.id === 'docx') return 'PDFium WASM + docx';
    return activeTgt.engine;
  }, [activeSrc.engine, activeSrc.id, activeTgt]);

  const handleOpenForRoute = async () => {
    if (!activeTgt) return;
    soundEngine.playClick(580);
    const ok = await onPickFilesForRoute(activeSrc, activeTgt.id);
    if (!ok) fallbackInputRef.current?.click();
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <input
        ref={fallbackInputRef}
        type="file"
        multiple
        accept={`.${activeSrc.ext}${activeSrc.aliases ? ',' + activeSrc.aliases.map((a) => `.${a}`).join(',') : ''}`}
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length && activeTgt) {
            onDropFilesForRoute(activeSrc.id, activeTgt.id, e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Top Spacious Header + Filter Bar */}
      <div className="shrink-0 border-b border-[var(--border)] px-7 py-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-[22px] font-bold tracking-tight text-[var(--ink)]">
              {lang === 'zh' ? '支持格式查询' : 'Supported Formats'}
            </h1>
            <p className="mt-0.5 text-[13.5px] text-[var(--ink-2)]">
              {lang === 'zh'
                ? `共支持 ${capabilities.totalFormats} 种格式与 ${capabilities.totalPaths} 条真实本地转换路径，不支持的跨类组合绝不出现。`
                : `${capabilities.totalFormats} formats and ${capabilities.totalPaths} strictly verified local conversion routes.`}
            </p>
          </div>

          <div className="relative w-64">
            <MagnifyingGlass
              size={16}
              className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[var(--ink-3)]"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={lang === 'zh' ? '搜索源格式（如 PDF、MP4）...' : 'Search format...'}
              className="desk-input h-10 w-full rounded-full pr-4 pl-10 text-[13.5px]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORIES.map((c) => {
            const active = cat === c;
            const label = c === 'all' ? (lang === 'zh' ? '全部格式' : 'All') : CATEGORY_LABELS[c]?.[lang] ?? c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => {
                  soundEngine.playClick(540);
                  setCat(c);
                  const first = capabilities.formats.find((f) => f.canInput && (c === 'all' || f.category === c));
                  if (first) setSelectedSrcId(first.id);
                }}
                className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--cta-bg)] text-[var(--cta-ink)]'
                    : 'bg-[var(--bg-surface)] text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Spacious 2-Pane Split */}
      <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-[var(--border)] overflow-hidden">
        {/* Left: Source Formats */}
        <div className="col-span-5 overflow-y-auto px-6 py-5 space-y-5">
          {groupedInputs.map((group) => (
            <div key={group.category} className="space-y-2.5">
              <div className="flex items-center justify-between text-[12.5px] font-semibold text-[var(--ink-3)]">
                <span>{group.title}</span>
                <span className="font-mono-tech">{group.items.length}</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {group.items.map((src) => {
                  const active = src.id === activeSrc.id;
                  const count = (capabilities.conversionMap[src.id] || []).length;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      onClick={() => {
                        soundEngine.playClick(560);
                        setSelectedSrcId(src.id);
                        const next = capabilities.conversionMap[src.id] || [];
                        if (next[0]) setSelectedTgtId(next[0]);
                      }}
                      className={`flex flex-col items-start rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                          : 'border-[var(--border)] bg-[var(--bg-panel)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <span
                        className={`font-mono-tech text-[13.5px] font-semibold leading-tight ${
                          active ? 'text-[var(--accent)]' : 'text-[var(--ink)]'
                        }`}
                      >
                        {src.label}
                      </span>
                      <span className="mt-1 text-[11.5px] text-[var(--ink-3)]">
                        {lang === 'zh' ? `可转 ${count} 种` : `${count} outputs`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Right: Exact Valid Targets & Direct Launch */}
        <div className="col-span-7 flex min-h-0 flex-col overflow-y-auto bg-[var(--bg-panel)]/55 px-7 py-6 space-y-6">
          <div className="desk-card rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="font-mono-tech rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-[16px] font-bold text-[var(--ink)]">
                  {activeSrc.label}
                </span>
                <ArrowRight size={18} className="text-[var(--ink-3)]" />
                {activeTgt && (
                  <span className="font-mono-tech rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-1.5 text-[16px] font-bold text-[var(--accent)]">
                    {activeTgt.label}
                  </span>
                )}
              </div>
              <span className="font-mono-tech text-[12px] text-[var(--ink-3)]">
                {routeEngineLabel}
              </span>
            </div>

            <p className="text-[14px] text-[var(--ink-2)]">
              {activeTgt
                ? lang === 'zh'
                  ? activeTgt.descriptionZh
                  : activeTgt.descriptionEn
                : lang === 'zh'
                  ? activeSrc.descriptionZh
                  : activeSrc.descriptionEn}
            </p>

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={handleOpenForRoute}
                className="desk-btn-accent flex h-10 items-center gap-2 rounded-full px-5 text-[14px] font-medium cursor-pointer"
              >
                <FolderOpen size={17} />
                <span>
                  {lang === 'zh'
                    ? `选择 ${activeSrc.label} 转为 ${activeTgt?.label}`
                    : `Convert ${activeSrc.label} to ${activeTgt?.label}`}
                </span>
              </button>

              {activeTgt && (
                <button
                  type="button"
                  onClick={() => onSelectRoutePreset(activeSrc.id, activeTgt.id)}
                  className="desk-btn flex h-10 items-center rounded-full px-4 text-[13.5px] font-medium cursor-pointer"
                >
                  {lang === 'zh' ? '设为默认目标并返回' : 'Set target & return'}
                </button>
              )}
            </div>
          </div>

          <div className="space-y-4">
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">
              {lang === 'zh'
                ? `${activeSrc.label} 全部可转换格式（共 ${validTargets.length} 种）`
                : `All ${validTargets.length} valid targets for ${activeSrc.label}`}
            </h2>
            {groupedTargets.map((group) => (
              <div key={group.key} className="space-y-2">
                {groupedTargets.length > 1 && group.title && (
                  <p className="text-[12px] font-medium text-[var(--ink-3)]">{group.title}</p>
                )}
                <div className="grid grid-cols-3 gap-2.5">
                  {group.items.map((tgt) => {
                    const active = activeTgt?.id === tgt.id;
                    const tag = FORMAT_SHORT_TAG[tgt.id]?.[lang] ?? tgt.ext.toUpperCase();
                    return (
                      <button
                        key={tgt.id}
                        type="button"
                        onClick={() => {
                          soundEngine.playClick(600);
                          setSelectedTgtId(tgt.id);
                        }}
                        className={`flex flex-col items-start rounded-xl border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                            : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <span
                          className={`font-mono-tech text-[13.5px] font-semibold truncate w-full ${
                            active ? 'text-[var(--accent)]' : 'text-[var(--ink)]'
                          }`}
                        >
                          {tgt.label}
                        </span>
                        <span className="mt-0.5 text-[11.5px] text-[var(--ink-3)] truncate w-full">{tag}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
