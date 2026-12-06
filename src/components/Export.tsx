import { useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, Check, FileArchive, FileText, FolderGit, ImagePlus, Layers, Package, BookOpen } from 'lucide-react';
import type { Archive, ExportMode, Project } from '../core/types';
import { defaultMetadata, EXPORT_MODE_NAMES, exportArchive, exportSummary, metadataSupports, TARGETS, validateMetadata } from '../core/export';
import { CFPA_VERSIONS, cfpaSlugFor, cfpaVersionFor, exportCfpa, validCfpaSlug } from '../core/cfpa';
import { buildReport } from '../core/exportReport';
import { resolveValue } from '../core/project';
import { validateEntry } from '../core/validation';
import { downloadFile, Modal } from './Modal';
import { languageName, targetLocaleOf } from '../core/locales';
import { legacyMetadata, metadataForTarget } from '../core/versions';

interface Props { project: Project; mod?: Archive; pack?: Archive; onClose(): void; onSettings(settings: NonNullable<Project['exportSettings']>): void; onSelectValid(ids: string[], mode: ExportMode): void }

export function ExportDialog({ project, mod, pack, onClose, onSettings, onSelectValid }: Props) {
  const saved = project.exportSettings;
  const targetLocale = targetLocaleOf(project);
  const targetName = languageName(targetLocale);
  const hasQuests = !!project.ftbQuests && Object.keys(project.ftbQuests).length > 0;
  const originalIsJar = /\.jar$/i.test(project.modFile.name);
  const onlyQuests = project.entries.some(entry => !!entry.ftbQuest) && project.entries.every(entry => !!entry.ftbQuest || entry.orphan);
  const [mode, setMode] = useState<ExportMode>(saved?.mode || (onlyQuests ? 'quests' : 'new'));
  const [target, setTarget] = useState(saved?.target || (project.legacyLanguage ? '1.12.2' : '1.21.1'));
  const [raw, setRaw] = useState(saved?.metadataText || JSON.stringify(defaultMetadata(`${project.name} · ${targetName}`, TARGETS.find(item => item.value === target)?.format || 34, TARGETS.find(item => item.value === target)?.minor || 0), null, 2));
  const [fileName, setFileName] = useState(saved?.fileName || `${project.name}-${targetLocale}.zip`);
  const [icon, setIcon] = useState<string | null | undefined>(saved?.icon);
  const [slug, setSlug] = useState(saved?.cfpaSlug || cfpaSlugFor(project));
  const [cfpaVersion, setCfpaVersion] = useState(saved?.cfpaVersion || cfpaVersionFor(project.modInfo));
  const [existingIcon, setExistingIcon] = useState('');
  const [confirmedMismatch, setConfirmedMismatch] = useState(false);
  const [partialAccepted, setPartialAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  // 报告在文件生成时按同一组条目写好，之后任务有变化也不会改动这份已下载文件对应的记录。
  const [report, setReport] = useState<{ html: string; name: string }>();
  const [showAllChanges, setShowAllChanges] = useState(false);
  useEffect(() => { onSettings({ mode, target, metadataText: raw, fileName, icon, cfpaSlug: slug, cfpaVersion }); }, [mode, target, raw, fileName, icon, slug, cfpaVersion]);
  useEffect(() => {
    let active = true;
    void pack?.zip.file('pack.png')?.async('base64').then(data => { if (active) setExistingIcon(`data:image/png;base64,${data}`); });
    return () => { active = false; };
  }, [pack]);
  const metadata = useMemo(() => { try { return JSON.parse(raw) as Record<string, unknown>; } catch { return null; } }, [raw]);
  const metadataIssues = mode === 'new' || mode === 'merge' ? metadata ? validateMetadata(metadata) : ['高级配置不是有效的 JSON。'] : [];
  const exportEntries = project.entries.filter(entry => mode === 'quests' ? !!entry.ftbQuest : !entry.ftbQuest && (mode !== 'cfpa' || !entry.orphan));
  const exportProject = { ...project, entries: exportEntries };
  const selected = exportEntries.filter(entry => entry.selected);
  const missing = selected.filter(entry => resolveValue(entry).origin === 'missing').length;
  const broken = selected.filter(entry => resolveValue(entry).origin !== 'missing' && validateEntry(entry, undefined, targetLocale).length > 0).length;
  const skipped = project.entries.filter(entry => entry.selected && (mode === 'quests' ? !entry.ftbQuest : !!entry.ftbQuest)).length;
  const oldKeys = project.entries.filter(entry => entry.orphan && !entry.ftbQuest && resolveValue(entry).origin !== 'missing').length;
  const base = mode === 'jar' ? mod : mode === 'merge' ? pack : undefined;
  const summary = exportSummary(exportProject, base);
  const targetVersion = TARGETS.find(item => item.value === target) || TARGETS.find(item => item.value === '1.21.1')!;
  const targetFormat = targetVersion.format;
  const mismatch = (mode === 'new' || mode === 'merge') && metadata && !metadataSupports(metadata, targetFormat, targetVersion.minor || 0);
  const noOriginal = mode === 'merge' && !pack || (mode === 'jar' || mode === 'cfpa') && !mod;
  const restriction = mode === 'jar' ? mod?.jarRestriction : undefined;
  const slugReady = validCfpaSlug(slug.trim());
  const config = metadata?.pack && typeof metadata.pack === 'object' ? metadata.pack as Record<string, unknown> : undefined;
  const changeMode = (next: ExportMode) => {
    setMode(next); setDownloaded(false); setError(''); setConfirmedMismatch(false); setPartialAccepted(false); setReport(undefined);
    const extension = next === 'jar' ? 'jar' : 'zip';
    setFileName(next === 'cfpa' ? `${project.name}-cfpa.zip` : `${project.name}-${next === 'merge' ? 'merged-' : next === 'quests' ? 'quests-' : ''}${targetLocale}.${extension}`);
    if (next === 'merge') setRaw(JSON.stringify(pack?.metadata || project.packMetadata || defaultMetadata(`${project.name} · ${targetName}`, targetFormat, targetVersion.minor || 0), null, 2));
    if (next === 'new') setRaw(JSON.stringify(defaultMetadata(`${project.name} · ${targetName}`, targetFormat, targetVersion.minor || 0), null, 2));
  };
  const changePack = (key: string, value: unknown) => { if (metadata && config) setRaw(JSON.stringify({ ...metadata, pack: { ...config, [key]: value } }, null, 2)); setConfirmedMismatch(false); };
  const startDownload = async () => {
    setBusy(true); setError('');
    try {
      let png: Uint8Array | null | undefined;
      if (icon === null) png = null;
      else if (icon) png = Uint8Array.from(atob(icon.split(',')[1]), char => char.charCodeAt(0));
      const cfpaSlug = slug.trim();
      let bytes: Uint8Array;
      if (mode === 'cfpa') {
        if (!mod) throw new Error('需要重新选择原模组，才能附上 CFPA 布局要求的原语言文件。');
        bytes = await exportCfpa(exportProject, { slug: cfpaSlug, version: cfpaVersion }, mod);
      } else bytes = await exportArchive(exportProject, { mode, metadata: metadata || {}, icon: png }, { mod, pack });
      const extension = mode === 'jar' ? '.jar' : '.zip';
      const safeName = fileName.trim().replace(/[\\/:*?"<>|]/g, '-');
      const downloadName = safeName.toLowerCase().endsWith(extension) ? safeName : safeName + extension;
      downloadFile(bytes, downloadName, mode === 'jar' ? 'application/java-archive' : 'application/zip');
      setReport({
        name: downloadName.replace(/\.(zip|jar)$/i, '') + '-审核报告.html',
        html: buildReport({
          project, mode, base, fileName: downloadName,
          settings: [
            mode === 'cfpa' ? `CFPA 项目名称 ${cfpaSlug} · Minecraft 版本 ${cfpaVersion}` : '',
            (mode === 'new' || mode === 'merge') && targetVersion ? `目标游戏版本 ${targetVersion.label}` : '',
            mode === 'merge' && pack ? `基于原资源包 ${pack.fileName}` : '',
            (mode === 'jar' || mode === 'cfpa') && mod ? `基于原模组 ${mod.fileName}` : '',
          ].filter(Boolean),
          confirmations: [
            missing > 0 ? `已确认仍有 ${missing} 条已选原文没有译文，本次只导出已有译文。` : '',
            mismatch && confirmedMismatch ? '资源包格式与所选游戏版本不一致，已确认保留当前高级配置。' : '',
            skipped > 0 ? `另有 ${skipped} 条已选${mode === 'quests' ? '语言或手册' : 'FTB Quests 任务书'}条目不属于本次导出类型，未写入。` : '',
            oldKeys > 0 && mode === 'cfpa' ? `${oldKeys} 条有译文的旧版本条目不写入 CFPA 布局。` : '',
          ].filter(Boolean),
        }),
      });
      setDownloaded(true);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <Modal title="确认并导出" onClose={() => { if (!busy) onClose(); }} wide>
    <div className="modal-body stack">
      <div className="export-modes">{([
        ['new', Package, '只包含本次汉化的独立 ZIP'], ['merge', Layers, '保留原包的其他文件和配置'], ['jar', FileArchive, '基于原模组，只增改目标语言资源'],
        ...(hasQuests ? [['quests', BookOpen, '回写支持的 SNBT 文本，不含其他资源'] as const] : []),
        ...(targetLocale === 'zh_cn' ? [['cfpa', FolderGit, '按社区仓库目录打包，用于提交 PR'] as const] : []),
      ] as const).map(([value, Icon, description]) => <button key={value} className={`export-mode ${mode === value ? 'chosen' : ''}`} onClick={() => changeMode(value)} disabled={busy}><Icon size={23}/><strong>{EXPORT_MODE_NAMES[value]}</strong><small>{description}</small></button>)}</div>
      {noOriginal && <div className="warning-box">任务文字已恢复，但原归档未保留。请先关闭此窗口，在工作台重新选择{mode === 'merge' ? '原资源包 ZIP' : originalIsJar ? '原模组 JAR' : '原任务书或 KubeJS 文件'}并核对；也可以直接导出独立资源包{hasQuests ? '或任务书配置 ZIP' : ''}。</div>}
      {skipped > 0 && <div className="note small">本模式会跳过 {skipped} 条已选{mode === 'quests' ? '语言或手册' : 'FTB Quests 任务书'}条目。{mode === 'quests' ? '请另选新建资源包、合入已有资源包或导出汉化 JAR，分别导出这些条目。' : '请另选“任务书配置 ZIP”导出这些条目。'}</div>}
      {mode === 'quests' && <div className="note small">本 ZIP 仅包含被选中的任务书章节 SNBT，不含 pack.mcmeta。下载后先备份游戏实例对应章节，再按目录解压到实例根目录；独立资源包的启用方式不适用于 SNBT 配置。</div>}
      {restriction && <div className="warning-box">{restriction}</div>}
      <label className="field">下载文件名<input value={fileName} disabled={busy} onChange={event => setFileName(event.target.value)}/><small>下载新文件，原 JAR 和 ZIP 不会被原地改写。</small></label>
      {(mode === 'new' || mode === 'merge') && <>
        <div className="form-row"><label className="field">目标游戏版本<select value={target} onChange={event => { setTarget(event.target.value); setConfirmedMismatch(false); if (mode === 'new' && metadata) setRaw(JSON.stringify(metadataForTarget(metadata, TARGETS.find(item => item.value === event.target.value)!), null, 2)); }}>{TARGETS.map(item => <option key={item.value} value={item.value}>{item.label} · 格式 {item.format}{item.modern ? `.${item.minor || 0}` : ''}</option>)}</select><small>模组声明：{project.modInfo.minecraft}。范围不能当成唯一版本。</small></label></div>
        <label className="field">包说明{typeof config?.description === 'string' ? <input value={config.description} onChange={event => changePack('description', event.target.value)}/> : <div className="note small">说明使用文本组件，请在高级配置中编辑，避免丢失原结构。</div>}</label>
        <div className="icon-upload"><div className="pack-icon">{icon || icon === undefined && mode === 'merge' && existingIcon ? <img src={icon || existingIcon} alt="资源包图标"/> : <Package size={30}/>}</div><div><strong>资源包图标</strong><p className="muted small">PNG 图片，建议 128 × 128，最大 1 MiB。</p><label className="button small"><ImagePlus size={14}/>选择图标<input type="file" accept="image/png" className="sr-only" onChange={async event => {
          const file = event.target.files?.[0]; if (!file) return;
          try {
            if (file.size > 1024 * 1024) throw new Error('请选择不超过 1 MiB 的 PNG 图标。');
            const bytes = new Uint8Array(await file.arrayBuffer());
            if (bytes.slice(0, 8).join(',') !== '137,80,78,71,13,10,26,10') throw new Error('所选文件不是有效的 PNG 图片。');
            const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
            setIcon(data); setError('');
          } catch (e) { setError((e as Error).message); }
        }}/></label> <button className="text-button" onClick={() => setIcon(null)}>不使用图标</button>{mode === 'merge' && <button className="text-button" onClick={() => setIcon(undefined)}>保留原图标</button>}</div></div>
        <details><summary>高级配置 · pack.mcmeta</summary><p className="muted small">保留未知字段。修改这里会同步更新基础说明；导入包未修改时保留原配置内容。</p><textarea aria-label="高级资源包配置" className="mono metadata-editor" rows={8} value={raw} onChange={event => { setRaw(event.target.value); setConfirmedMismatch(false); }}/></details>
        {metadataIssues.length > 0 && <div className="error-box" role="alert">{metadataIssues.join(' ')}</div>}
        {mismatch && <div className="warning-box"><strong>资源包格式与所选游戏版本不一致。</strong><p>该目标版本需要格式 {targetFormat}{targetVersion.modern ? `.${targetVersion.minor || 0}` : ''}，当前为 {JSON.stringify(config?.min_format ?? config?.pack_format ?? '未配置')}。</p><button className="button small" onClick={() => { if (metadata && config) { setRaw(JSON.stringify(metadataForTarget(metadata, targetVersion), null, 2)); setConfirmedMismatch(false); } }}>按所选版本更新格式</button><label className="check-line"><input type="checkbox" checked={confirmedMismatch} onChange={event => setConfirmedMismatch(event.target.checked)}/>保留当前高级配置，我已自行确认兼容范围</label></div>}
      </>}
      {(mode === 'new' || mode === 'merge') && <div className="note small">语言格式：{metadata && legacyMetadata(metadata) ? '旧式 .lang' : 'JSON'}，依据最终 pack.mcmeta 生成，写入 {targetLocale}。</div>}
      {mode === 'cfpa' && <>
        <div className="form-row">
          <label className="field">项目名称<input aria-label="CFPA 项目名称" value={slug} disabled={busy} onChange={event => setSlug(event.target.value)}/><small>社区仓库中代表这个模组的文件夹名，取自 CurseForge 或 Modrinth 地址，例如 tinkers-construct；仅在 Modrinth 发布的加 modrinth- 前缀，两个平台都没有的填 1UNKNOWN。这里按命名空间预填，请改成实际的项目名称。</small>{slug && !slugReady && <small className="replace-risk">只能使用字母、数字、点、下划线和连字符，并以字母或数字开头。</small>}</label>
          <label className="field">Minecraft 版本<select aria-label="CFPA Minecraft 版本" value={cfpaVersion} disabled={busy} onChange={event => setCfpaVersion(event.target.value)}>{!CFPA_VERSIONS.some(item => item === cfpaVersion) && <option value={cfpaVersion}>{cfpaVersion || '请选择社区仓库中的版本目录'}</option>}{CFPA_VERSIONS.map(item => <option key={item} value={item}>{item}</option>)}</select><small>社区仓库按大版本分目录，Fabric 版另带 -fabric。已按模组声明（{project.modInfo.minecraft} · {project.modInfo.loader}）预选，请确认。</small></label>
        </div>
        <div className="note small"><div>ZIP 内是 <code>projects/assets/{slug.trim() || '项目名称'}/{cfpaVersion || '版本'}/&lt;命名空间&gt;/lang/{targetLocale}.{project.legacyLanguage ? 'lang' : 'json'}</code>，并附上原模组的 {project.sourceLocale} 语言文件，不含 pack.mcmeta。解压到社区仓库副本的根目录后即可核对并提交 PR；该社区只接收人工校对后的译文，不接收未经校对的机翻。{oldKeys > 0 && `${oldKeys} 条有译文的旧版本条目不写入。`}</div></div>
      </>}
      <section className="export-checks"><div className="section-heading"><h3>本次写入范围</h3><span className="muted small">{new Set(summary.map(item => item.namespace)).size} 个命名空间 · {summary.length} 条译文</span></div><div className="change-counts"><span><b>{summary.filter(item => item.action === '新增').length}</b> 新增</span><span><b>{summary.filter(item => item.action === '覆盖').length}</b> 覆盖</span><span><b>{summary.filter(item => item.action === '保留').length}</b> 保留</span></div>
        {(broken > 0 || missing > 0) && <div className="warning-box small">{broken > 0 && <p>{broken} 条已选译文有问题，必须处理或取消选择。</p>}{missing > 0 && <p>{missing} 条已选原文还没有译文，不会写入本次文件。</p>}<button className="text-button" onClick={() => onSelectValid(exportEntries.filter(entry => !entry.orphan && resolveValue(entry).origin !== 'missing' && validateEntry(entry, undefined, targetLocale).length === 0).map(entry => entry.id), mode)}>仅选择目前可导出的条目</button>{missing > 0 && !broken && <label className="check-line"><input type="checkbox" checked={partialAccepted} onChange={event => setPartialAccepted(event.target.checked)}/>我知道仍有缺项，本次只导出已有译文</label>}</div>}
        <div className="change-table"><table><thead><tr><th>操作</th><th>命名空间 / 翻译键</th><th>将写入的译文</th></tr></thead><tbody>{(showAllChanges ? summary : summary.slice(0, 30)).map(item => <tr key={`${item.namespace}/${item.key}`}><td>{item.action}</td><td><small>{item.namespace}</small><code>{item.key}</code></td><td>{item.value}</td></tr>)}</tbody></table>{!summary.length && <p className="muted">暂无可写入条目，请先完成补译或手动输入。</p>}</div>{summary.length > 30 && <button className="text-button" onClick={() => setShowAllChanges(!showAllChanges)}>{showAllChanges ? '收起' : `查看全部 ${summary.length} 条`}</button>}
      </section>
      {error && <div className="error-box" role="alert">{error}</div>}
      {downloaded && <div className="success-box" role="status"><Check size={18}/><div><strong>文件已生成，下载已交给浏览器。</strong><p>{mode === 'jar' ? '请在单独的游戏实例中验证，沿用原模组的游戏版本和加载器要求。' : mode === 'quests' ? '请先备份游戏实例对应章节，再按目录解压到实例根目录；这是任务书配置，不是需要在资源包列表启用的独立资源包。' : mode === 'cfpa' ? `ZIP 内是 projects/assets/${slug.trim()}/${cfpaVersion}/ 目录。解压到社区仓库副本的根目录，核对差异后按其贡献方针提交 PR；该社区只接收人工校对后的译文。` : `放入游戏实例的 resourcepacks 文件夹，在资源包选项中启用，再选择${targetName}。需要覆盖其他包时放在更高位置。`}</p>{report && <button className="text-button" onClick={() => downloadFile(report.html, report.name, 'text/html;charset=utf-8')}><FileText size={14}/>下载本次审核报告</button>}</div></div>}
      <footer className="modal-actions"><span className="muted small">游戏内加载与显示效果仍需实测。</span><button className="button primary" onClick={startDownload} disabled={busy || !fileName.trim() || !summary.length || broken > 0 || missing > 0 && !partialAccepted || !!noOriginal || !!restriction || metadataIssues.length > 0 || !!mismatch && !confirmedMismatch || mode === 'cfpa' && (!slugReady || !cfpaVersion)}><ArrowDownToLine size={17}/>{busy ? '正在打包…' : mode === 'quests' ? '下载任务书配置 ZIP' : mode === 'jar' ? '下载汉化 JAR' : mode === 'cfpa' ? '下载 CFPA 布局 ZIP' : '下载资源包 ZIP'}</button></footer>
    </div>
  </Modal>;
}
