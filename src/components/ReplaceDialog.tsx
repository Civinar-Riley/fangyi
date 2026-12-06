import { useMemo, useState } from 'react';
import type { Entry, GlossaryTerm, Project } from '../core/types';
import { findReplace, type ReplaceHit } from '../core/editorHistory';
import { resolveValue } from '../core/project';
import { validateEntry } from '../core/validation';
import { targetLocaleOf } from '../core/locales';
import { Modal } from './Modal';

interface Props {
  project: Project;
  /** 打开窗口时编辑器的筛选结果，作为“当前筛选结果”范围。 */
  filtered: Entry[];
  terms: GlossaryTerm[];
  onClose(): void;
  onReplace(hits: ReplaceHit[], find: string): void;
}

const hasTranslation = (entry: Entry) => resolveValue(entry).origin !== 'missing';
/** 高亮将被替换的文字和写入的文字，其余保持原样。 */
const diff = (hit: ReplaceHit, side: 'before' | 'after') => hit.parts.map((part, index) => part.changed
  ? <mark key={index}>{part[side]}</mark>
  : <span key={index}>{part[side]}</span>);

export function ReplaceDialog({ project, filtered, terms, onClose, onReplace }: Props) {
  const targetLocale = targetLocaleOf(project);
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [scope, setScope] = useState<'filtered' | 'all'>('filtered');
  const [showAll, setShowAll] = useState(false);
  const byId = useMemo(() => new Map(project.entries.map(entry => [entry.id, entry])), [project.entries]);
  const scoped = scope === 'filtered' ? filtered : project.entries;
  const hits = useMemo(() => findReplace(scoped, find, replace, { caseSensitive }), [scoped, find, replace, caseSensitive]);
  // 预览按替换后的译文再检查一次，只标出替换新带来的问题；条目原有的问题不算在内。
  const risky = useMemo(() => new Set(hits.flatMap(hit => {
    const entry = byId.get(hit.id);
    if (!entry) return [];
    const existing = new Set(validateEntry(entry, terms, targetLocale));
    return validateEntry({ ...entry, manual: hit.after, status: 'done', error: undefined }, terms, targetLocale).some(issue => !existing.has(issue)) ? [hit.id] : [];
  })), [hits, byId, terms, targetLocale]);
  const occurrences = hits.reduce((sum, hit) => sum + hit.count, 0);
  const searching = !!find.trim();
  return <Modal title="查找与替换" onClose={onClose} wide>
    <div className="modal-body stack">
      <p className="muted">只在当前生效的译文中做纯文本替换，不改原文、翻译键和资源路径。替换后的译文记为人工修改，可按 Ctrl+Z 一次撤销整批。</p>
      <div className="form-row replace-fields">
        <label className="field">查找内容<input aria-label="查找内容" value={find} onChange={event => { setFind(event.target.value); setShowAll(false); }}/></label>
        <label className="field">替换为<input aria-label="替换为" value={replace} onChange={event => setReplace(event.target.value)}/><small>留空表示删除查找到的文字。</small></label>
      </div>
      <div className="replace-options">
        <label className="check-line"><input type="checkbox" checked={caseSensitive} onChange={event => setCaseSensitive(event.target.checked)}/>区分大小写</label>
        {filtered.length !== project.entries.length && <label className="source-select">作用范围<select aria-label="替换作用范围" value={scope} onChange={event => { setScope(event.target.value as typeof scope); setShowAll(false); }}>
          <option value="filtered">当前筛选结果（{filtered.filter(hasTranslation).length} 条有译文）</option>
          <option value="all">全部条目（{project.entries.filter(hasTranslation).length} 条有译文）</option>
        </select></label>}
      </div>
      <section className="export-checks">
        <div className="section-heading"><h3>替换预览</h3><span className="muted small">{searching ? `${hits.length} 条译文 · ${occurrences} 处` : '输入查找内容后显示'}</span></div>
        {risky.size > 0 && <div className="warning-box small"><p>{risky.size} 条替换后会出现必须处理的问题（如占位符不一致），导出前需要修正。</p></div>}
        <div className="change-table replace-preview"><table><thead><tr><th>命名空间 / 翻译键</th><th>当前译文</th><th>替换后</th></tr></thead><tbody>{(showAll ? hits : hits.slice(0, 30)).map(hit => <tr key={hit.id} className={risky.has(hit.id) ? 'risky' : ''}>
          <td><small>{hit.namespace}</small><code>{hit.key}</code>{risky.has(hit.id) && <small className="replace-risk">替换后有问题</small>}</td>
          <td>{diff(hit, 'before')}</td><td>{diff(hit, 'after')}</td>
        </tr>)}</tbody></table>
          {searching && !hits.length && <p className="muted">所选范围内没有译文包含“{find}”。</p>}
          {!searching && <p className="muted">只列出有译文的条目，与是否勾选导出无关；替换会作用于所选范围内的全部命中条目。</p>}
        </div>
        {hits.length > 30 && <button className="text-button" onClick={() => setShowAll(!showAll)}>{showAll ? '收起' : `查看全部 ${hits.length} 条`}</button>}
      </section>
      <footer className="modal-actions"><span className="muted small">替换后标为“人工修改”，可撤销。</span>
        <button className="button" onClick={onClose}>取消</button>
        <button className="button primary" disabled={!searching || !hits.length} onClick={() => onReplace(hits, find)}>{hits.length ? `替换 ${hits.length} 条译文` : '替换译文'}</button>
      </footer>
    </div>
  </Modal>;
}
