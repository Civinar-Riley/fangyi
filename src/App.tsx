import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowRight, BookOpen, Boxes, Check, CheckCheck, ChevronRight, CircleHelp, Database, FileArchive, FolderInput, Github, Globe2, HardDrive, Languages, LayoutGrid, LoaderCircle, Moon, Pause, Play, Plus, RotateCcw, Settings2, ShieldCheck, Sparkles, Square, Sun, Trash2, Upload, X } from 'lucide-react';
import type { Archive, Entry, GlossaryTerm, Project, ServiceConfig } from './core/types';
import { readMod, readPack, sourceLocales } from './core/archives';
import { createProject, matchesOriginal, mergePack, resolveValue } from './core/project';
import { backupProject, LEGACY_PROJECT_KEY, loadLegacyProject, restoreProject } from './core/storage';
import { getProject } from './core/projectDatabase';
import { useProjectLibrary } from './hooks/useProjectLibrary';
import { ProjectsDialog } from './components/Projects';
import { entryWarnings, validateEntry } from './core/validation';
import { EditorHistory, applyChanges, captureChanges } from './core/editorHistory';
import { effectiveTerms } from './services/glossary';
import { clearKey, loadConfig, loadTerms, saveConfig, saveTerms } from './services/settings';
import { endpoint } from './services/translation';
import { TranslationQueue, type QueueState } from './services/queue';
import { Editor, type EntryEdit, type EditorHistoryState } from './components/Editor';
import { ExportDialog } from './components/Export';
import { GlossarySettings, ServiceSettings } from './components/Settings';
import { Help } from './components/Help';
import { ReferenceSettings } from './components/ReferenceSettings';
import { loadDictionaries, saveDictionaries, type Dictionary } from './services/dictionary';
import { TranslationMemory } from './services/memory';
import { applyReuse } from './services/reuse';
import { downloadFile, Modal } from './components/Modal';
import { TranslationConfirmation, type TrialResult } from './components/TranslationConfirmation';
import { providerName } from './services/providers';
import { languageName, targetLocaleOf, TARGET_LOCALES, validLocale } from './core/locales';
import { archiveEntryValue, patchouliPath } from './core/patchouli';
import { ModQueuePanel, type ModQueueHandle } from './components/ModQueue';

function boot() {
  const errors: string[] = [];
  let project: Project | null = null;
  let dictionaries: { personal?: Dictionary; community?: Dictionary } = {};
  let memory: TranslationMemory | undefined;
  try { project = loadLegacyProject(); } catch (e) { errors.push((e as Error).message); }
  try { dictionaries = loadDictionaries(); } catch (e) { errors.push((e as Error).message); }
  try { memory = new TranslationMemory(); } catch (e) { errors.push((e as Error).message); }
  if (project && !errors.length) project = applyReuse(project, dictionaries.personal, dictionaries.community, memory);
  return { project, dictionaries, memory, error: errors.join('\n') };
}

function Cube({ small = false }: { small?: boolean }) {
  return <svg className="grass-block" viewBox="0 0 48 48" width={small ? 30 : 60} height={small ? 30 : 60} shapeRendering="crispEdges" aria-hidden="true">
    <path className="dirt-light" d="m2 13 22 11v23L2 36Z"/>
    <path className="dirt-dark" d="m24 24 22-11v23L24 47Z"/>
    <path className="grass-side" d="m2 13 22 11v9l-5-2.5v-4l-5-2.5v5L9 26.5v-5l-4-2v4L2 22Z"/>
    <path className="grass-deep" d="m24 24 22-11v9l-4 2v-4l-5 2.5v5l-5 2.5v-4l-4 2v4l-4 2Z"/>
    <path className="grass-top" d="M24 2 46 13 24 24 2 13Z"/>
    <path className="grass-light" d="m15 8 5-2.5 5 2.5-5 2.5Zm15 2 5-2.5 5 2.5-5 2.5ZM8 13l5-2.5 5 2.5-5 2.5Zm12 5 5-2.5 5 2.5-5 2.5Z"/>
    <path className="grass-deep" d="m23 11 4-2 4 2-4 2Zm12 4 4-2 4 2-4 2Zm-22 2 3-1.5 3 1.5-3 1.5Z"/>
    <path className="dirt-speck" d="M6 27h4v3H6Zm7 7h4v4h-4Zm6 5h3v4h-3Zm14-7h4v3h-4Zm7-5h3v4h-3ZM27 40h4v3h-4Z"/>
    <path className="stone-speck" d="M4 33h4v2H4Zm14-2h3v3h-3Zm19 6h4v2h-4Z"/>
  </svg>;
}

