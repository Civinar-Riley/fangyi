import { useState } from 'react';
import { ArrowDownToLine, Check, FolderOpen, Plus, Search, Trash2 } from 'lucide-react';
import type { ProjectSummary } from '../core/projectDatabase';
import { languageName } from '../core/locales';
import { Modal } from './Modal';
import './projects.css';

interface Props {
  projects: ProjectSummary[];
  currentId?: string;
  changing: boolean;
  onClose(): void;
  onCreate(): Promise<void>;
  onOpen(id: string): Promise<void>;
  onDelete(id: string): Promise<void>;
  onBackup(id: string): Promise<void>;
  onRefresh(): Promise<void>;
}

export function ProjectsDialog(props: Props) {
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const disabled = working || props.changing;
  const items = props.projects.filter(project => `${project.name} ${project.sourceLocale} ${project.targetLocale}`.toLowerCase().includes(search.trim().toLowerCase()));
  const perform = async (action: () => Promise<void>) => {
    setWorking(true); setError('');
    try { await action(); }
    catch (error) { setError((error as Error).message); }
    finally { setWorking(false); }
  };
  return <Modal title="我的项目" wide onClose={() => { if (!disabled) props.onClose(); }}>
    <div className="modal-body stack">
      <div className="projects-heading"><div><strong>{props.projects.length} 个已保存项目</strong><p className="muted small">项目保存在此浏览器。新建和切换前会先保存当前修改。</p></div><button className="button primary small" disabled={disabled} onClick={() => void perform(props.onCreate)}><Plus size={15}/>新建项目</button></div>
      <label className="search-input"><Search size={16}/><input aria-label="搜索项目" placeholder="搜索项目名称或语言" value={search} onChange={event => setSearch(event.target.value)}/></label>
      {error && <div className="warning-box" role="alert"><p>{error}</p><button className="text-button" disabled={disabled} onClick={() => void perform(props.onRefresh)}>重新读取项目列表</button></div>}
      <div className="projects-list" role="list" aria-label="已保存项目">{items.map(project => <article className="project-card" role="listitem" key={project.id}>
        <div className="project-card-info"><strong title={project.name}><span>{project.name}</span>{project.id === props.currentId && <span className="project-current"><Check size={12}/>当前项目</span>}</strong><p>{project.sourceLocale} → {languageName(project.targetLocale)} · {project.translatedCount} / {project.entryCount} 条已有译文</p><small>v{project.version || '未知'} · 更新于 {new Date(project.updatedAt).toLocaleString('zh-CN', { hour12: false })}</small></div>
        {deleting === project.id ? <div className="project-delete"><p>删除「{project.name}」及其本机进度？其他项目、词典和翻译记忆会保留。</p><div className="projects-actions"><button className="button small" disabled={disabled} onClick={() => setDeleting('')}>保留项目</button><button className="button danger small" disabled={disabled} onClick={() => void perform(async () => { await props.onDelete(project.id); setDeleting(''); })}>确认删除项目</button></div></div> : <div className="projects-actions"><button className="button small" disabled={disabled || project.id === props.currentId} onClick={() => void perform(() => props.onOpen(project.id))}><FolderOpen size={14}/>{project.id === props.currentId ? '正在编辑' : '打开项目'}</button><button className="icon-button" disabled={disabled} aria-label={`备份项目 ${project.name}`} title="备份项目" onClick={() => void perform(() => props.onBackup(project.id))}><ArrowDownToLine size={16}/></button><button className="icon-button" disabled={disabled} aria-label={`删除项目 ${project.name}`} title="删除项目" onClick={() => setDeleting(project.id)}><Trash2 size={16}/></button></div>}
      </article>)}</div>
      {!items.length && <p className="projects-empty muted">{props.projects.length ? '没有找到匹配的项目。' : '还没有保存的项目。新建项目后导入模组，或恢复任务备份。'}</p>}
      <p className="note">项目备份包含文字、修改和导出设置，不含密钥及完整 JAR / ZIP。导出原包相关文件时仍需重新选择原文件。</p>
    </div>
  </Modal>;
}
