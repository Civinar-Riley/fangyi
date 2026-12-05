import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronLeft, ChevronRight, Code2, Filter, Search, Sparkles, WrapText } from 'lucide-react';
import type { Entry, GlossaryTerm, Origin, Project } from '../core/types';
import { conflicts, resolveValue } from '../core/project';
import { COLORS, previewSegments, entryWarnings, validateEntry } from '../core/validation';
import { applicableTerms } from '../services/glossary';
import { languageName, targetLocaleOf } from '../core/locales';

export const ORIGIN_LABELS: Record<Origin, string> = { manual: '人工修改', pack: '资源包', mod: '模组自带', machine: '机器翻译', 'personal-dict': '个人词典', 'community-dict': '社区词典', memory: '翻译记忆', missing: '待补译' };

interface Props {
  project: Project;
  terms: GlossaryTerm[];
  onEntry(id: string, patch: Partial<Entry>): void;
  onBulk(ids: string[], patch: Partial<Entry>): void;
  onTranslate(entries: Entry[]): void;
  onHelp(): void;
}

export function Editor({ project, terms, onEntry, onBulk, onTranslate, onHelp }: Props) {
  const targetLocale = targetLocaleOf(project);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [namespace, setNamespace] = useState('all');
  const [activeId, setActiveId] = useState('');
  const [page, setPage] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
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
  const totalPages = Math.max(1, Math.ceil(filtered.length / 40));
  const currentPage = Math.min(page, totalPages - 1);
  const visible = filtered.slice(currentPage * 40, (currentPage + 1) * 40);
  const active = filtered.find(entry => entry.id === activeId);
  const chosen = filtered.filter(entry => entry.selected);
  const blocking = active ? validateEntry(active, terms, targetLocale) : [];
  const warnings = active ? entryWarnings(active, terms, targetLocale) : [];
  const sourceName = (entry: Entry) => {
    const origin = resolveValue(entry).origin;
    return origin === 'personal-dict' ? entry.personalDictName : origin === 'community-dict' ? entry.communityDictName : undefined;
  };
  const bulkSource = (origin: 'mod' | 'pack') => {
    for (const entry of chosen) if (entry[origin] !== undefined) onEntry(entry.id, { manual: undefined, preferred: origin, status: 'done', error: undefined });
  };
  const insertCode = (code: string) => {
    if (!active) return;
    const value = resolveValue(active).value;
    const start = textarea.current?.selectionStart ?? value.length;
    const end = textarea.current?.selectionEnd ?? start;
    const suffix = end > start && code !== 'r' ? '§r' : '';
    const next = value.slice(0, start) + `§${code}` + value.slice(start, end) + suffix + value.slice(end);
    onEntry(active.id, { manual: next, status: 'done', error: undefined, formatEdited: true });
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(start + 2, end + 2); });
  };
  return <section className="editor panel" data-od-id="translation-editor" aria-label="对照编辑器">
    <div className="editor-toolbar"><div className="editor-title"><h2>语言条目</h2><span className="count-label">{project.entries.length}</span></div><button className="text-button" onClick={onHelp}><Code2 size={15}/>占位符与格式帮助</button></div>
    <div className="filter-row"><div className="search-input"><Search size={16}/><input aria-label="查找条目" placeholder="查找翻译键、原文或译文" value={search} onChange={event => setSearch(event.target.value)}/></div><label className="filter-control"><Filter size={14}/><select aria-label="筛选条目" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">全部条目</option><option value="missing">待补译</option><option value="issues">有问题</option><option value="patchouli">Patchouli 手册</option><option value="ftbQuest">FTB Quests 任务书</option><option value="kubejs">KubeJS 语言文件</option><option value="conflicts">来源冲突</option><option value="changed">原文变化</option><option value="orphans">旧版本条目</option></select></label><select aria-label="命名空间" value={namespace} onChange={event => setNamespace(event.target.value)}><option value="all">全部命名空间</option>{project.namespaces.map(ns => <option key={ns}>{ns}</option>)}</select></div>
    <div className="editor-columns"><div className="entry-list"><div className="table-scroll"><table><thead><tr><th className="check-cell"><input type="checkbox" aria-label="选择本页全部条目" checked={visible.length > 0 && visible.every(entry => entry.selected)} onChange={event => onBulk(visible.map(entry => entry.id), { selected: event.target.checked })}/></th><th>翻译键 / 原文</th><th>{languageName(targetLocale)}</th><th>来源</th></tr></thead><tbody>{visible.map(entry => {
      const resolved = resolveValue(entry);
      const issues = resolved.origin === 'missing' ? [] : [...validateEntry(entry, terms, targetLocale), ...entryWarnings(entry, terms, targetLocale)];
      return <tr key={entry.id} className={entry.id === activeId ? 'active' : ''} onClick={() => setActiveId(entry.id)}><td className="check-cell"><input type="checkbox" aria-label={`选择 ${entry.key}`} checked={entry.selected} onClick={event => event.stopPropagation()} onChange={event => onEntry(entry.id, { selected: event.target.checked })}/></td><td><button className="entry-key" onClick={() => setActiveId(entry.id)} title={`${entry.namespace} / ${entry.key}`}>{entry.key}</button>{entry.patchouli && <small className="muted small">Patchouli · {entry.patchouli.path.split('/').slice(3).join('/')}{entry.patchouli.pointer}</small>}{entry.ftbQuest && <small className="muted small">FTB Quests · {entry.ftbQuest.path} · {entry.ftbQuest.pointer}</small>}{entry.kubejs && <small className="muted small">KubeJS · assets/{entry.namespace}/lang/{project.sourceLocale}.json</small>}<div className="source-excerpt" title={entry.source}>{entry.orphan ? '旧版本条目 · 默认保留' : entry.source}</div></td><td><div className={`translation-excerpt ${resolved.origin === 'missing' ? 'muted' : ''}`} title={resolved.value}>{entry.status === 'running' ? '正在翻译…' : resolved.value || '等待补译'}</div>{(issues.length > 0 || entry.status === 'error') && <span className="issue-inline"><AlertCircle size={12}/>{entry.sourceChanged ? '原文变化' : '待处理'}</span>}</td><td><span title={sourceName(entry)} className={`origin origin-${resolved.origin}`}>{ORIGIN_LABELS[resolved.origin]}</span></td></tr>;
    })}</tbody></table></div>
    {!visible.length && <div className="no-results"><Search size={24}/><strong>没有符合条件的条目</strong><p>试试其他关键词，或将筛选改为“全部条目”。</p><button className="button small" onClick={() => { setSearch(''); setFilter('all'); setNamespace('all'); }}>清除筛选</button></div>}
    <div className="list-footer"><span>{filtered.length} 条 · 已选 {chosen.length} 条</span><div className="pagination"><button aria-label="上一页" className="icon-button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16}/></button><span>{currentPage + 1} / {totalPages}</span><button aria-label="下一页" className="icon-button" disabled={currentPage + 1 >= totalPages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16}/></button></div></div>
    {chosen.some(entry => conflicts(entry).length) && <div className="bulk-actions"><span>对筛选结果中已选的 {chosen.length} 条：</span><button className="text-button" onClick={() => bulkSource('pack')}>采用资源包译文</button><button className="text-button" onClick={() => bulkSource('mod')}>采用模组译文</button></div>}
    </div>
    <aside className="inspector" aria-label="当前条目编辑">{active ? <>
      <div className="inspector-heading"><span className="eyebrow">对照校对</span><span title={sourceName(active)} className={`origin origin-${resolveValue(active).origin}`}>{ORIGIN_LABELS[resolveValue(active).origin]}</span></div>
      <h3 className="inspector-key">{active.key}</h3><p className="namespace-label">{active.namespace}{sourceName(active) && <> · {sourceName(active)}</>}</p>{active.ftbQuest && <div className="note small">任务书位置：<code>{active.ftbQuest.path}</code> · <code>{active.ftbQuest.pointer}</code></div>}{active.kubejs && <div className="note small">KubeJS 位置：<code>assets/{active.namespace}/lang/{project.sourceLocale}.json</code></div>}
      <label className="field">原文 <span className="muted">{project.sourceLocale}</span><div className="source-full" lang={project.sourceLocale.replace('_', '-')}>{active.source || '此条已不在当前源语言中。'}</div></label>
      {active.sourceChanged && <div className="warning-box small"><strong>原文已变化，需要复核</strong>{active.previousSource && <p>旧原文：{active.previousSource}</p>}<button className="text-button" onClick={() => onEntry(active.id, { sourceChanged: false, previousSource: undefined })}><Check size={14}/>我已复核当前译文</button></div>}
      {active.memory && <div className="memory-suggestion"><div><strong>翻译记忆</strong><span className="muted small">{active.memoryKind === 'manual' ? '人工编辑' : '机器翻译 · 待校对'}</span></div><p>{active.memory}</p><button className="text-button" onClick={() => onEntry(active.id, { manual: active.memory, status: 'done', error: undefined })}><Check size={14}/>采用这条记忆</button></div>}
      <div className="translation-label"><label htmlFor="translation-value">{targetLocale === 'zh_cn' ? '中文译文' : '译文'} <span className="muted">{targetLocale}</span></label><button className="text-button" disabled={active.orphan} onClick={() => onTranslate([active])}><Sparkles size={13}/>重译</button></div>
      <div className="format-tools"><button className="color-trigger" onMouseDown={event => event.preventDefault()} onClick={() => setColorOpen(!colorOpen)} aria-expanded={colorOpen} aria-label="选择文字颜色"><span/>颜色</button>{[['l', 'B', '粗体'], ['o', 'I', '斜体'], ['n', 'U', '下划线'], ['m', 'S', '删除线'], ['r', '↺', '重置样式']].map(([code, label, name]) => <button key={code} className={`format-${code}`} title={`${name} §${code}`} aria-label={name} onMouseDown={event => event.preventDefault()} onClick={() => insertCode(code)}>{label}</button>)}</div>
      {colorOpen && <div className="color-palette">{COLORS.map(([code, name, color]) => <button key={code} aria-label={`${name} §${code}`} title={`${name} §${code}`} style={{ backgroundColor: color }} onMouseDown={event => event.preventDefault()} onClick={() => { insertCode(code); setColorOpen(false); }}/>)}</div>}
      <textarea id="translation-value" ref={textarea} rows={5} placeholder="补译后可在这里校对，也可以直接输入译文。" value={resolveValue(active).value} onChange={event => onEntry(active.id, { manual: event.target.value, status: 'done', error: undefined })}/>
      <small className="muted"><WrapText size={12}/>{active.ftbQuest ? '任务书 SNBT 只回写支持的字符串位置；换行、引号和反斜杠会按 SNBT 字符串规则转义，原章节其他字段保持不变。' : project.legacyLanguage ? '旧式 .lang 每条译文只支持一行；实际换行会在导出时提示处理。' : '直接编辑实际字符串；换行和引号会在 JSON 导出时自动转义。'}</small>
      <div className="preview-label">游戏文字 · 示意预览</div><div className="minecraft-preview">{resolveValue(active).value ? previewSegments(resolveValue(active).value).map(segment => <span key={segment.key} style={segment.style}>{segment.text}</span>) : <span className="preview-placeholder">输入译文后显示</span>}</div>
      {resolveValue(active).origin !== 'missing' && <>
        {blocking.length > 0 && <div className="quality-group"><strong>必须处理</strong><ul className="entry-problems">{blocking.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
        {warnings.length > 0 && <div className="quality-group quality-advice"><strong>建议复核 · 可导出</strong><ul className="entry-problems">{warnings.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
      </>}
      {active.status === 'error' && resolveValue(active).origin === 'missing' && <div className="error-box small">{active.error}</div>}
      {conflicts(active).length > 0 && <div className="conflict-box"><h4>不同来源的译文</h4><p className="muted small">默认保护资源包译文，也可以明确选择其他来源。</p>{conflicts(active).map(choice => <button key={choice.origin} onClick={() => onEntry(active.id, { manual: undefined, preferred: choice.origin, status: 'done', error: undefined })}><span>{ORIGIN_LABELS[choice.origin]}</span><strong>{choice.value}</strong>{resolveValue(active).value === choice.value && <Check size={14}/>}</button>)}</div>}
      {applicableTerms(active.source, terms).length > 0 && <div className="applied-terms"><h4>适用术语</h4>{applicableTerms(active.source, terms).map(term => <span key={term.source}>{term.source}<b>{term.target}</b></span>)}</div>}
      <label className="check-line export-check"><input type="checkbox" checked={active.selected} onChange={event => onEntry(active.id, { selected: event.target.checked })}/>将此条纳入导出范围</label>
    </> : <div className="inspector-empty"><Code2 size={28}/><p>选择一条语言，开始对照校对。</p></div>}</aside></div>
  </section>;
}
