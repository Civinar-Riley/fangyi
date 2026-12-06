import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronLeft, ChevronRight, Code2, CornerDownLeft, FileSpreadsheet, Filter, Redo2, Replace, Search, Sparkles, Undo2, WrapText, X } from 'lucide-react';
import type { Entry, GlossaryTerm, Project } from '../core/types';
import { conflicts, ORIGIN_LABELS, resolveValue } from '../core/project';
import { COLORS, previewSegments, entryWarnings, validateEntry } from '../core/validation';
import { applicableTerms } from '../services/glossary';
import type { Dictionary } from '../services/dictionary';
import type { TranslationMemory } from '../services/memory';
import { REFERENCE_LABELS, searchReferences } from '../services/referenceSearch';
import { languageName, targetLocaleOf } from '../core/locales';
import { ProofreadDialog } from './ProofreadDialog';
import { ReplaceDialog } from './ReplaceDialog';

/** 一次编辑动作：若干条目各自的改动，整次动作记为撤销历史的一步。 */
export interface EntryEdit { id: string; patch: Partial<Entry> }
export interface EditorHistoryState { canUndo: boolean; canRedo: boolean; undoLabel: string; redoLabel: string }

interface Props {
  project: Project;
  terms: GlossaryTerm[];
  references: { personal?: Dictionary; community?: Dictionary; memory?: TranslationMemory };
  history: EditorHistoryState;
  onEdit(changes: EntryEdit[], label: string, typing?: boolean): void;
  /** 返回这一步涉及的条目，列表据此定位到被还原的条目。 */
  onUndo(): string[];
  onRedo(): string[];
  onTranslate(entries: Entry[]): void;
  onHelp(): void;
  onNotice(message: string): void;
}

const PAGE_SIZE = 40;

