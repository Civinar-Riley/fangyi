import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ArrowDownToLine, FolderInput, Pause, Play, RotateCcw, Sparkles, Square, Upload } from 'lucide-react';
import type { Entry, GlossaryTerm, Project, ServiceConfig } from '../core/types';
import { discoverQueueInputs, exportQueue, inspectQueueConflicts, type ModQueueItem, type QueueInput } from '../core/modQueue';
import { ModImportQueue } from '../services/modImportQueue';
import { TranslationQueue, type QueueState } from '../services/queue';
import { backupProject, restoreProject } from '../core/storage';
import { loadQueueData, saveQueueData } from '../core/projectDatabase';
import { resolveValue } from '../core/project';
import { validateEntry } from '../core/validation';
import { defaultMetadata, TARGETS } from '../core/versions';
import { targetLocaleOf } from '../core/locales';
import { endpoint } from '../services/translation';
import { loadTerms } from '../services/settings';
import { effectiveTerms } from '../services/glossary';
import { Modal, downloadFile } from './Modal';
import { TranslationConfirmation, type TrialResult } from './TranslationConfirmation';
import './modQueue.css';

const storageKey = 'fangyi-mod-queue-v1';
const statusNames = { pending: '等待读取', reading: '正在读取', ready: '可以校对', error: '读取失败', cancelled: '已取消读取' };

function serialize(items: ModQueueItem[]) {
  return JSON.stringify({ schemaVersion: 1, items: items.map(item => ({ ...item, project: item.project ? JSON.parse(backupProject(item.project)) : undefined })) });
}

function restore(text: string): ModQueueItem[] {
  const value = JSON.parse(text);
  if (value?.schemaVersion !== 1 || !Array.isArray(value.items)) throw new Error('不是支持的多模组队列备份。');
  const ids = new Set<string>();
  return value.items.map((item: ModQueueItem) => {
    if (!item || typeof item.id !== 'string' || ids.has(item.id) || typeof item.name !== 'string' || typeof item.path !== 'string') throw new Error('队列备份中的模组信息不完整或重复。');
    ids.add(item.id);
    const project = item.project ? restoreProject(JSON.stringify(item.project)) : undefined;
    return { id: item.id, name: item.name, path: item.path, selected: item.selected === true, project, status: project ? 'ready' : 'error', error: project ? undefined : typeof item.error === 'string' ? item.error : '原文件未保存在浏览器，请重新选择文件后读取。' } as ModQueueItem;
  });
}

function initialQueue() {
  try { const text = localStorage.getItem(storageKey); return { items: text ? restore(text) : [], error: '' }; }
  catch (error) { return { items: [] as ModQueueItem[], error: '多模组队列未能恢复：' + (error as Error).message }; }
}

export interface ModQueueHandle {
  addFiles(files: File[]): void;
  clear(): Promise<void>;
  backup(): void;
}
interface Props {
  project: Project | null;
  config: ServiceConfig;
  terms: GlossaryTerm[];
  targetLocale: string;
  disabled: boolean;
  reuse(project: Project): Project;
  onOpen(project: Project): void;
  onRemember(project: Project, entry: Entry, value: string): void;
  onError(message: string): void;
  onNotice(message: string): void;
  onActivity(active: boolean): void;
}
interface Confirmation {
  entries: Entry[];
  originals: Map<string, { itemId: string; entry: Entry }>;
  sourceLocale: string;
  targetLocale: string;
  config: ServiceConfig;
  terms: GlossaryTerm[];
}