export default function App() {
  const initial = useMemo(boot, []);
  const libraries = useRef({ dictionaries: initial.dictionaries, memory: initial.memory });
  const library = useProjectLibrary(initial.project, value => applyReuse(value, libraries.current.dictionaries.personal, libraries.current.dictionaries.community, libraries.current.memory));
  const { project, projectRef, savedAt, saveError } = library;
  const storageBusy = library.loading || library.changing;
  const [draftName, setDraftName] = useState('');
  const [targetChoice, setTargetChoice] = useState(initial.project ? targetLocaleOf(initial.project) : 'zh_cn');
  const [pendingTarget, setPendingTarget] = useState('');
  const [customTarget, setCustomTarget] = useState('');
  const nextTarget = pendingTarget === 'custom' ? customTarget : pendingTarget;
  const targetLocale = project ? targetLocaleOf(project) : targetChoice;
  const [dictionaries, setDictionaries] = useState(initial.dictionaries);
  const [memorySize, setMemorySize] = useState(initial.memory?.size || 0);
  const [memoryError, setMemoryError] = useState('');
  const [mod, setMod] = useState<Archive>();
  const [pack, setPack] = useState<Archive>();
  const [config, setConfig] = useState<ServiceConfig>(loadConfig);
  const [terms, setTerms] = useState<GlossaryTerm[]>(() => loadTerms(targetLocale));
  const glossary = useMemo(() => effectiveTerms(terms, targetLocale), [terms, targetLocale]);
  useEffect(() => { setTerms(loadTerms(targetLocale)); }, [targetLocale]);
  const [modal, setModalState] = useState<'service' | 'glossary' | 'help' | 'export' | 'clear' | 'cancel-task' | 'references' | 'projects' | null>(null);
  const [pendingMod, setPendingMod] = useState<Archive>();
  const [pendingPack, setPendingPack] = useState<Archive>();
  const [pendingRestore, setPendingRestore] = useState<Project>();
  const [sourceChoice, setSourceChoice] = useState('');
  const [reuse, setReuse] = useState(true);
  const [busy, setBusy] = useState('');
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState(initial.error);
  const [notice, setNotice] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const [dragging, setDragging] = useState(false);
  const [queueState, setQueueState] = useState<QueueState>('idle');
  const [retryAt, setRetryAt] = useState(0);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const translationActive = queueState === 'running' || queueState === 'cooldown' || queueState === 'paused';
  const translationSending = queueState === 'running' || queueState === 'cooldown';
  const [confirmation, setConfirmation] = useState<{ entries: Entry[]; replace: boolean; projectId: string; revisions: Map<string, number> }>();
  const queue = useRef<TranslationQueue | undefined>(undefined);
  const revisions = useRef(new Map<string, number>());
  const modInput = useRef<HTMLInputElement>(null);
  const modQueue = useRef<ModQueueHandle>(null);
  const [modQueueActive, setModQueueActive] = useState(false);
  const setModal = (value: typeof modal) => {
    if (storageBusy) return;
    if (value === 'projects' && (translationActive || busy || confirmation || pendingMod || pendingPack || pendingRestore || pendingTarget)) { setNotice('请先完成或取消当前操作，再切换项目。'); return; }
    if (modQueueActive && value && value !== 'help') { setNotice('请先完成或取消队列操作，再切换设置或清理任务。'); return; }
    setModalState(value);
  };
  const questInput = useRef<HTMLInputElement>(null);
  const packInput = useRef<HTMLInputElement>(null);
  const backupInput = useRef<HTMLInputElement>(null);
  const [clearSavedKey, setClearSavedKey] = useState(true);
  const activeEntries = project?.entries.filter(entry => !entry.orphan) || [];
  const originalIsJar = project ? /\.jar$/i.test(project.modFile.name) : true;
  const availableProjectLocales = mod ? sourceLocales(mod) : project?.locales || [];
  const pendingLocales = pendingMod ? sourceLocales(pendingMod).filter(locale => locale !== targetLocale) : [];
  const stats = useMemo(() => {
    const current = project?.entries.filter(entry => !entry.orphan) || [];
    const missing = current.filter(entry => resolveValue(entry).origin === 'missing').length;
    const issues = current.filter(entry => entry.status === 'error' || resolveValue(entry).origin !== 'missing' && (validateEntry(entry, glossary, targetLocale).length > 0 || entryWarnings(entry, glossary, targetLocale).length > 0)).length;
    const done = current.filter(entry => resolveValue(entry).origin !== 'missing' && validateEntry(entry, glossary, targetLocale).length === 0).length;
    return { total: current.length, missing, issues, done, coverage: current.length ? Math.round(done / current.length * 100) : 0 };
  }, [project, glossary, targetLocale]);

  const commit = useCallback((value: Project | null | ((current: Project) => Project)) => {
    const previous = projectRef.current;
    const next = typeof value === 'function' ? previous ? value(previous) : null : value;
    const { dictionaries, memory } = libraries.current;
    const updated = next ? { ...applyReuse(next, dictionaries.personal, dictionaries.community, memory), updatedAt: new Date().toISOString() } : null;
    library.update(updated);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#22262c' : '#d7d5c9');
  }, [theme]);
  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    try { localStorage.setItem('fangyi-theme', next); }
    catch { setNotice('主题已切换；浏览器未允许保存偏好，刷新后将恢复亮色。'); }
  };
  useEffect(() => { if (!notice) return; const id = setTimeout(() => setNotice(''), 6500); return () => clearTimeout(id); }, [notice]);
  useEffect(() => { setSlow(false); if (!busy) return; const id = setTimeout(() => setSlow(true), 15000); return () => clearTimeout(id); }, [busy]);
  useEffect(() => () => queue.current?.cancel(), []);
  useEffect(() => {
    if (queueState !== 'cooldown') { setCooldownSeconds(0); return; }
    const update = () => setCooldownSeconds(Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [queueState, retryAt]);

  // 撤销历史按任务分别留在当前页面；不写入任务备份。
  const histories = useRef(new Map<string, EditorHistory>());
  const [historyState, setHistoryState] = useState<EditorHistoryState>({ canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' });
  const historyOf = (id: string) => {
    let history = histories.current.get(id);
    if (!history) { history = new EditorHistory(); histories.current.set(id, history); }
    return history;
  };
  const syncHistory = () => {
    const history = projectRef.current ? histories.current.get(projectRef.current.id) : undefined;
    setHistoryState({ canUndo: !!history?.canUndo, canRedo: !!history?.canRedo, undoLabel: history?.undoLabel || '', redoLabel: history?.redoLabel || '' });
  };
  useEffect(() => { syncHistory(); }, [project?.id]);
  const dropHistory = (id?: string) => { if (id) histories.current.delete(id); syncHistory(); };
  const references = useMemo(() => ({ ...dictionaries, memory: libraries.current.memory }), [dictionaries, memorySize]);

  const rememberAll = (items: { entry: Entry; target: string; kind: 'manual' | 'machine' }[]) => {
    const memory = libraries.current.memory;
    const project = projectRef.current;
    const accepted = items.filter(item => !item.entry.orphan && item.target.trim());
    if (!memory || !project || !accepted.length) return;
    try {
      memory.rememberAll(accepted.map(item => ({ namespace: item.entry.namespace, key: item.entry.key, source: item.entry.source, target: item.target, kind: item.kind, sourceLocale: project.sourceLocale, targetLocale: targetLocaleOf(project) })));
      setMemoryError('');
    } catch (e) { setMemoryError((e as Error).message); }
    setMemorySize(memory.size);
  };
  const remember = (entry: Entry, target: string, kind: 'manual' | 'machine') => rememberAll([{ entry, target, kind }]);
  /** 撤销后不再有人工译文的条目，移除它留下的记忆，避免刚撤销的文字又被当作记忆提示。 */
  const forget = (entries: Entry[]) => {
    const memory = libraries.current.memory;
    const project = projectRef.current;
    if (!memory || !project || !entries.length) return;
    try {
      memory.forgetAll(entries.map(entry => ({ namespace: entry.namespace, key: entry.key, source: entry.source, sourceLocale: project.sourceLocale, targetLocale: targetLocaleOf(project) })));
      setMemoryError('');
    } catch (e) { setMemoryError((e as Error).message); }
    setMemorySize(memory.size);
  };
  /** 所有编辑动作的唯一入口：记录这一步的变化，再写入任务。 */
  const edit = (changes: EntryEdit[], label: string, typing = false) => {
    const current = projectRef.current;
    if (!current || !changes.length) return;
    const recorded = captureChanges(current.entries, changes.map(change => [change.id, change.patch]));
    if (!recorded.length) return;
    for (const { id } of recorded) revisions.current.set(id, (revisions.current.get(id) || 0) + 1);
    const byId = new Map(current.entries.map(entry => [entry.id, entry]));
    rememberAll(recorded.flatMap(change => typeof change.after.manual === 'string' ? [{ entry: byId.get(change.id)!, target: change.after.manual, kind: 'manual' as const }] : []));
    historyOf(current.id).push({ label: recorded.length > 1 ? `${label}（${recorded.length} 条）` : label, changes: recorded, typingId: typing ? recorded[0].id : undefined, at: Date.now() });
    syncHistory();
    commit(latest => ({ ...latest, entries: applyChanges(latest.entries, recorded, 'after') }));
  };
  const step = (direction: 'undo' | 'redo'): string[] => {
    const current = projectRef.current;
    const group = current ? histories.current.get(current.id)?.[direction]() : undefined;
    syncHistory();
    if (!current || !group) return [];
    const side = direction === 'undo' ? 'before' : 'after';
    const byId = new Map(current.entries.map(entry => [entry.id, entry]));
    const remembered: { entry: Entry; target: string; kind: 'manual' }[] = [];
    const forgotten: Entry[] = [];
    for (const { id, before, after } of group.changes) {
      revisions.current.set(id, (revisions.current.get(id) || 0) + 1);
      const entry = byId.get(id);
      if (!entry || entry.orphan) continue;
      const manual = side === 'before' ? before.manual : after.manual;
      const other = side === 'before' ? after.manual : before.manual;
      if (typeof manual === 'string' && manual.trim()) remembered.push({ entry, target: manual, kind: 'manual' });
      else if (typeof other === 'string' && other.trim()) forgotten.push(entry);
    }
    rememberAll(remembered);
    forget(forgotten);
    commit(latest => ({ ...latest, entries: applyChanges(latest.entries, group.changes, side) }));
    setNotice(`${direction === 'undo' ? '已撤销' : '已重做'}：${group.label}`);
    return group.changes.map(change => change.id);
  };
  const setDictionary = (kind: 'personal' | 'community', dictionary?: Dictionary) => {
    const next = { ...libraries.current.dictionaries, [kind]: dictionary };
    saveDictionaries(next);
    queue.current?.cancel(); setQueueState('idle');
    libraries.current.dictionaries = next; setDictionaries(next);
    commit(current => current);
    setNotice(dictionary ? '词典已导入，当前任务已重新补缺。' : '词典已移除，人工修改保持不变。');
  };
  const exportMemory = () => {
    if (libraries.current.memory) downloadFile(libraries.current.memory.export(), '方译-翻译记忆.json', 'application/json');
  };
  const importMemory = (text: string) => {
    const memory = libraries.current.memory;
    if (!memory) throw new Error('本机翻译记忆未能加载，请先处理页面中的存储提示。');
    try {
      const count = memory.import(text);
      setMemoryError(''); setNotice(`已合并翻译记忆备份，共读取 ${count} 条记录。`);
    } catch (e) { setMemoryError((e as Error).message); throw e; }
    finally { setMemorySize(memory.size); commit(current => current); }
  };
  const clearMemory = () => {
    libraries.current.memory?.clear(); setMemorySize(0); setMemoryError('');
    commit(current => current); setNotice('翻译记忆已清空。');
  };
  const updateEntry = (id: string, patch: Partial<Entry>) => {
    const entry = projectRef.current?.entries.find(item => item.id === id);
    if (entry && typeof patch.manual === 'string') remember(entry, patch.manual, 'manual');
    revisions.current.set(id, (revisions.current.get(id) || 0) + 1);
    commit(current => ({ ...current, entries: current.entries.map(entry => entry.id === id ? { ...entry, ...patch } : entry) }));
  };
  const updateBulk = (ids: string[], patch: Partial<Entry>) => {
    const selected = new Set(ids);
    ids.forEach(id => {
      revisions.current.set(id, (revisions.current.get(id) || 0) + 1);
      const entry = projectRef.current?.entries.find(item => item.id === id);
      if (entry && typeof patch.manual === 'string') remember(entry, patch.manual, 'manual');
    });
    commit(current => ({ ...current, entries: current.entries.map(entry => selected.has(entry.id) ? { ...entry, ...patch } : entry) }));
  };
  const backup = () => { if (projectRef.current) downloadFile(backupProject(projectRef.current), `${projectRef.current.name}-汉化任务.json`, 'application/json'); };
  const backupLegacy = () => {
    try {
      const text = localStorage.getItem(LEGACY_PROJECT_KEY);
      if (text === null) { setError('未找到旧任务原记录，可能已完成迁入或被清理。'); return; }
      downloadFile(text, '旧任务原记录.json', 'application/json');
    } catch (e) { setError(`无法备份旧任务原记录：${(e as Error).message}`); }
  };

  const resetWorkspace = () => {
    queue.current?.cancel(); setQueueState('idle');
    setMod(undefined); setPack(undefined); setConfirmation(undefined); revisions.current.clear();
    setPendingMod(undefined); setPendingPack(undefined); setPendingRestore(undefined); setPendingTarget('');
    setDraftName('');
  };
  const activateWorkspace = async (value: Project) => {
    const next = { ...applyReuse(value, libraries.current.dictionaries.personal, libraries.current.dictionaries.community, libraries.current.memory), updatedAt: new Date().toISOString() };
    await library.activate(next);
    resetWorkspace();
  };
  const createWorkspace = async () => {
    await library.activate(null);
    resetWorkspace(); setModal(null);
    setNotice('已进入新项目。导入模组或恢复任务备份后，会独立保存进度。');
  };
  const openWorkspace = async (id: string) => {
    await library.open(id);
    resetWorkspace(); setModal(null);
    setNotice('项目已打开，文字和修改已恢复。原包相关导出需重新选择原文件。');
  };
  const deleteWorkspace = async (id: string) => {
    const current = projectRef.current?.id === id;
    await library.remove(id);
    histories.current.delete(id);
    if (current) resetWorkspace();
    setNotice('项目已删除，其他项目保持不变。');
  };
  const backupWorkspace = async (id: string) => {
    const value = projectRef.current?.id === id ? projectRef.current : await getProject(id);
    if (!value) throw new Error('这个项目已不存在，请重新读取项目列表。');
    downloadFile(backupProject(value), value.name + '-汉化任务.json', 'application/json');
  };
  const acceptMod = async (archive: Archive, locale: string, keepPrevious: boolean) => {
    queue.current?.cancel();
    let next = createProject(archive, locale, keepPrevious ? projectRef.current || undefined : undefined, targetLocale);
    if (keepPrevious && pack) next = mergePack(next, pack);
    next.name = keepPrevious && projectRef.current ? projectRef.current.name : draftName.trim() || next.name;
    if (projectRef.current && next.id !== projectRef.current.id) await activateWorkspace(next);
    else commit(next);
    if (!keepPrevious) setPack(undefined);
    setMod(archive); dropHistory(next.id); setPendingMod(undefined); setConfirmation(undefined); revisions.current.clear(); setQueueState('idle');
    setNotice(`已识别 ${archive.info.name} ${archive.info.version}，${next.entries.filter(entry => !entry.orphan).length} 条源语言。`);
  };
  const importFiles = (files: File[]) => {
    if (storageBusy || busy || modQueueActive || translationActive || !files.length) return;
    if (files.length > 1 || /\.zip$/i.test(files[0].name)) modQueue.current?.addFiles(files);
    else void importMod(files[0]);
  };
  const importMod = async (file?: File) => {
    if (!file || storageBusy || busy || modQueueActive || translationActive) return;
    if (!validLocale(targetLocale)) { setError('请先填写目标语言代码，例如 it_it。'); return; }
    setBusy('正在本机读取模组…'); setError('');
    try {
      const archive = await readMod(file);
      const locales = sourceLocales(archive).filter(locale => locale !== targetLocale);
      if (!locales.length) {
        const details = archive.issues.map(issue => `${issue.path}：${issue.message}`).join('\n');
        throw new Error(details || '没有找到可用于补译的语言或任务书文本。写在代码中的文本不在处理范围内。');
      }
      const requiresSourceConfirmation = !!archive.ftbQuests;
      if (/\.jar$/i.test(archive.fileName) && projectRef.current && matchesOriginal(projectRef.current, archive)) {
        setMod(archive); setNotice(`原包核对通过：${archive.info.name} ${archive.info.version}。已恢复 JAR 导出能力。`);
      } else if (requiresSourceConfirmation || projectRef.current || !locales.includes('en_us')) {
        setPendingMod(archive); setSourceChoice(locales.includes('en_us') ? 'en_us' : ''); setReuse(!!projectRef.current);
      } else await acceptMod(archive, 'en_us', false);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); if (modInput.current) modInput.current.value = ''; if (questInput.current) questInput.current.value = ''; }
  };
  const applyPack = (archive: Archive) => {
    queue.current?.cancel();
    setPack(archive); commit(current => mergePack(current, archive)); dropHistory(projectRef.current?.id); setPendingPack(undefined); setQueueState('idle');
    setNotice(`资源包中的${languageName(targetLocale)}已参与补缺，同名条目默认优先采用资源包译文。`);
  };
  const importPack = async (file?: File) => {
    if (!file || !projectRef.current || storageBusy || busy || modQueueActive) return;
    setBusy('正在本机读取资源包…'); setError('');
    try {
      const archive = await readPack(file);
      const current = projectRef.current;
      const same = current.packFile?.name === archive.fileName && current.packFile.size === archive.size
        && current.entries.every(entry => entry.pack === undefined || archiveEntryValue(archive, entry, targetLocaleOf(current)) === entry.pack)
        && JSON.stringify(current.patchouliPack || {}) === JSON.stringify(Object.fromEntries(Object.entries(archive.patchouli || {}).filter(([path]) => patchouliPath.exec(path)?.[3] === targetLocaleOf(current))))
        && JSON.stringify(current.packMetadata) === JSON.stringify(archive.metadata);
      if (current.packFile && !same) setPendingPack(archive);
      else applyPack(archive);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); if (packInput.current) packInput.current.value = ''; }
  };
  const importBackup = async (file?: File) => {
    if (!file || storageBusy || busy || modQueueActive || translationActive) return;
    setBusy('正在读取任务备份…');
    try {
      const restored = { ...restoreProject(await file.text()), id: crypto.randomUUID() };
      if (projectRef.current) setPendingRestore(restored);
      else { commit(restored); dropHistory(restored.id); setMod(undefined); setPack(undefined); setNotice('备份已作为独立项目恢复。导出原包相关文件时，请重新选择原归档。'); }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); if (backupInput.current) backupInput.current.value = ''; }
  };
  const prepareTranslation = (entries: Entry[], replace = false) => {
    if (modQueueActive) { setNotice('请先暂停并取消多模组翻译，再开始单模组翻译。'); return; }
    const items = entries.filter(entry => !entry.orphan && entry.source.trim());
    if (!items.length) { setNotice('当前范围没有需要翻译的条目。'); return; }
    try { endpoint(config); if (!config.model.trim()) throw new Error('请先填写模型名称。'); }
    catch (e) { setError((e as Error).message); setModal('service'); return; }
    if (translationActive) { setNotice('请先完成或取消当前翻译任务，再开始新的范围。'); return; }
    setConfirmation({ entries: items.map(entry => ({ ...entry })), replace, projectId: projectRef.current!.id, revisions: new Map(items.map(entry => [entry.id, revisions.current.get(entry.id) || 0])) });
  };
  const applyTrial = (results: TrialResult[]) => {
    if (!confirmation || projectRef.current?.id !== confirmation.projectId) return;
    const accepted = new Map(results.filter(result => result.translation !== undefined
      && (revisions.current.get(result.entry.id) || 0) === confirmation.revisions.get(result.entry.id)
      && projectRef.current?.entries.some(entry => entry.id === result.entry.id && !entry.orphan && entry.source === result.entry.source))
      .map(result => [result.entry.id, result]));
    for (const result of accepted.values()) remember(result.entry, result.translation!, 'machine');
    commit(current => ({ ...current, entries: current.entries.map(entry => {
      const result = accepted.get(entry.id);
      return result ? { ...entry, machine: result.translation, ...(confirmation.replace ? { manual: undefined, preferred: 'machine' as const } : {}), status: 'done', error: undefined, sourceChanged: false, previousSource: undefined } : entry;
    }) }));
  };
  const startTranslation = (entries: Entry[], results: TrialResult[] = []) => {
    if (!confirmation || projectRef.current?.id !== confirmation.projectId) return;
    applyTrial(results);
    if (!entries.length) { setConfirmation(undefined); setNotice('试译结果已采用，请继续校对。'); return; }
    const id = projectRef.current.id;
    const snapshots = confirmation.revisions;
    const replace = confirmation.replace;
    const patch = (item: Entry, changes: Partial<Entry>) => { if (queue.current === currentQueue && projectRef.current?.id === id) commit(current => ({ ...current, entries: current.entries.map(entry => entry.id === item.id ? { ...entry, ...changes } : entry) })); };
    const currentQueue: TranslationQueue = new TranslationQueue({ ...config }, glossary.map(term => ({ ...term })), projectRef.current.sourceLocale, {
      canWrite: item => queue.current === currentQueue && projectRef.current?.id === id && (revisions.current.get(item.id) || 0) === snapshots.get(item.id),
      onStart: item => patch(item, { status: 'running', error: undefined }),
      onSuccess: (item, translation) => { remember(item, translation, 'machine'); patch(item, { machine: translation, ...(replace ? { manual: undefined, preferred: 'machine' as const } : {}), status: 'done', error: undefined, sourceChanged: false, previousSource: undefined }); },
      onError: (item, message) => patch(item, { status: 'error', error: message }),
      onReset: item => {
        const current = projectRef.current?.entries.find(entry => entry.id === item.id);
        if (current?.status === 'running') patch(item, { status: resolveValue(current).origin === 'missing' ? 'pending' : 'done', error: undefined });
      },
      onState: (state, nextRetryAt) => { if (queue.current !== currentQueue) return; setQueueState(state); setRetryAt(nextRetryAt || 0); if (state === 'complete') setNotice('本轮翻译已结束。请查看校对结果及问题条目。'); },
      onBatchFallback: () => { if (queue.current === currentQueue) setNotice('服务返回的批量格式无法对应条目，本轮已改为逐条翻译。'); },
    }, undefined, undefined, targetLocale);
    queue.current = currentQueue;
    currentQueue.start(entries);
    setConfirmation(undefined);
  };
  const switchService = (next: ServiceConfig) => {
    queue.current?.cancel(); setQueueState('idle'); setConfig(next);
    try { saveConfig(next); setNotice('服务设置已保存。发送前仍需确认接收方与内容范围。'); } catch (e) { setError((e as Error).message); }
    setModal(null);
  };

  return <div className="app-shell">
    <input ref={modInput} type="file" accept=".jar" multiple aria-label="上传模组 JAR" className="sr-only" onChange={event => { importFiles(Array.from(event.target.files || [])); event.target.value = ''; }}/>
    <input ref={questInput} type="file" accept=".zip,.snbt" aria-label="上传任务书或 KubeJS 文件" className="sr-only" onChange={event => void importMod(event.target.files?.[0])}/>
    <input ref={packInput} type="file" accept=".zip" aria-label="上传已有资源包 ZIP" className="sr-only" onChange={event => void importPack(event.target.files?.[0])}/>
    <input ref={backupInput} type="file" accept=".json" aria-label="恢复任务备份" className="sr-only" onChange={event => void importBackup(event.target.files?.[0])}/>
    <aside className="sidebar" inert={storageBusy ? true : undefined}><div className="sidebar-content"><a className="brand" href="#" onClick={event => event.preventDefault()} aria-label="方译首页"><span className="brand-mark"><Cube small/></span><span><strong>方译<span className="brand-dot">.</span></strong><small>MOD LOCALIZER</small></span></a>
      <div className="workspace-label">我的工作空间</div><nav aria-label="主要功能"><button className="nav-item" disabled={storageBusy || !!busy || translationActive || modQueueActive} onClick={() => { setModal('projects'); void library.persist().catch(() => {}); }}><FolderInput size={18}/>我的项目<span className="nav-count">{library.projects.length}</span></button><button className="nav-item active" onClick={() => { setModal(null); document.querySelector('main')?.scrollIntoView({ behavior: 'smooth' }); }}><LayoutGrid size={18}/>汉化工作台<span className="nav-indicator"/></button><button className="nav-item" onClick={() => setModal('service')}><Settings2 size={18}/>翻译服务<ChevronRight size={14}/></button><button className="nav-item" onClick={() => setModal('glossary')}><Languages size={18}/>术语表<span className="nav-count">{glossary.length}</span></button><button className="nav-item" onClick={() => setModal('references')}><Database size={18}/>词典与记忆<ChevronRight size={14}/></button><button className="nav-item" onClick={() => setModal('help')}><BookOpen size={18}/>使用指南</button></nav>
      <div className="sidebar-project"><div className="workspace-label">当前任务</div>{project ? <><div className="sidebar-file"><FileArchive size={17}/><div><strong title={project.name}>{project.name}</strong><small>{project.modInfo.version} · {project.sourceLocale} → {targetLocaleOf(project)}</small></div></div><div className="sidebar-progress"><span style={{ width: `${stats.coverage}%` }}/></div><div className="sidebar-progress-label"><span>译文可导出率</span><b>{stats.coverage}%</b></div></> : <p className="sidebar-empty">导入一个模组，<br/>开始你的第一份汉化。</p>}<button className="new-task" disabled={!!busy || translationSending || modQueueActive} onClick={() => modInput.current?.click()}><Plus size={15}/>{project ? '导入 / 更新模组' : '导入模组 JAR'}</button><button className="text-button" disabled={!!busy || translationSending || modQueueActive} onClick={() => questInput.current?.click()}><BookOpen size={14}/>{project ? '导入 / 更新任务书或 KubeJS' : '导入任务书或 KubeJS'}</button></div>
      </div><div className="sidebar-bottom"><div className="local-note"><ShieldCheck size={19}/><div><strong>文件留在你的浏览器</strong><span>只有确认的文字会发往翻译服务</span></div></div><button className="text-button muted" onClick={() => setModal('clear')}><Trash2 size={13}/>清理本机记录</button><span className="version">方译 0.1 · Java 版模组</span></div>
    </aside>
    <div className="main-shell"><header className="topbar" inert={storageBusy ? true : undefined}><div className="breadcrumbs"><Boxes size={16}/><span>我的工作台</span><ChevronRight size={13}/><strong>{project ? project.name : '新建汉化任务'}</strong></div><div className="topbar-right"><span className={`save-status ${saveError ? 'warning' : ''}`}><span/>{storageBusy ? '正在读取…' : saveError ? '存储异常' : project ? savedAt ? `已保存 ${savedAt}` : '正在保存…' : '本机处理'}</span><a className="repo-link" href="https://github.com/Civinar-Riley/fangyi" target="_blank" rel="noopener noreferrer" aria-label="打开 GitHub 仓库（新标签页）" title="打开 GitHub 仓库（新标签页）"><Github size={17}/><span>GitHub</span></a><button className="icon-button theme-toggle" aria-label={theme === 'light' ? '切换到暗色主题' : '切换到亮色主题'} title={theme === 'light' ? '切换到暗色主题' : '切换到亮色主题'} onClick={toggleTheme}>{theme === 'light' ? <Moon size={18}/> : <Sun size={18}/>}</button><button className="icon-button" aria-label="打开使用指南" onClick={() => setModal('help')}><CircleHelp size={19}/></button></div></header>
    <main id="workspace" inert={storageBusy ? true : undefined}>
      {error && <div className="error-banner" role="alert"><div><strong>需要处理</strong><p>{error}</p></div><button className="icon-button" aria-label="关闭错误提示" onClick={() => setError('')}><X size={17}/></button></div>}
      {saveError && <div className="warning-box persistent-warning" role="alert"><p>{saveError}</p>{project && <button className="button small" onClick={backup}><ArrowDownToLine size={14}/>立即备份任务</button>}<button className="button small" disabled={storageBusy} onClick={() => { void library.retry().catch(e => setError((e as Error).message)); }}>重试存储</button></div>}
      {library.warning && <div className="warning-box persistent-warning" role="alert"><p>{library.warning}</p><button className="button small" onClick={backupLegacy}><ArrowDownToLine size={14}/>备份旧任务原记录</button><button className="text-button" onClick={library.dismissWarning}>知道了</button></div>}
      {memoryError && <div className="warning-box persistent-warning" role="alert"><p>{memoryError}</p><button className="button small" onClick={exportMemory}>备份翻译记忆</button></div>}
      {storageBusy && <div className="processing" role="status"><LoaderCircle className="spin" size={17}/>{library.loading ? '正在读取本机项目…' : '正在保存并切换项目…'}</div>}
      {busy && <div className="processing" role="status"><LoaderCircle className="spin" size={17}/>{busy}{slow && <span>文件较多，请继续等待；原文件没有被修改。</span>}</div>}
      <div className="page-heading"><div><div className="eyebrow">MINECRAFT JAVA EDITION</div><h1>{project ? project.name : <>给模组，补上一份中文<span className="heading-period">。</span></>}</h1><p>{project ? <><span className="file-meta">{project.modInfo.loader}</span><span className="file-meta">v{project.modInfo.version}</span><span className="muted">源语言 {project.sourceLocale} → {languageName(targetLocale)}</span></> : '从语言识别到资源包导出，在一个工作台里完成。'}</p></div><div className="heading-actions">{project && <><button className="button" disabled={!!busy || modQueueActive} onClick={() => setModal('cancel-task')}><X size={16}/>取消当前任务</button><button className="button" onClick={backup}><ArrowDownToLine size={16}/>备份任务</button></>}<button className={`button ${project ? 'primary' : ''}`} disabled={!!busy || modQueueActive} onClick={() => project ? setModal('export') : backupInput.current?.click()}>{project ? <><ArrowDownToLine size={17}/>导出汉化文件</> : <><FolderInput size={17}/>恢复任务备份</>}</button></div></div>
      <nav className="mobile-tools" aria-label="手机功能入口"><button disabled={storageBusy || !!busy || translationActive || modQueueActive} onClick={() => { setModal('projects'); void library.persist().catch(() => {}); }}><FolderInput size={14}/>我的项目</button><button onClick={() => setModal('service')}><Settings2 size={14}/>翻译服务</button><button onClick={() => setModal('glossary')}><Languages size={14}/>术语表</button><button onClick={() => setModal('references')}><Database size={14}/>词典与记忆</button><button onClick={() => setModal('help')}><BookOpen size={14}/>使用指南</button><button onClick={() => setModal('clear')}><Trash2 size={14}/>清理记录</button></nav>
      <div className="workflow" aria-label="汉化流程"><div className={`workflow-step ${project ? 'finished' : 'current'}`}><span>{project ? <Check size={13}/> : '01'}</span><strong>导入模组</strong><small>识别语言与已有译文</small></div><div className="workflow-line"/><div className={`workflow-step ${project ? 'current' : ''}`}><span>02</span><strong>补译与校对</strong><small>补全缺项，统一表达</small></div><div className="workflow-line"/><div className="workflow-step"><span>03</span><strong>导出汉化</strong><small>下载资源包或新 JAR</small></div></div>
      {!project ? <div className="start-grid"><section className={`upload-panel panel ${dragging ? 'dragging' : ''}`} data-od-id="mod-upload" onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); importFiles(Array.from(event.dataTransfer.files)); }}>
        <div className="upload-panel-heading"><h2>从一个模组开始</h2><label className="source-select">目标语言<select aria-label="选择目标语言" value={TARGET_LOCALES.some(item => item.value === targetChoice) ? targetChoice : 'custom'} onChange={event => setTargetChoice(event.target.value === 'custom' ? '' : event.target.value)}>{TARGET_LOCALES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}<option value="custom">其他语言…</option></select></label>{!TARGET_LOCALES.some(item => item.value === targetChoice) && <label className="source-select">语言代码<input aria-label="自定义目标语言代码" placeholder="例如 it_it" value={targetChoice} onChange={event => setTargetChoice(event.target.value.trim().toLowerCase())}/></label>}</div>
        <label className="field project-name-field">项目名称（可选）<input aria-label="新项目名称" value={draftName} maxLength={120} placeholder="留空时使用模组名称" onChange={event => setDraftName(event.target.value)}/></label>
        <div className="upload-drop"><div className="archive-illustration" aria-hidden="true"><div className="illustration-note note-en"><span>en_us.json</span><i/><i/><i/></div><div className="illustration-cube"><Cube/></div><div className="illustration-note note-cn"><span>zh_cn.json</span><b>中文</b><Check size={13}/></div></div><h3>{dragging ? '松开，开始读取' : '把模组 JAR 拖到这里'}</h3><p>或从电脑选择文件，语言文件会在本机识别</p><button className="button primary upload-button" disabled={!!busy || modQueueActive} onClick={() => modInput.current?.click()}><Upload size={17}/>选择模组文件</button><button className="button upload-button" disabled={!!busy || modQueueActive} onClick={() => questInput.current?.click()}><BookOpen size={17}/>选择任务书或 KubeJS</button><small>Minecraft Java 版 · JSON / 旧式 .lang 语言文件；任务书支持章节 SNBT 与 KubeJS 语言文件</small></div>
        <div className="upload-footer"><ShieldCheck size={16}/><span>不上传原包 · 不改写原文件 · 支持已有中文补缺</span></div>
      </section><aside className="start-aside"><div className="start-aside-title"><span className="mini-rule"/><span>你的汉化小助手</span></div><h2>保留已经好的，<br/>只补还缺的。</h2><p>模组自带中文和已有汉化包，都能成为起点。</p><ol className="start-tips"><li><span>1</span><div><strong>自动找到语言文件</strong><p>分别识别命名空间，不混淆同名键。</p></div></li><li><span>2</span><div><strong>按需翻译，自由校对</strong><p>选择免费预设或自己的 API。</p></div></li><li><span>3</span><div><strong>带着中文回到游戏</strong><p>新建资源包、合并旧包或导出新 JAR。</p></div></li></ol><button className="text-button guide-link" onClick={() => setModal('help')}>第一次汉化？看看使用指南<ArrowRight size={15}/></button></aside>
      </div> : <>
        {!mod && <div className="restore-banner"><Database size={19}/><div><strong>已恢复本机任务，文字和修改都在。</strong><p>独立资源包可直接导出；若要改包或合并，请重新选择原模组 JAR、任务书 ZIP 或 SNBT 并核对。</p></div><button className="button small" onClick={() => (originalIsJar ? modInput : questInput).current?.click()}>重新选择{originalIsJar ? '原模组 JAR' : '原任务书或 KubeJS 文件'}</button></div>}
        <section className="stats-row" data-od-id="project-coverage" aria-label="语言覆盖情况">{[[stats.total, '源语言条目', `${project.namespaces.length} 个命名空间`], [stats.done, targetLocale === 'zh_cn' ? '可导出的中文' : '可导出的译文', `${stats.coverage}% 通过条目检查`], [stats.missing, '等待补译', '已有译文优先保留'], [stats.issues, '需要处理', '必须处理或建议复核']].map(([number, label, hint]) => <div key={label} className="stat"><span>{label}</span><strong>{Number(number).toLocaleString()}</strong><small>{hint}</small></div>)}</section>
        <section className="project-tools" data-od-id="project-files"><div className="file-chips"><span className="file-chip" title={project.modFile.name}><FileArchive size={15}/>{project.modFile.name}{mod && <Check size={13}/>}</span>{project.packFile && <span className="file-chip" title={project.packFile.name}><LayersIcon/>{project.packFile.name}{pack && <Check size={13}/>}</span>}</div><div className="project-file-actions"><label className="source-select">目标语言<select aria-label="选择目标语言" disabled={!mod || modQueueActive || translationActive || !!confirmation} value={targetLocale} onChange={event => { setCustomTarget(''); setPendingTarget(event.target.value); }}>{[...TARGET_LOCALES, ...(!TARGET_LOCALES.some(item => item.value === targetLocale) ? [{ value: targetLocale, label: targetLocale }] : [])].filter(item => item.value !== project.sourceLocale).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}<option value="custom">其他语言…</option></select></label><label className="source-select">源语言<select aria-label="选择源语言" disabled={!mod || modQueueActive || translationActive} value={project.sourceLocale} onChange={event => { if (mod) void acceptMod(mod, event.target.value, true).catch(e => setError((e as Error).message)); }}>{availableProjectLocales.filter(locale => locale !== targetLocale).map(locale => <option key={locale}>{locale}</option>)}</select></label><button className="button small" disabled={!!busy || translationSending || modQueueActive} onClick={() => packInput.current?.click()}><Plus size={14}/>{project.packFile ? pack ? '更换资源包' : '重选原资源包' : '导入已有资源包'}</button><button className="button small" disabled={!!busy || translationSending || modQueueActive} onClick={() => questInput.current?.click()}><BookOpen size={14}/>导入任务书或 KubeJS</button></div></section>
        {project.issues.length > 0 && <details className="archive-issues"><summary>{project.issues.length} 项文件识别提示 · 查看具体路径</summary>{project.issues.map((issue, i) => <p key={i}><code>{issue.path}</code><span>{issue.message}</span></p>)}</details>}
        <section className="translation-bar" data-od-id="translation-task"><div className="translation-service"><span className="service-symbol"><Sparkles size={19}/></span><div><button className="service-title" onClick={() => setModal('service')}>{providerName(config)}<ChevronRight size={14}/></button><small>{queueState === 'cooldown' ? `服务限流，等待 ${cooldownSeconds} 秒后自动继续` : queueState === 'running' ? `最多 ${config.concurrency} 个请求同时翻译，已完成内容会自动保存` : queueState === 'paused' ? '已暂停，成功结果和人工修改保持不变' : `${config.model || '请先配置模型'} · ${config.relay ? '自建中转' : '直接连接服务'}`}</small></div></div><div className="translation-actions">{translationActive ? <><button className="button small" onClick={() => translationSending ? queue.current?.pause() : queue.current?.resume()}>{translationSending ? <Pause size={14}/> : <Play size={14}/>}{translationSending ? '暂停' : '继续'}</button><button className="button small" onClick={() => { queue.current?.cancel(); setNotice('已取消剩余任务，成功结果与人工修改已保留。'); }}><Square size={12}/>取消剩余</button></> : <><button className="text-button" disabled={!project.entries.some(entry => entry.selected && entry.status === 'error')} onClick={() => prepareTranslation(project.entries.filter(entry => entry.selected && entry.status === 'error'), false)}><RotateCcw size={14}/>重试失败项</button><button className="button primary small" disabled={!activeEntries.some(entry => entry.selected && resolveValue(entry).origin === 'missing')} onClick={() => prepareTranslation(activeEntries.filter(entry => entry.selected && resolveValue(entry).origin === 'missing'))}><Sparkles size={15}/>补译选中的缺项</button></>}</div></section>
        {(translationActive || queueState === 'complete') && <div className="task-progress"><div><span style={{ width: `${stats.coverage}%` }}/></div><p><b>{stats.done} / {stats.total}</b> 条译文通过检查{stats.issues > 0 && ` · ${stats.issues} 条待处理`}{queueState === 'cooldown' && ` · 等待 ${cooldownSeconds} 秒后自动继续`}{queueState === 'paused' && ' · 已暂停'}{queueState === 'complete' && ' · 本轮结束'}</p></div>}
        <Editor key={project.id} project={project} terms={glossary} references={references} history={historyState} onEdit={edit} onUndo={() => step('undo')} onRedo={() => step('redo')} onTranslate={entries => prepareTranslation(entries, true)} onHelp={() => setModal('help')} onNotice={setNotice}/>
      </>}
      <ModQueuePanel ref={modQueue} project={project} config={config} terms={glossary} targetLocale={targetLocale} disabled={storageBusy || !!busy || translationActive || !!confirmation || !!pendingMod || !!pendingPack || !!pendingRestore || !!pendingTarget || modal !== null}
        reuse={value => applyReuse(value, libraries.current.dictionaries.personal, libraries.current.dictionaries.community, libraries.current.memory)}
        onOpen={value => {
          if (projectRef.current?.id === value.id) commit(value);
          else void activateWorkspace(value).catch(e => setError((e as Error).message));
        }}
        onRemember={(value, entry, translation) => {
          try {
            libraries.current.memory?.remember({ namespace: entry.namespace, key: entry.key, source: entry.source, target: translation, kind: 'machine', sourceLocale: value.sourceLocale, targetLocale: targetLocaleOf(value) });
            setMemorySize(libraries.current.memory?.size || 0); setMemoryError('');
          } catch (e) { setMemoryError((e as Error).message); }
        }}
        onError={setError} onNotice={setNotice} onActivity={setModQueueActive}/>
      <footer className="workspace-footer"><span><HardDrive size={14}/>本机文件处理</span><span><Globe2 size={14}/>翻译接收方由你确认</span><button className="text-button" onClick={() => setModal('help')}>支持范围与使用帮助<ArrowRight size={13}/></button></footer>
    </main></div>
    {notice && <div className="toast" role="status"><CheckCheck size={18}/>{notice}<button className="icon-button" aria-label="关闭通知" onClick={() => setNotice('')}><X size={15}/></button></div>}
    {modal === 'projects' && <ProjectsDialog projects={library.projects} currentId={project?.id} changing={library.changing} onClose={() => setModal(null)} onCreate={createWorkspace} onOpen={openWorkspace} onDelete={deleteWorkspace} onBackup={backupWorkspace} onRefresh={library.refresh}/>}
    {modal === 'service' && <ServiceSettings config={config} onClose={() => setModal(null)} onSave={switchService}/>}
    {modal === 'glossary' && <GlossarySettings terms={terms} onClose={() => setModal(null)} targetLocale={targetLocale} onSave={next => { queue.current?.cancel(); setQueueState('idle'); setTerms(next); try { saveTerms(next, targetLocale); setNotice('术语表已保存，将用于之后的翻译。'); } catch (e) { setError((e as Error).message); } setModal(null); }}/>}
    {modal === 'references' && <ReferenceSettings sourceLocale={project?.sourceLocale} targetLocale={targetLocale} personal={dictionaries.personal} community={dictionaries.community} memorySize={memorySize} onDictionary={setDictionary} onExportMemory={exportMemory} onImportMemory={importMemory} onClearMemory={clearMemory} onClose={() => setModal(null)}/>}
    {modal === 'help' && <Help onClose={() => setModal(null)}/>}
    {modal === 'export' && project && <ExportDialog project={project} mod={mod} pack={pack} onClose={() => setModal(null)} onSettings={settings => commit(current => ({ ...current, exportSettings: settings }))} onSelectValid={(ids, mode) => { const selected = new Set(ids); edit(projectRef.current!.entries.filter(entry => (mode === 'quests' ? !!entry.ftbQuest : !entry.ftbQuest)).map(entry => ({ id: entry.id, patch: { selected: selected.has(entry.id) } })), '仅选择可导出条目'); setNotice('已选中当前导出模式下通过检查的译文，其他模式条目不会写入本次文件。'); }}/>}
    {pendingMod && <Modal title={project ? '核对导入的模组' : pendingMod.ftbQuests ? '请选择任务书源语言' : '请选择源语言'} onClose={() => setPendingMod(undefined)}><div className="modal-body stack"><div className="file-confirm"><FileArchive size={28}/><div><strong>{pendingMod.info.name} · v{pendingMod.info.version}</strong><p>{pendingMod.fileName}</p><small>游戏版本声明：{pendingMod.info.minecraft}</small></div></div>{pendingMod.ftbQuests && <div className="note">SNBT 章节本身没有语言标记。请确认这些任务书文本实际使用的源语言；工具不会静默假定为英文。</div>}{project && <div className="note">当前任务：{project.name} · v{project.modInfo.version}<br/>这个文件与当前原包不完全一致，请明确选择如何使用。</div>}<label className="field">源语言<select aria-label="确认源语言" value={sourceChoice} onChange={event => setSourceChoice(event.target.value)}><option value="">请选择一种实际发现或确认的源语言</option>{pendingLocales.map(locale => <option key={locale}>{locale}</option>)}</select>{pendingMod.ftbQuests && <small>任务书没有内置语言代码；请按章节文字的实际语言选择。没有找到语言文件时也必须确认。</small>}{!pendingLocales.includes('en_us') && !pendingMod.ftbQuests && <small>没有找到 en_us，工具不会静默改用其他语言。</small>}</label>{project && <><label className="radio-line"><input type="radio" checked={reuse} onChange={() => setReuse(true)}/><span><strong>作为新版本，沿用当前译文</strong><small>对比旧原文，标记新增项和需要复核的变化。</small></span></label><label className="radio-line"><input type="radio" checked={!reuse} onChange={() => setReuse(false)}/><span><strong>开始独立的新任务</strong><small>当前项目会保留，新模组独立保存。</small></span></label><button className="text-button" onClick={backup}><ArrowDownToLine size={14}/>先备份当前任务</button></>}<footer className="modal-actions"><button className="button" onClick={() => setPendingMod(undefined)}>取消</button><button className="button primary" disabled={!sourceChoice} onClick={() => { void acceptMod(pendingMod, sourceChoice, !!project && reuse).catch(e => setError((e as Error).message)); }}>确认使用这个模组<ArrowRight size={15}/></button></footer></div></Modal>}
    {pendingTarget && <Modal title="切换目标语言？" onClose={() => setPendingTarget('')}><div className="modal-body stack">{pendingTarget === 'custom' && <label className="field">目标语言代码<input aria-label="自定义目标语言代码" placeholder="例如 it_it" value={customTarget} onChange={event => setCustomTarget(event.target.value.trim().toLowerCase())}/><small>使用游戏识别的语言代码；源语言与目标语言不能相同。</small></label>}<p>将改为翻译到 <strong>{languageName(nextTarget)}（{nextTarget || '请填写代码'}）</strong>，重新读取模组和资源包中对应语言的译文。</p><p className="muted">当前语言的人工修改和机器译文不会带入新语言。请先备份当前任务，之后可用备份恢复；翻译记忆按语言分别保留。</p><button className="text-button" onClick={backup}>先备份当前任务</button><footer className="modal-actions"><button className="button" onClick={() => setPendingTarget('')}>取消</button><button className="button primary" disabled={!validLocale(nextTarget) || nextTarget === project?.sourceLocale} onClick={() => { if (!mod || !project) return; queue.current?.cancel(); let next = createProject(mod, project.sourceLocale, project, nextTarget); if (pack) next = mergePack(next, pack); commit(next); dropHistory(next.id); setTargetChoice(nextTarget); setPendingTarget(''); setConfirmation(undefined); revisions.current.clear(); setQueueState('idle'); }}>确认切换语言</button></footer></div></Modal>}
    {pendingPack && <Modal title="确认更换资源包" onClose={() => setPendingPack(undefined)}><div className="modal-body stack"><p>当前记录的资源包：<strong>{project?.packFile?.name}</strong></p><p>本次选择：<strong>{pendingPack.fileName}</strong></p><p className="muted">该文件与原包记录不完全一致。确认后会用它重新参与补缺和合并；人工修改仍优先保留。</p><footer className="modal-actions"><button className="button" onClick={() => setPendingPack(undefined)}>取消</button><button className="button primary" onClick={() => applyPack(pendingPack)}>确认使用新资源包</button></footer></div></Modal>}
    {pendingRestore && <Modal title="恢复这份任务备份？" onClose={() => setPendingRestore(undefined)}><div className="modal-body stack"><p>将恢复 <strong>{pendingRestore.name} · {pendingRestore.modInfo.version}</strong>，共 {pendingRestore.entries.length} 条记录。</p><p className="muted">备份将作为独立项目打开，已保存的项目会保留。备份不含密钥和完整 JAR / ZIP。</p><button className="text-button" onClick={backup}>先备份当前任务</button><footer className="modal-actions"><button className="button" onClick={() => setPendingRestore(undefined)}>取消</button><button className="button primary" disabled={storageBusy} onClick={() => { void activateWorkspace(pendingRestore).then(() => setNotice('备份已作为独立项目恢复。')).catch(e => setError((e as Error).message)); }}>确认恢复</button></footer></div></Modal>}
    {confirmation && project && <TranslationConfirmation entries={confirmation.entries} replace={confirmation.replace} config={config} terms={glossary} sourceLocale={project.sourceLocale} targetLocale={targetLocale} onClose={() => setConfirmation(undefined)} onStart={startTranslation} onApply={results => { applyTrial(results); setConfirmation(undefined); setNotice('试译结果已采用，其余条目保持不变。'); }}/>}
    {(modal === 'clear' || modal === 'cancel-task') && <Modal title={modal === 'cancel-task' ? '取消当前汉化任务？' : '清理本机任务记录？'} onClose={() => setModal(null)}><div className="modal-body stack"><p>{modal === 'cancel-task' ? '将停止当前翻译，移除当前工作台及浏览器保存的任务进度，返回导入页面。翻译服务设置、记住的密钥、术语表、词典和翻译记忆会保留。' : '清除当前浏览器中所有已保存项目和多模组队列；术语表、词典和翻译记忆会保留，可在各自设置中管理。'}原始模组、资源包和已下载的文件不受影响。</p>{project && <button className="text-button" onClick={backup}><ArrowDownToLine size={14}/>先下载任务备份</button>}{modal === 'clear' && <button className="text-button" onClick={() => modQueue.current?.backup()}><ArrowDownToLine size={14}/>备份整个队列</button>}{modal === 'clear' && <label className="check-line"><input type="checkbox" checked={clearSavedKey} onChange={event => setClearSavedKey(event.target.checked)}/>同时清除记住的密钥</label>}<footer className="modal-actions"><button className="button" onClick={() => setModal(null)}>{modal === 'cancel-task' ? '继续当前任务' : '保留记录'}</button><button className="button danger" disabled={storageBusy || !!busy} onClick={() => {
        const all = modal === 'clear';
        setBusy('正在清理本机记录…'); queue.current?.cancel();
        void (async () => {
          try {
            if (all) { await modQueue.current?.clear(); await library.clear(); histories.current.clear(); }
            else if (projectRef.current) await deleteWorkspace(projectRef.current.id);
            if (all && clearSavedKey) { clearKey(); setConfig(current => ({ ...current, apiKey: '', rememberKey: false })); }
            resetWorkspace(); setModal(null); setError('');
            setNotice(all ? '所有本机项目和队列已清理。' : '当前任务已取消，其他项目保持不变。');
          } catch (e) { setError((e as Error).message); }
          finally { setBusy(''); }
        })();
      }}>{modal === 'cancel-task' ? '确认取消任务' : '确认清理'}</button></footer></div></Modal>}
  </div>;
}

function LayersIcon() { return <FolderInput size={15}/>; }
