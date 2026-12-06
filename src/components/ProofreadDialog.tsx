import { useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Upload } from 'lucide-react';
import type { Entry, GlossaryTerm, Project } from '../core/types';
import { parseProofreadCsv, proofreadCsv, type ProofreadImport } from '../core/proofreadCsv';
import { ORIGIN_LABELS, resolveValue } from '../core/project';
import { validateEntry } from '../core/validation';
import { targetLocaleOf } from '../core/locales';
import { downloadFile, Modal } from './Modal';

interface Props {
  project: Project;
  /** 打开窗口时编辑器的筛选结果，作为“当前筛选结果”范围。 */
  filtered: Entry[];
  terms: GlossaryTerm[];
  onClose(): void;
  onEdit(changes: { id: string; patch: Partial<Entry> }[], label: string): void;
  onNotice(message: string): void;
}

const current = (entries: Entry[]) => entries.filter(entry => !entry.orphan);

export function ProofreadDialog({ project, filtered, terms, onClose, onEdit, onNotice }: Props) {
  const targetLocale = targetLocaleOf(project);
  const input = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState<'all' | 'filtered'>('all');
  const [pending, setPending] = useState<{ file: string; parsed: ProofreadImport }>();
  const [acceptChangedSource, setAcceptChangedSource] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState('');
  const all = current(project.entries);
  const scoped = current(filtered);
  const exportable = scope === 'all' ? all : scoped;
  const rows = useMemo(() => pending ? [...pending.parsed.updates, ...(acceptChangedSource ? pending.parsed.changedSource : [])] : [], [pending, acceptChangedSource]);
  // 预览按导入后的译文再检查一次，只标出导入新带来的问题；条目原有的问题不算在内。
  const risky = useMemo(() => {
    const found = new Set<string>();
    for (const row of rows) {
      const existing = new Set(validateEntry(row.entry, terms, targetLocale));
      const after = { ...row.entry, manual: row.translation, status: 'done' as const, error: undefined, sourceChanged: false };
      if (validateEntry(after, terms, targetLocale).some(issue => !existing.has(issue))) found.add(row.entry.id);
    }
    return found;
  }, [rows, terms, targetLocale]);
  const apply = () => {
    if (!pending) return;
    // 原文一致且由人校对过的条目，不再标记为需要复核。
    onEdit(rows.map(row => ({ id: row.entry.id, patch: { manual: row.translation, status: 'done', error: undefined, ...(row.sourceMatches && row.entry.sourceChanged ? { sourceChanged: false, previousSource: undefined } : {}) } })), '导入校对表');
    onNotice(`已导入 ${rows.length} 条校对译文，可按 Ctrl+Z 一次撤销。`);
    onClose();
  };
  const parsed = pending?.parsed;
  const longer = Math.max(rows.length, parsed?.changedSource.length || 0);
  return <Modal title="校对表 CSV" onClose={onClose} wide>
    <div className="modal-body stack">
      <p className="muted">把条目导出成 CSV 交给他人校对，改完再导回来。导回时按命名空间、类型和翻译键找到原条目并核对原文，不按表格行号；表里没有的条目不会改动。</p>
      <section>
        <div className="section-heading"><h3>下载校对表</h3><span className="muted small">{exportable.length} 条 · 含缺译条目</span></div>
        <div className="replace-options">
          {all.length !== scoped.length && <label className="source-select">导出范围<select aria-label="校对表导出范围" value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="all">全部条目（{all.length} 条）</option><option value="filtered">当前筛选结果（{scoped.length} 条）</option></select></label>}
          <button className="button small" disabled={!exportable.length} onClick={() => downloadFile(proofreadCsv(exportable, ORIGIN_LABELS), `${project.name}-校对表${scope === 'filtered' ? '-筛选结果' : ''}.csv`, 'text/csv;charset=utf-8')}><ArrowDownToLine size={14}/>下载 CSV 校对表</button>
        </div>
        <p className="muted small">列为命名空间、类型、翻译键、原文、译文和来源；缺译条目的译文留空，可以直接填写。含逗号、引号或换行的文字已按 CSV 规则转义，占位符和格式码保持原样。旧版本条目不导出。</p>
      </section>
      <section>
        <div className="section-heading"><h3>导回校对结果</h3></div>
        <div className="replace-options">
          <button className="button small" onClick={() => input.current?.click()}><Upload size={14}/>选择校对后的 CSV</button>
          <span className="muted small">请保持 UTF-8 编码（表格软件中选“CSV UTF-8”）。译文留空的行不会覆盖已有译文。</span>
        </div>
        <input ref={input} type="file" accept=".csv" className="sr-only" aria-label="上传校对后的 CSV" onChange={async event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          setAcceptChangedSource(false); setShowAll(false);
          try { setPending({ file: file.name, parsed: parseProofreadCsv(await file.text(), project.entries) }); setError(''); }
          catch (e) { setPending(undefined); setError((e as Error).message); }
        }}/>
        {error && <div className="error-box" role="alert">{error}</div>}
        {pending && parsed && <div className="proofread-preview">
          <p className="muted small">{pending.file}：将更新 <b>{rows.length}</b> 条；与当前译文相同 {parsed.unchanged} 条，译文留空 {parsed.empty} 行，未导入 {parsed.skipped.length} 行。</p>
          {risky.size > 0 && <div className="warning-box small"><p>{risky.size} 条导入后会出现必须处理的问题（如占位符不一致），导出前需要修正。</p></div>}
          {parsed.changedSource.length > 0 && <>
            <div className="warning-box small"><p><strong>{parsed.changedSource.length} 条的原文与校对表不同</strong>，校对时依据的原文可能已经变化，默认不导入。</p><label className="check-line"><input type="checkbox" checked={acceptChangedSource} onChange={event => { setAcceptChangedSource(event.target.checked); setShowAll(false); }}/>仍然导入这些译文</label></div>
            <div><h4>原文不同的条目</h4><div className="change-table replace-preview"><table><thead><tr><th>命名空间 / 翻译键</th><th>校对表里的原文</th><th>当前原文</th></tr></thead><tbody>{(showAll ? parsed.changedSource : parsed.changedSource.slice(0, 30)).map(row => <tr key={row.entry.id}><td><small>{row.entry.namespace}</small><code>{row.entry.key}</code></td><td>{row.source}</td><td>{row.entry.source}</td></tr>)}</tbody></table></div></div>
          </>}
          <div><h4>将更新的译文</h4><div className="change-table replace-preview"><table><thead><tr><th>命名空间 / 翻译键</th><th>当前译文</th><th>导入后</th></tr></thead><tbody>{(showAll ? rows : rows.slice(0, 30)).map(row => <tr key={row.entry.id} className={risky.has(row.entry.id) ? 'risky' : ''}>
            <td><small>{row.entry.namespace} · {ORIGIN_LABELS[resolveValue(row.entry).origin]}</small><code>{row.entry.key}</code>{risky.has(row.entry.id) && <small className="replace-risk">导入后有问题</small>}</td><td>{row.current}</td><td>{row.translation}</td>
          </tr>)}</tbody></table>{!rows.length && <p className="muted">没有需要更新的译文。</p>}</div></div>
          {longer > 30 && <button className="text-button" onClick={() => setShowAll(!showAll)}>{showAll ? '收起' : `查看全部 ${longer} 条`}</button>}
          {parsed.skipped.length > 0 && <details open><summary>{parsed.skipped.length} 行未导入</summary><ul className="muted small">{parsed.skipped.map(item => <li key={item.line}>第 {item.line} 行：{item.message}</li>)}</ul></details>}
        </div>}
      </section>
      <footer className="modal-actions"><span className="muted small">导入的译文记为人工修改，可撤销。</span><button className="button" onClick={onClose}>关闭</button>{pending && <button className="button primary" disabled={!rows.length} onClick={apply}>导入 {rows.length} 条译文</button>}</footer>
    </div>
  </Modal>;
}