export const ModQueuePanel = forwardRef<ModQueueHandle, Props>(function ModQueuePanel(props, ref) {
  const [initial] = useState(initialQueue);
  const [items, setItems] = useState(initial.items);
  const itemsRef = useRef(items);
  const allowSave = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const writes = useRef(Promise.resolve());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearing = useRef(false);
  const savedItems = useRef<ModQueueItem[] | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [storageError, setStorageError] = useState(initial.error);
  const [migrationWarning, setMigrationWarning] = useState('');
  const [pending, setPending] = useState<{ inputs: QueueInput[]; target: string }>();
  const [sourceLocale, setSourceLocale] = useState('en_us');
  const [importState, setImportState] = useState('idle');
  const [scanning, setScanning] = useState(false);
  const importer = useRef<ModImportQueue | undefined>(undefined);
  const importers = useRef(new Map<string, ModImportQueue>());
  const worker = useRef<TranslationQueue | undefined>(undefined);
  const runId = useRef(0);
  const [translationState, setTranslationState] = useState<QueueState>('idle');
  const [currentName, setCurrentName] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [mode, setMode] = useState<'combined' | 'separate'>('combined');
  const [target, setTarget] = useState(TARGETS[0].value);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [allowPartial, setAllowPartial] = useState(false);
  const [exporting, setExporting] = useState(false);
  const filesInput = useRef<HTMLInputElement>(null);
  const packInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const backupInput = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const reading = scanning || importState === 'running' || importState === 'paused';
  const translating = ['running', 'cooldown', 'paused'].includes(translationState);
  const active = reading || translating || !!confirmation || exporting;
  lock.current = !loaded || active || props.disabled || !!pending;
  useEffect(() => { callbacks.current.onActivity(!loaded || active || !!pending); }, [loaded, active, pending]);

  const publish = (next: ModQueueItem[]) => {
    itemsRef.current = next;
    setItems(next);
  };
  const changeProject = (itemId: string, project: Project, syncEditor = true) => {
    publish(itemsRef.current.map(item => item.id === itemId ? { ...item, project } : item));
    if (syncEditor && callbacks.current.project?.id === project.id) callbacks.current.onOpen(project);
  };
  useEffect(() => {
    if (!props.project) return;
    const item = itemsRef.current.find(item => item.project?.id === props.project!.id);
    if (item && item.project !== props.project) changeProject(item.id, props.project, false);
  }, [props.project]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = await loadQueueData();
        const restored = saved === null ? initial.items : restore(saved);
        if (saved === null && initial.error) throw new Error(initial.error);
        if (saved === null && restored.length) await saveQueueData(serialize(restored));
        let warning = '';
        if (saved === null) {
          try { localStorage.removeItem(storageKey); }
          catch { warning = '队列已转存，但旧队列记录未能清理；请下载队列备份。'; }
        } else if (initial.items.length || initial.error) warning = '已读取 IndexedDB 队列；另有旧队列记录未覆盖当前数据，可先备份旧队列再清理。';
        if (cancelled) return;
        itemsRef.current = restored; savedItems.current = restored; setItems(restored);
        allowSave.current = true;
        setStorageError(''); setMigrationWarning(warning);
      } catch (error) {
        if (!cancelled) setStorageError('多模组队列未能读取或转存：' + (error as Error).message + ' 当前页面的队列仍可备份。');
      } finally { if (!cancelled) setLoaded(true); }
    })();
    return () => { cancelled = true; };
  }, []);
  const persist = () => {
    if (!allowSave.current || clearing.current) return Promise.resolve();
    const snapshot = itemsRef.current;
    const result = writes.current.then(() => saveQueueData(snapshot.length ? serialize(snapshot) : null));
    writes.current = result.catch(() => {});
    return result.then(() => { savedItems.current = snapshot; setStorageError(''); }).catch(error => {
      setStorageError('多模组队列保存失败：' + (error as Error).message + ' 请下载整个队列备份后再刷新或离开页面。');
    });
  };
  useEffect(() => {
    if (!loaded) return;
    const save = () => { void persist(); };
    saveTimer.current = setTimeout(save, 350);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (itemsRef.current.length && itemsRef.current !== savedItems.current) {
        event.preventDefault(); event.returnValue = ''; save();
      }
    };
    const hidden = () => { if (document.visibilityState === 'hidden') save(); };
    window.addEventListener('pagehide', save);
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('visibilitychange', hidden);
    return () => { clearTimeout(saveTimer.current); window.removeEventListener('pagehide', save); window.removeEventListener('beforeunload', beforeUnload); document.removeEventListener('visibilitychange', hidden); };
  }, [items, loaded]);
  useEffect(() => () => { runId.current++; importer.current?.cancel(); worker.current?.cancel(); }, []);

  const backup = () => downloadFile(serialize(itemsRef.current), '方译-多模组队列.json', 'application/json');
  const addFiles = async (files: File[]) => {
    if (!files.length || lock.current) return;
    lock.current = true;
    setScanning(true);
    try {
      const inputs = await discoverQueueInputs(files);
      if (!inputs.length) throw new Error('没有找到支持的模组或文本。请选择 JAR、整合包 ZIP，或包含 mods、kubejs、任务书章节的实例目录。清单中的下载依赖不会自动下载。');
      setPending({ inputs, target: callbacks.current.targetLocale });
    } catch (error) { callbacks.current.onError((error as Error).message); }
    finally { setScanning(false); }
  };
  useImperativeHandle(ref, () => ({
    addFiles: files => { void addFiles(files); },
    backup,
    clear: async () => {
      clearing.current = true;
      clearTimeout(saveTimer.current);
      try {
        const result = writes.current.then(() => saveQueueData(null));
        writes.current = result.catch(() => {});
        await result;
        localStorage.removeItem(storageKey);
        allowSave.current = true;
        runId.current++; importer.current?.cancel(); worker.current?.cancel();
        importer.current = undefined; importers.current.clear();
        setPending(undefined); setConfirmation(undefined); setImportState('idle'); setTranslationState('idle');
        const empty: ModQueueItem[] = [];
        savedItems.current = empty; publish(empty); setStorageError(''); setMigrationWarning('');
      } finally { clearing.current = false; }
    },
  }));

  const startImport = () => {
    if (!pending) return;
    const current = new ModImportQueue(pending.inputs, {
      sourceLocale, targetLocale: pending.target,
      reuse: project => callbacks.current.reuse(project),
      onItem: item => {
        importers.current.set(item.id, current);
        const exists = itemsRef.current.some(previous => previous.id === item.id);
        publish(exists ? itemsRef.current.map(previous => previous.id === item.id ? item : previous) : [...itemsRef.current, item]);
      },
      onState: state => setImportState(state),
    });
    importer.current = current;
    publish([...itemsRef.current, ...current.items]);
    setPending(undefined);
    setChoices({}); setAllowPartial(false);
    void current.start().catch(error => callbacks.current.onError((error as Error).message));
  };

  const prepareTranslation = (retry = false) => {
    try {
      endpoint(props.config);
      if (!props.config.model.trim()) throw new Error('请先在翻译服务中填写模型名称。');
      const selected = itemsRef.current.filter(item => item.selected && item.project);
      if (!selected.length) throw new Error('请先选择至少一个已经读取成功的模组。');
      const languages = new Set(selected.map(item => JSON.stringify([item.project!.sourceLocale, targetLocaleOf(item.project!)])));
      if (languages.size !== 1) throw new Error('所选模组的源语言或目标语言不同，请按翻译方向分别选择处理。');
      const originals = new Map<string, { itemId: string; entry: Entry }>();
      const entries: Entry[] = [];
      for (const item of selected) {
        const project = props.reuse(item.project!);
        changeProject(item.id, project);
        for (const entry of project.entries.filter(entry => entry.selected && !entry.orphan && entry.source.trim() && (retry ? entry.status === 'error' : resolveValue(entry).origin === 'missing'))) {
          if (resolveValue(entry).origin !== 'missing') continue;
          const id = JSON.stringify([item.id, entry.id]);
          originals.set(id, { itemId: item.id, entry: { ...entry } });
          entries.push({ ...entry, id });
        }
      }
      if (!entries.length) { props.onNotice('所选队列范围没有需要补译的缺项。'); return; }
      setConfirmation({ entries, originals, sourceLocale: selected[0].project!.sourceLocale, targetLocale: targetLocaleOf(selected[0].project!), config: { ...props.config }, terms: (props.targetLocale === targetLocaleOf(selected[0].project!) ? props.terms : effectiveTerms(loadTerms(targetLocaleOf(selected[0].project!)), targetLocaleOf(selected[0].project!))).map(term => ({ ...term })) });
    } catch (error) { props.onError((error as Error).message); }
  };
  const canWrite = (approved: Confirmation, entry: Entry) => {
    const original = approved.originals.get(entry.id);
    const project = itemsRef.current.find(item => item.id === original?.itemId)?.project;
    const current = project?.entries.find(item => item.id === original?.entry.id);
    return !!current && !current.orphan && current.selected && current.source === original!.entry.source
      && current.manual === original!.entry.manual && current.preferred === original!.entry.preferred
      && resolveValue(current).origin === 'missing';
  };
  const patch = (approved: Confirmation, entry: Entry, changes: Partial<Entry>) => {
    const original = approved.originals.get(entry.id);
    const project = itemsRef.current.find(item => item.id === original?.itemId)?.project;
    if (!original || !project) return;
    changeProject(original.itemId, { ...project, updatedAt: new Date().toISOString(), entries: project.entries.map(item => item.id === original.entry.id ? { ...item, ...changes } : item) });
  };
  const applyResults = (approved: Confirmation, results: TrialResult[]) => {
    for (const result of results) {
      if (result.translation === undefined || !canWrite(approved, result.entry)) continue;
      const original = approved.originals.get(result.entry.id)!;
      const project = itemsRef.current.find(item => item.id === original.itemId)!.project!;
      callbacks.current.onRemember(project, original.entry, result.translation);
      patch(approved, result.entry, { machine: result.translation, status: 'done', error: undefined, sourceChanged: false, previousSource: undefined });
    }
  };
  const startTranslation = async (approved: Confirmation, entries: Entry[], results: TrialResult[]) => {
    const token = ++runId.current;
    setTranslationState('running'); setConfirmation(undefined);
    applyResults(approved, results);
    const grouped = new Map<string, Entry[]>();
    for (const entry of entries) {
      const id = approved.originals.get(entry.id)!.itemId;
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id)!.push(entry);
    }
    for (const [itemId, candidates] of grouped) {
      if (runId.current !== token) return;
      const item = itemsRef.current.find(item => item.id === itemId);
      if (!item?.project) continue;
      changeProject(itemId, callbacks.current.reuse(item.project));
      const missing = candidates.filter(entry => canWrite(approved, entry));
      if (!missing.length) continue;
      setCurrentName(item.name);
      await new Promise<void>(resolve => {
        const current = new TranslationQueue(approved.config, approved.terms, approved.sourceLocale, {
          canWrite: entry => runId.current === token && canWrite(approved, entry),
          onStart: entry => patch(approved, entry, { status: 'running', error: undefined }),
          onSuccess: (entry, value) => applyResults(approved, [{ entry, translation: value }]),
          onError: (entry, error) => patch(approved, entry, { status: 'error', error }),
          onReset: entry => {
            const original = approved.originals.get(entry.id)!;
            const value = itemsRef.current.find(item => item.id === original.itemId)?.project?.entries.find(item => item.id === original.entry.id);
            if (value?.status === 'running') patch(approved, entry, { status: resolveValue(value).origin === 'missing' ? 'pending' : 'done', error: undefined });
          },
          onState: state => {
            if (runId.current === token && state !== 'complete') setTranslationState(state);
            if (state === 'complete' || state === 'cancelled') resolve();
          },
          onBatchFallback: () => callbacks.current.onNotice('批量响应无法对应条目，当前模组已改为逐条翻译。'),
        }, undefined, undefined, approved.targetLocale);
        worker.current = current;
        current.start(missing);
      });
    }
    if (runId.current === token) {
      setTranslationState('complete'); setCurrentName('');
      callbacks.current.onNotice('多模组补译已结束，成功译文已保留；失败条目可单独重试。');
    }
  };

  const chosen = items.filter(item => item.selected);
  const ready = chosen.filter(item => item.project);
  const missing = ready.reduce((count, item) => count + item.project!.entries.filter(entry => entry.selected && !entry.orphan && resolveValue(entry).origin === 'missing').length, 0);
  const invalid = ready.reduce((count, item) => count + item.project!.entries.filter(entry => entry.selected && resolveValue(entry).origin !== 'missing' && validateEntry(entry, undefined, targetLocaleOf(item.project!)).length).length, 0);
  const quests = ready.reduce((count, item) => count + item.project!.entries.filter(entry => entry.selected && entry.ftbQuest).length, 0);
  const partial = missing > 0 || invalid > 0 || chosen.some(item => !item.project) || mode === 'combined' && quests > 0;
  const outputItems = ready.map(item => ({ ...item, project: { ...item.project!, entries: item.project!.entries.map(entry => ({ ...entry, selected: entry.selected && (!allowPartial || !validateEntry(entry, undefined, targetLocaleOf(item.project!)).length) && (mode !== 'combined' || !entry.ftbQuest) })) } }));
  const conflicts = mode === 'combined' ? inspectQueueConflicts(outputItems) : [];
  const exportFiles = async () => {
    setExporting(true);
    try {
      const version = TARGETS.find(item => item.value === target)!;
      const data = await exportQueue(outputItems, { mode, metadata: defaultMetadata('方译多模组汉化', version.format, version.minor || 0), choices });
      downloadFile(data, mode === 'combined' ? '方译-合并资源包.zip' : '方译-分包汉化.zip', 'application/zip');
      props.onNotice('队列导出已下载，请在游戏中检查覆盖顺序和实际显示。');
    } catch (error) { props.onError((error as Error).message); }
    finally { setExporting(false); }
  };

  return <section className="mod-queue panel" aria-label="多模组队列">
    <div className="mod-queue-heading"><div><h2>多模组队列</h2><p className="muted small">每个包独立保存进度，按顺序处理；可以逐包校对，也可以合并资源包。</p></div><div className="mod-queue-actions">
      <button className="button small" disabled={!loaded || active || props.disabled || !!pending} onClick={() => filesInput.current?.click()}><Upload size={14}/>添加多个模组</button>
      <button className="button small" disabled={!loaded || active || props.disabled || !!pending} onClick={() => packInput.current?.click()}><FolderInput size={14}/>导入整合包 ZIP</button>
      <button className="button small" disabled={!loaded || active || props.disabled || !!pending} onClick={() => { if (directoryInput.current && 'webkitdirectory' in directoryInput.current) directoryInput.current.click(); else props.onError('当前浏览器不支持选择整个目录，请使用“添加多个模组”选择 mods 中的 JAR。'); }}><FolderInput size={14}/>选择游戏目录</button>
    </div></div>
    <input ref={filesInput} type="file" multiple accept=".jar" className="sr-only" aria-label="上传多个模组 JAR" onChange={event => { void addFiles(Array.from(event.target.files || [])); event.target.value = ''; }}/>
    <input ref={packInput} type="file" multiple accept=".zip" className="sr-only" aria-label="上传整合包 ZIP" onChange={event => { void addFiles(Array.from(event.target.files || [])); event.target.value = ''; }}/>
    <input ref={directoryInput} type="file" multiple {...{ webkitdirectory: '' }} className="sr-only" aria-label="选择游戏目录" onChange={event => { void addFiles(Array.from(event.target.files || [])); event.target.value = ''; }}/>
    <input ref={backupInput} type="file" accept=".json" className="sr-only" aria-label="恢复多模组队列备份" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = '';
      if (!file || lock.current) return;
      void file.text().then(text => {
        const restored = restore(text);
        const idMap = new Map(restored.map(item => [item.id, crypto.randomUUID()]));
        publish([...itemsRef.current, ...restored.map(item => ({ ...item, id: idMap.get(item.id)!, project: item.project ? { ...item.project, id: crypto.randomUUID() } : undefined }))]);
        props.onNotice('队列备份已追加恢复，现有模组保持原样。');
      }).catch(error => props.onError((error as Error).message));
    }}/>
    {!loaded && <p role="status">正在读取本机队列…</p>}
    {(storageError || migrationWarning) && <div className="warning-box" role="alert"><p>{storageError || migrationWarning}</p><button className="button small" onClick={backup}>备份整个队列</button>{initial.items.length > 0 && <button className="button small" onClick={() => downloadFile(serialize(initial.items), '方译-旧多模组队列.json', 'application/json')}>备份旧队列</button>}</div>}
    {scanning && <p role="status">正在识别所选文件和整合包内容…</p>}
    {items.length > 0 && <>
      <div className="mod-queue-toolbar"><strong>{items.length} 个包 · {items.filter(item => item.project).length} 个读取成功 · 已选择 {chosen.length} 个</strong><div className="mod-queue-actions">
        {reading && !scanning && <><button className="button small" onClick={() => importState === 'paused' ? importer.current?.resume() : importer.current?.pause()}>{importState === 'paused' ? <Play size={14}/> : <Pause size={14}/>}{importState === 'paused' ? '继续读取' : '暂停读取'}</button><button className="button small" onClick={() => importer.current?.cancel()}><Square size={12}/>取消未读取</button></>}
        <button className="text-button" onClick={backup}><ArrowDownToLine size={14}/>备份整个队列</button>
      </div></div>
      <div className="mod-queue-list" role="list" aria-label="模组处理列表">{items.map(item => {
        const project = item.project;
        const entries = project?.entries.filter(entry => !entry.orphan) || [];
        const done = entries.filter(entry => resolveValue(entry).origin !== 'missing').length;
        const errors = entries.filter(entry => entry.status === 'error').length;
        return <article className="mod-queue-item" role="listitem" key={item.id}>
          <input type="checkbox" aria-label={`选择模组 ${item.name}`} checked={item.selected} disabled={!loaded || active || props.disabled || !!pending} onChange={event => { publish(itemsRef.current.map(current => current.id === item.id ? { ...current, selected: event.target.checked } : current)); setChoices({}); setAllowPartial(false); }}/>
          <div className="mod-queue-info"><strong>{item.name}</strong><small title={item.path}>{item.path}</small><span>{project ? `${done} / ${entries.length} 条已有译文 · ${project.sourceLocale} → ${targetLocaleOf(project)}${errors ? ` · ${errors} 条翻译失败` : ''}` : statusNames[item.status]}</span>{item.error && <p className="mod-queue-error" role="alert">{item.error}</p>}</div>
          {project ? <button className="button small" disabled={!loaded || active || props.disabled || !!pending} onClick={() => props.onOpen(project)}>{props.project?.id === project.id ? '正在校对' : '打开校对'}</button> : (item.status === 'error' || item.status === 'cancelled') && <button className="button small" disabled={!loaded || active || props.disabled || !importers.current.has(item.id)} onClick={() => { const current = importers.current.get(item.id)!; importer.current = current; void current.retry(item.id).catch(error => props.onError((error as Error).message)); }}><RotateCcw size={14}/>重试读取</button>}
        </article>;
      })}</div>
      <div className="mod-queue-toolbar"><div><strong>{translating ? `${translationState === 'paused' ? '已暂停' : translationState === 'cooldown' ? '限流等待后继续' : '正在翻译'} · ${currentName}` : translationState === 'complete' ? '本轮队列补译已结束' : '连续补译所选模组'}</strong><p className="muted small">沿用词典与翻译记忆，发送前确认范围；人工修改优先保留。</p></div><div className="mod-queue-actions">{translating ? <><button className="button small" onClick={() => translationState === 'paused' ? worker.current?.resume() : worker.current?.pause()}>{translationState === 'paused' ? <Play size={14}/> : <Pause size={14}/>}{translationState === 'paused' ? '继续队列翻译' : '暂停队列翻译'}</button><button className="button small" onClick={() => { runId.current++; worker.current?.cancel(); setTranslationState('cancelled'); setCurrentName(''); }}><Square size={12}/>取消队列剩余翻译</button></> : <><button className="text-button" disabled={!loaded || active || props.disabled || !!pending} onClick={() => prepareTranslation(true)}>重试队列失败项</button><button className="button primary small" disabled={!loaded || active || props.disabled || !!pending || !ready.length} onClick={() => prepareTranslation()}><Sparkles size={14}/>补译队列缺项</button></>}</div></div>
      <details className="mod-queue-export"><summary>队列导出 · 合并资源包或分别打包</summary><div className="stack">
        <label className="field">导出方式<select aria-label="队列导出方式" value={mode} onChange={event => { setMode(event.target.value as typeof mode); setChoices({}); setAllowPartial(false); }}><option value="combined">合并为一个资源包</option><option value="separate">各包单独导出并打包 ZIP</option></select></label>
        <label className="field">游戏版本<select aria-label="队列资源包游戏版本" value={target} onChange={event => setTarget(event.target.value)}>{TARGETS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <p className="muted small">本次选择 {ready.length} 个已读取包；{missing} 条缺译，{invalid} 条检查未通过。分包 ZIP 内的任务书为独立配置 ZIP，使用前请备份游戏章节。</p>
        {partial && <label className="check-line"><input type="checkbox" checked={allowPartial} onChange={event => setAllowPartial(event.target.checked)}/>我确认仅导出通过检查的已有译文；未读取、缺译和检查失败的条目不包含在内{mode === 'combined' && quests > 0 ? '，任务书章节另用分包导出' : ''}。</label>}
        {conflicts.length > 0 && <div className="warning-box"><strong>{conflicts.length} 处输出冲突，请选择采用哪个模组</strong>{conflicts.map(conflict => <label className="field" key={conflict.id}><span className="mono">{conflict.path}</span><small>{conflict.description}</small><select aria-label={`冲突来源 ${conflict.path}`} value={choices[conflict.id] || ''} onChange={event => setChoices(current => ({ ...current, [conflict.id]: event.target.value }))}><option value="">请选择来源</option>{conflict.choices.map(choice => <option key={choice.itemId} value={choice.itemId}>{choice.name}</option>)}</select></label>)}</div>}
        <button className="button primary" disabled={!loaded || active || props.disabled || !!pending || !ready.length || partial && !allowPartial || conflicts.some(conflict => !choices[conflict.id])} onClick={() => void exportFiles()}><ArrowDownToLine size={16}/>{exporting ? '正在导出…' : '下载队列汉化文件'}</button>
      </div></details>
    </>}
    <div className="mod-queue-footnote"><span>目录只读取所选实例的 mods、KubeJS 语言和任务书章节；ZIP 清单依赖不会联网下载。</span><button className="text-button" disabled={!loaded || active || props.disabled || !!pending} onClick={() => backupInput.current?.click()}>恢复队列备份</button></div>
    {pending && <Modal title="确认多模组导入" onClose={() => setPending(undefined)}><div className="modal-body stack"><p>将追加 {pending.inputs.length} 个包；当前工作台和队列结果会保留。每个包按顺序读取，单个失败后继续其他包。</p><label className="field">本批源语言<input aria-label="确认队列源语言" value={sourceLocale} onChange={event => setSourceLocale(event.target.value.trim().toLowerCase())}/><small>通常为 en_us。任务书没有语言标记，请按实际文字确认；没有该源语言的模组会单独提示失败。</small></label><p>目标语言：{pending.target}</p><details><summary>查看将读取的文件</summary>{pending.inputs.map((input, index) => <p className="mono small" key={index}>{input.path}</p>)}</details><footer className="modal-actions"><button className="button" onClick={() => setPending(undefined)}>取消</button><button className="button primary" disabled={!/^[a-z]{2,3}_[a-z0-9]{2,8}$/.test(sourceLocale) || sourceLocale === pending.target} onClick={startImport}>确认并加入队列</button></footer></div></Modal>}
    {confirmation && <TranslationConfirmation entries={confirmation.entries} replace={false} config={confirmation.config} terms={confirmation.terms} sourceLocale={confirmation.sourceLocale} targetLocale={confirmation.targetLocale} onClose={() => setConfirmation(undefined)} onStart={(entries, results) => { void startTranslation(confirmation, entries, results); }} onApply={results => { applyResults(confirmation, results); setConfirmation(undefined); }}/>}
  </section>;
});