export function Editor({ project, terms, references, history, onEdit, onUndo, onRedo, onTranslate, onHelp, onNotice }: Props) {
  const targetLocale = targetLocaleOf(project);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [namespace, setNamespace] = useState('all');
  const [activeId, setActiveId] = useState('');
  const [page, setPage] = useState(0);
  const [referenceQuery, setReferenceQuery] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [proofreadOpen, setProofreadOpen] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLTableRowElement>(null);
  const scrollRequested = useRef(false);
  // Shift 连选的起点：最后一次单独点击的勾选框。
  const anchor = useRef('');
  const [colorOpen, setColorOpen] = useState(false);
  const filtered = useMemo(() => project.entries.filter(entry => {
    const resolved = resolveValue(entry);
    if (namespace !== 'all' && entry.namespace !== namespace) return false;
    if (search && !`${entry.namespace} ${entry.key} ${entry.source} ${resolved.value}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())) return false;
    if (filter === 'missing') return !entry.orphan && resolved.origin === 'missing';
    if (filter === 'issues') return resolved.origin !== 'missing' && (validateEntry(entry, terms, targetLocale).length > 0 || entryWarnings(entry, terms, targetLocale).length > 0) || entry.status === 'error';
    if (filter === 'patchouli') return !!entry.patchouli;
    if (filter === 'ftbQuest') return !!entry.ftbQuest;
    if (filter === 'kubejs') return !!entry.kubejs;
    if (filter === 'conflicts') return conflicts(entry).length > 0;
    if (filter === 'changed') return entry.sourceChanged;
    if (filter === 'orphans') return entry.orphan;
    return true;
  }), [project.entries, search, filter, namespace, terms, targetLocale]);
  useEffect(() => { setPage(0); }, [search, filter, namespace, project.id]);
  useEffect(() => { if (!filtered.some(entry => entry.id === activeId)) setActiveId(filtered[0]?.id || ''); }, [filtered, activeId]);
  // 只在键盘切换、撤销或重做之后把当前行滚入视野，页面初次打开不跳动。
  useEffect(() => {
    if (!scrollRequested.current) return;
    activeRow.current?.scrollIntoView({ block: 'nearest' });
    scrollRequested.current = false;
  }, [activeId, page]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages - 1);
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const active = filtered.find(entry => entry.id === activeId);
  const chosen = filtered.filter(entry => entry.selected);
  const blocking = active ? validateEntry(active, terms, targetLocale) : [];
  const warnings = active ? entryWarnings(active, terms, targetLocale) : [];
  const activeValue = active ? resolveValue(active).value : '';
  const typedReference = !!referenceQuery.trim();
  // 留空时按当前原文查找，结果随当前译文变化；输入关键词后按关键词查找。
  const reference = useMemo(() => active ? searchReferences({
    query: typedReference ? referenceQuery.trim() : active.source.trim(), typed: typedReference, namespace: active.namespace, key: active.key,
    sourceLocale: project.sourceLocale, targetLocale, current: activeValue, personal: references.personal, community: references.community, memory: references.memory, terms,
  }) : { hits: [], total: 0 }, [active?.id, active?.source, active?.namespace, active?.key, activeValue, typedReference, referenceQuery, project.sourceLocale, targetLocale, references, terms]);
  const sourceName = (entry: Entry) => {
    const origin = resolveValue(entry).origin;
    return origin === 'personal-dict' ? entry.personalDictName : origin === 'community-dict' ? entry.communityDictName : undefined;
  };
  const restoreCaret = (start: number, end: number) => requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(start, end); });
  const insertCode = (code: string) => {
    if (!active) return;
    const start = textarea.current?.selectionStart ?? activeValue.length;
    const end = textarea.current?.selectionEnd ?? start;
    const suffix = end > start && code !== 'r' ? '§r' : '';
    onEdit([{ id: active.id, patch: { manual: activeValue.slice(0, start) + `§${code}` + activeValue.slice(start, end) + suffix + activeValue.slice(end), status: 'done', error: undefined, formatEdited: true } }], '插入格式码');
    restoreCaret(start + 2, end + 2);
  };
  /** 在光标处写入文字；有选区时替换选区。 */
  const insertText = (text: string) => {
    if (!active) return;
    const start = textarea.current?.selectionStart ?? activeValue.length;
    const end = textarea.current?.selectionEnd ?? start;
    onEdit([{ id: active.id, patch: { manual: activeValue.slice(0, start) + text + activeValue.slice(end), status: 'done', error: undefined } }], '插入术语');
    restoreCaret(start + text.length, start + text.length);
  };
  const bulkSource = (origin: 'pack' | 'mod') => onEdit(
    chosen.filter(entry => entry[origin] !== undefined).map(entry => ({ id: entry.id, patch: { manual: undefined, preferred: origin, status: 'done', error: undefined } })),
    `采用${origin === 'pack' ? '资源包' : '模组'}译文`,
  );
  const toggle = (entry: Entry, checked: boolean, range: boolean) => {
    const from = range ? filtered.findIndex(item => item.id === anchor.current) : -1;
    const to = range ? filtered.findIndex(item => item.id === entry.id) : -1;
    if (from >= 0 && to >= 0) {
      onEdit(filtered.slice(Math.min(from, to), Math.max(from, to) + 1).filter(item => item.selected !== checked).map(item => ({ id: item.id, patch: { selected: checked } })), checked ? '连选条目' : '连选取消');
      return;
    }
    anchor.current = entry.id;
    onEdit([{ id: entry.id, patch: { selected: checked } }], checked ? '勾选条目' : '取消勾选条目');
  };
  const step = (direction: 'undo' | 'redo') => {
    const [first] = direction === 'undo' ? onUndo() : onRedo();
    if (first && first !== activeId && filtered.some(entry => entry.id === first)) { scrollRequested.current = true; setActiveId(first); }
  };
  const move = (delta: number) => {
    const next = filtered[filtered.findIndex(entry => entry.id === activeId) + delta];
    if (!next) return;
    scrollRequested.current = true;
    setPage(Math.floor(filtered.indexOf(next) / PAGE_SIZE));
    setActiveId(next.id);
  };
  const latest = useRef({ step, move });
  latest.current = { step, move };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = !!target?.closest('input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable="true"]');
      const inTranslation = target?.id === 'translation-value';
      const modal = !!document.querySelector('dialog[open]');
      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === 'z' || key === 'y') {
          // 其他输入框和弹窗保留浏览器自带的撤销；译文框和页面快捷键使用编辑历史。
          if (event.altKey || typing && !inTranslation || modal && !inTranslation) return;
          event.preventDefault();
          latest.current.step(key === 'y' || event.shiftKey ? 'redo' : 'undo');
        } else if (key === 'f' || key === 'h') {
          // 弹窗打开时留给浏览器处理，避免在弹窗背后操作工作台。
          if (modal || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (key === 'f') { searchInput.current?.focus(); searchInput.current?.select(); }
          else setReplaceOpen(true);
        }
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (typing || modal || event.shiftKey || event.altKey) return;
      event.preventDefault();
      latest.current.move(event.key === 'ArrowDown' ? 1 : -1);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  return <section className="editor panel" data-od-id="translation-editor" aria-label="对照编辑器">
    <div className="editor-toolbar"><div className="editor-title"><h2>语言条目</h2><span className="count-label">{project.entries.length}</span></div><div className="editor-tools">
      <button className="text-button" onClick={() => setReplaceOpen(true)} title="查找与替换（Ctrl+H）"><Replace size={15}/>查找与替换</button>
      <button className="text-button" onClick={() => setProofreadOpen(true)} title="导出 CSV 校对表，或导回校对结果"><FileSpreadsheet size={15}/>校对表</button>
      <button className="icon-button" aria-label="撤销" title={history.canUndo ? `撤销：${history.undoLabel}（Ctrl+Z）` : '没有可撤销的操作（Ctrl+Z）'} disabled={!history.canUndo} onClick={() => step('undo')}><Undo2 size={16}/></button>
      <button className="icon-button" aria-label="重做" title={history.canRedo ? `重做：${history.redoLabel}（Ctrl+Y 或 Ctrl+Shift+Z）` : '没有可重做的操作（Ctrl+Y）'} disabled={!history.canRedo} onClick={() => step('redo')}><Redo2 size={16}/></button>
      <button className="text-button" onClick={onHelp}><Code2 size={15}/>占位符与格式帮助</button>
    </div></div>
    <div className="filter-row"><div className="search-input"><Search size={16}/><input ref={searchInput} aria-label="查找条目" title="查找翻译键、原文或译文（Ctrl+F）" placeholder="查找翻译键、原文或译文" value={search} onChange={event => setSearch(event.target.value)}/></div><label className="filter-control"><Filter size={14}/><select aria-label="筛选条目" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">全部条目</option><option value="missing">待补译</option><option value="issues">有问题</option><option value="patchouli">Patchouli 手册</option><option value="ftbQuest">FTB Quests 任务书</option><option value="kubejs">KubeJS 语言文件</option><option value="conflicts">来源冲突</option><option value="changed">原文变化</option><option value="orphans">旧版本条目</option></select></label><select aria-label="命名空间" value={namespace} onChange={event => setNamespace(event.target.value)}><option value="all">全部命名空间</option>{project.namespaces.map(ns => <option key={ns}>{ns}</option>)}</select></div>
    <div className="editor-columns"><div className="entry-list"><div className="table-scroll"><table><thead><tr><th className="check-cell"><input type="checkbox" aria-label="选择本页全部条目" checked={visible.length > 0 && visible.every(entry => entry.selected)} onChange={event => { anchor.current = ''; onEdit(visible.map(entry => ({ id: entry.id, patch: { selected: event.target.checked } })), event.target.checked ? '勾选本页条目' : '取消勾选本页条目'); }}/></th><th>翻译键 / 原文</th><th>{languageName(targetLocale)}</th><th>来源</th></tr></thead><tbody>{visible.map(entry => {
      const resolved = resolveValue(entry);
      const issues = resolved.origin === 'missing' ? [] : [...validateEntry(entry, terms, targetLocale), ...entryWarnings(entry, terms, targetLocale)];
      return <tr key={entry.id} ref={entry.id === activeId ? activeRow : undefined} className={entry.id === activeId ? 'active' : ''} onClick={() => setActiveId(entry.id)}><td className="check-cell"><input type="checkbox" aria-label={`选择 ${entry.key}`} checked={entry.selected} onClick={event => { event.stopPropagation(); toggle(entry, (event.target as HTMLInputElement).checked, event.shiftKey); }}/></td><td><button className="entry-key" onClick={() => setActiveId(entry.id)} title={`${entry.namespace} / ${entry.key}`}>{entry.key}</button>{entry.patchouli && <small className="muted small">Patchouli · {entry.patchouli.path.split('/').slice(3).join('/')}{entry.patchouli.pointer}</small>}{entry.ftbQuest && <small className="muted small">FTB Quests · {entry.ftbQuest.path} · {entry.ftbQuest.pointer}</small>}{entry.kubejs && <small className="muted small">KubeJS · assets/{entry.namespace}/lang/{project.sourceLocale}.json</small>}<div className="source-excerpt" title={entry.source}>{entry.orphan ? '旧版本条目 · 默认保留' : entry.source}</div></td><td><div className={`translation-excerpt ${resolved.origin === 'missing' ? 'muted' : ''}`} title={resolved.value}>{entry.status === 'running' ? '正在翻译…' : resolved.value || '等待补译'}</div>{(issues.length > 0 || entry.status === 'error') && <span className="issue-inline"><AlertCircle size={12}/>{entry.sourceChanged ? '原文变化' : '待处理'}</span>}</td><td><span title={sourceName(entry)} className={`origin origin-${resolved.origin}`}>{ORIGIN_LABELS[resolved.origin]}</span></td></tr>;
    })}</tbody></table></div>
    {!visible.length && <div className="no-results"><Search size={24}/><strong>没有符合条件的条目</strong><p>试试其他关键词，或将筛选改为“全部条目”。</p><button className="button small" onClick={() => { setSearch(''); setFilter('all'); setNamespace('all'); }}>清除筛选</button></div>}
    <div className="list-footer"><span>{filtered.length} 条 · 已选 {chosen.length} 条</span><div className="pagination"><button aria-label="上一页" className="icon-button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16}/></button><span>{currentPage + 1} / {totalPages}</span><button aria-label="下一页" className="icon-button" disabled={currentPage + 1 >= totalPages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16}/></button></div></div>
    {chosen.some(entry => conflicts(entry).length) && <div className="bulk-actions"><span>对筛选结果中已选的 {chosen.length} 条：</span><button className="text-button" onClick={() => bulkSource('pack')}>采用资源包译文</button><button className="text-button" onClick={() => bulkSource('mod')}>采用模组译文</button></div>}
    </div>
    <aside className="inspector" aria-label="当前条目编辑">{active ? <>
      <div className="inspector-heading"><span className="eyebrow">对照校对</span><span title={sourceName(active)} className={`origin origin-${resolveValue(active).origin}`}>{ORIGIN_LABELS[resolveValue(active).origin]}</span></div>
      <h3 className="inspector-key">{active.key}</h3><p className="namespace-label">{active.namespace}{sourceName(active) && <> · {sourceName(active)}</>}</p>{active.ftbQuest && <div className="note small">任务书位置：<code>{active.ftbQuest.path}</code> · <code>{active.ftbQuest.pointer}</code></div>}{active.kubejs && <div className="note small">KubeJS 位置：<code>assets/{active.namespace}/lang/{project.sourceLocale}.json</code></div>}
      <label className="field">原文 <span className="muted">{project.sourceLocale}</span><div className="source-full" lang={project.sourceLocale.replace('_', '-')}>{active.source || '此条已不在当前源语言中。'}</div></label>
      {active.sourceChanged && <div className="warning-box small"><strong>原文已变化，需要复核</strong>{active.previousSource && <p>旧原文：{active.previousSource}</p>}<button className="text-button" onClick={() => onEdit([{ id: active.id, patch: { sourceChanged: false, previousSource: undefined } }], '确认已复核')}><Check size={14}/>我已复核当前译文</button></div>}
      {active.memory && <div className="memory-suggestion"><div><strong>翻译记忆</strong><span className="muted small">{active.memoryKind === 'manual' ? '人工编辑' : '机器翻译 · 待校对'}</span></div><p>{active.memory}</p><button className="text-button" onMouseDown={event => event.preventDefault()} onClick={() => onEdit([{ id: active.id, patch: { manual: active.memory, status: 'done', error: undefined } }], '采用翻译记忆')}><Check size={14}/>采用这条记忆</button></div>}
      <section className="reference-search" aria-label="词典与记忆">
        <div className="reference-search-field"><Search size={14}/><input aria-label="查词典、记忆和术语" placeholder="查词典、记忆和术语" value={referenceQuery} onChange={event => setReferenceQuery(event.target.value)}/>{typedReference && <button className="icon-button" aria-label="清空词典搜索" onClick={() => setReferenceQuery('')}><X size={13}/></button>}</div>
        {reference.hits.length > 0 && <ul className="reference-hits">{reference.hits.map(hit => <li key={`${hit.origin}:${hit.source}:${hit.target}`} className="reference-hit">
          <div className="reference-hit-heading"><span className={`reference-origin origin-${hit.origin}`} title={hit.name}>{REFERENCE_LABELS[hit.origin]}</span>{hit.origin === 'memory' ? <small className="muted">{hit.kind === 'manual' ? '人工编辑' : '机器翻译'}</small> : hit.name ? <small className="muted">{hit.name}</small> : null}
            {hit.origin === 'term'
              ? <button className="text-button" onMouseDown={event => event.preventDefault()} onClick={() => insertText(hit.target)}><CornerDownLeft size={13}/>插入</button>
              : <button className="text-button" onMouseDown={event => event.preventDefault()} onClick={() => onEdit([{ id: active.id, patch: { manual: hit.target, status: 'done', error: undefined } }], `采用${REFERENCE_LABELS[hit.origin]}译文`)}><Check size={13}/>填入</button>}
          </div>
          <p className="reference-hit-source">{hit.source}</p><p className="reference-hit-target">{hit.target}</p>
        </li>)}</ul>}
        {reference.total > reference.hits.length && <p className="muted small">共 {reference.total} 条，仅显示前 {reference.hits.length} 条；输入更具体的关键词可缩小范围。</p>}
        {!typedReference && !reference.hits.length && <p className="muted small">词典和记忆里没有这条原文的其他译文。</p>}
        {typedReference && !reference.hits.length && <p className="muted small">没有找到包含“{referenceQuery.trim()}”的词条。</p>}
      </section>
      <div className="translation-label"><label htmlFor="translation-value">{targetLocale === 'zh_cn' ? '中文译文' : '译文'} <span className="muted">{targetLocale}</span></label><button className="text-button" disabled={active.orphan} onClick={() => onTranslate([active])}><Sparkles size={13}/>重译</button></div>
      <div className="format-tools"><button className="color-trigger" onMouseDown={event => event.preventDefault()} onClick={() => setColorOpen(!colorOpen)} aria-expanded={colorOpen} aria-label="选择文字颜色"><span/>颜色</button>{[['l', 'B', '粗体'], ['o', 'I', '斜体'], ['n', 'U', '下划线'], ['m', 'S', '删除线'], ['r', '↺', '重置样式']].map(([code, label, name]) => <button key={code} className={`format-${code}`} title={`${name} §${code}`} aria-label={name} onMouseDown={event => event.preventDefault()} onClick={() => insertCode(code)}>{label}</button>)}</div>
      {colorOpen && <div className="color-palette">{COLORS.map(([code, name, color]) => <button key={code} aria-label={`${name} §${code}`} title={`${name} §${code}`} style={{ backgroundColor: color }} onMouseDown={event => event.preventDefault()} onClick={() => { insertCode(code); setColorOpen(false); }}/>)}</div>}
      <textarea id="translation-value" ref={textarea} rows={5} placeholder="补译后可在这里校对，也可以直接输入译文。" value={activeValue}
        onBeforeInput={event => { if (/^history(Undo|Redo)$/.test((event.nativeEvent as InputEvent).inputType)) event.preventDefault(); }}
        onChange={event => onEdit([{ id: active.id, patch: { manual: event.target.value, status: 'done', error: undefined } }], '修改译文', true)}/>
      <small className="muted"><WrapText size={12}/>{active.ftbQuest ? '任务书 SNBT 只回写支持的字符串位置；换行、引号和反斜杠会按 SNBT 字符串规则转义，原章节其他字段保持不变。' : project.legacyLanguage ? '旧式 .lang 每条译文只支持一行；实际换行会在导出时提示处理。' : '直接编辑实际字符串；换行和引号会在 JSON 导出时自动转义。'}</small>
      <div className="preview-label">游戏文字 · 示意预览</div><div className="minecraft-preview">{activeValue ? previewSegments(activeValue).map(segment => <span key={segment.key} style={segment.style}>{segment.text}</span>) : <span className="preview-placeholder">输入译文后显示</span>}</div>
      {resolveValue(active).origin !== 'missing' && <>
        {blocking.length > 0 && <div className="quality-group"><strong>必须处理</strong><ul className="entry-problems">{blocking.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
        {warnings.length > 0 && <div className="quality-group quality-advice"><strong>建议复核 · 可导出</strong><ul className="entry-problems">{warnings.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
      </>}
      {active.status === 'error' && resolveValue(active).origin === 'missing' && <div className="error-box small">{active.error}</div>}
      {conflicts(active).length > 0 && <div className="conflict-box"><h4>不同来源的译文</h4><p className="muted small">默认保护资源包译文，也可以明确选择其他来源。</p>{conflicts(active).map(choice => <button key={choice.origin} onClick={() => onEdit([{ id: active.id, patch: { manual: undefined, preferred: choice.origin, status: 'done', error: undefined } }], '选择译文来源')}><span>{ORIGIN_LABELS[choice.origin]}</span><strong>{choice.value}</strong>{resolveValue(active).value === choice.value && <Check size={14}/>}</button>)}</div>}
      {applicableTerms(active.source, terms).length > 0 && <div className="applied-terms"><h4>适用术语</h4>{applicableTerms(active.source, terms).map(term => <button key={term.source} className="term-chip" title={`把“${term.target}”插入到光标处`} onMouseDown={event => event.preventDefault()} onClick={() => insertText(term.target)}>{term.source}<b>{term.target}</b></button>)}</div>}
      <label className="check-line export-check"><input type="checkbox" checked={active.selected} onChange={event => { anchor.current = active.id; onEdit([{ id: active.id, patch: { selected: event.target.checked } }], event.target.checked ? '勾选条目' : '取消勾选条目'); }}/>将此条纳入导出范围</label>
    </> : <div className="inspector-empty"><Code2 size={28}/><p>选择一条语言，开始对照校对。</p></div>}</aside></div>
    {replaceOpen && <ReplaceDialog project={project} filtered={filtered} terms={terms} onClose={() => setReplaceOpen(false)} onReplace={(hits, find) => {
      onEdit(hits.map(hit => ({ id: hit.id, patch: { manual: hit.after, status: 'done', error: undefined } })), '替换译文');
      setReplaceOpen(false);
      onNotice(`已替换 ${hits.length} 条译文中的“${find.trim()}”，共 ${hits.reduce((sum, hit) => sum + hit.count, 0)} 处；可按 Ctrl+Z 一次撤销。`);
    }}/>}
    {proofreadOpen && <ProofreadDialog project={project} filtered={filtered} terms={terms} onClose={() => setProofreadOpen(false)} onEdit={onEdit} onNotice={onNotice}/>}
  </section>;
}
