import { resolveValue } from './project';
import { restoreProject, LEGACY_PROJECT_KEY } from './storage';
import type { Project } from './types';

const DB_NAME = 'fangyi-projects';
const DB_VERSION = 1;
const PROJECTS_STORE = 'projects';
const SUMMARIES_STORE = 'summaries';
const STATE_STORE = 'state';
const ACTIVE_KEY = 'activeProjectId';
const MIGRATION_KEY = 'legacyProjectMigrated';
const QUEUE_KEY = 'modQueue';

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  sourceLocale: string;
  targetLocale: string;
  entryCount: number;
  translatedCount: number;
  version: string;
}

const transactionError = () => new Error('项目数据库事务失败，无法完成操作。请立即备份任务；当前页面中的修改仍然保留。');
const initializationError = () => new Error('无法初始化项目数据库。请立即备份任务；当前页面中的修改仍然保留。');
const blockedWarning = '项目数据库被其他页面占用，请关闭其他方译工作台后重试。';

function summaryOf(project: Project): ProjectSummary {
  const entries = project.entries.filter(entry => !entry.orphan);
  return {
    id: project.id,
    name: project.name,
    updatedAt: project.updatedAt,
    sourceLocale: project.sourceLocale,
    targetLocale: project.targetLocale || 'zh_cn',
    entryCount: entries.length,
    translatedCount: entries.filter(entry => resolveValue(entry).origin !== 'missing').length,
    version: project.modInfo.version,
  };
}

function sortedSummaries(summaries: ProjectSummary[]): ProjectSummary[] {
  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function openDatabase(): Promise<{ db: IDBDatabase; warning: string }> {
  if (typeof indexedDB === 'undefined') return Promise.reject(initializationError());
  return new Promise((resolve, reject) => {
    let blocked = false;
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(DB_NAME, DB_VERSION); }
    catch { reject(initializationError()); return; }
    request.onblocked = () => {
      blocked = true;
      reject(new Error(`${blockedWarning}请先备份当前任务。`));
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) db.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(SUMMARIES_STORE)) db.createObjectStore(SUMMARIES_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE);
    };
    request.onerror = () => reject(initializationError());
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve({ db, warning: '' });
    };
  });
}

function runTransaction<T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  setup: (transaction: IDBTransaction, setResult: (value: T) => void, fail: (error?: Error) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let transaction: IDBTransaction;
    let result: T;
    let failed = false;
    try { transaction = db.transaction(stores, mode); }
    catch { reject(transactionError()); return; }
    const fail = (error = transactionError()) => {
      if (failed) return;
      failed = true;
      reject(error);
      try { transaction.abort(); } catch { /* The transaction is already finished. */ }
    };
    transaction.oncomplete = () => { if (!failed) resolve(result); };
    transaction.onerror = () => fail();
    transaction.onabort = () => fail();
    try { setup(transaction, value => { result = value; }, fail); }
    catch { fail(); }
  });
}

function requestError(fail: (error?: Error) => void) {
  return () => fail();
}

async function readLibrary(db: IDBDatabase): Promise<{ project: Project | null; projects: ProjectSummary[]; hasActiveSelection: boolean }> {
  return runTransaction(db, [PROJECTS_STORE, SUMMARIES_STORE, STATE_STORE], 'readonly', (transaction, setResult, fail) => {
    const projects: ProjectSummary[] = [];
    let activeId: string | null = null;
    let summariesReady = false;
    let activeReady = false;
    let activeProject: Project | null = null;
    let hasActiveSelection = false;
    const finish = () => {
      if (!summariesReady || !activeReady) return;
      setResult({ project: activeProject, projects: sortedSummaries(projects), hasActiveSelection });
    };
    const summaryRequest = transaction.objectStore(SUMMARIES_STORE).getAll();
    summaryRequest.onerror = requestError(fail);
    summaryRequest.onsuccess = () => {
      projects.push(...(summaryRequest.result as ProjectSummary[]));
      summariesReady = true;
      finish();
    };
    const activeRequest = transaction.objectStore(STATE_STORE).get(ACTIVE_KEY);
    activeRequest.onerror = requestError(fail);
    activeRequest.onsuccess = () => {
      const state = activeRequest.result as string | null | undefined;
      hasActiveSelection = state !== undefined;
      activeId = typeof state === 'string' ? state : null;
      if (!activeId) {
        activeReady = true;
        finish();
        return;
      }
      const projectRequest = transaction.objectStore(PROJECTS_STORE).get(activeId);
      projectRequest.onerror = requestError(fail);
      projectRequest.onsuccess = () => {
        activeProject = (projectRequest.result as Project | undefined) || null;
        activeReady = true;
        finish();
      };
    };
  });
}

function readLegacy(): { text: string | null; warning?: string } {
  try { return { text: localStorage.getItem(LEGACY_PROJECT_KEY) }; }
  catch { return { text: null, warning: '无法读取旧本地任务记录，请保留原记录并立即备份任务。' }; }
}

function removeLegacy(): string | undefined {
  try { localStorage.removeItem(LEGACY_PROJECT_KEY); return undefined; }
  catch { return '数据库中的项目已处理，但无法删除旧本地任务记录；请先备份任务，避免旧记录再次出现。'; }
}

async function migrateLegacy(db: IDBDatabase, project: Project): Promise<boolean> {
  return runTransaction(db, [PROJECTS_STORE, SUMMARIES_STORE, STATE_STORE], 'readwrite', (transaction, setResult, fail) => {
    const projectsStore = transaction.objectStore(PROJECTS_STORE);
    const summariesStore = transaction.objectStore(SUMMARIES_STORE);
    const stateStore = transaction.objectStore(STATE_STORE);
    const markerRequest = stateStore.get(MIGRATION_KEY);
    markerRequest.onerror = requestError(fail);
    markerRequest.onsuccess = () => {
      const marker = markerRequest.result as { id?: string; updatedAt?: string } | undefined;
      if (marker !== undefined) {
        setResult(marker !== null && marker.id === project.id && marker.updatedAt === project.updatedAt);
        return;
      }
      const projectRequest = projectsStore.get(project.id);
      const activeRequest = stateStore.get(ACTIVE_KEY);
      projectRequest.onerror = requestError(fail);
      activeRequest.onerror = requestError(fail);
      let ready = 0;
      const finish = () => {
        ready += 1;
        if (ready !== 2) return;
        try {
          if (projectRequest.result === undefined) {
            projectsStore.put(project);
            summariesStore.put(summaryOf(project));
          }
          if (activeRequest.result === undefined) stateStore.put(project.id, ACTIVE_KEY);
          stateStore.put({ id: project.id, updatedAt: project.updatedAt }, MIGRATION_KEY);
          setResult(true);
        } catch { fail(); }
      };
      projectRequest.onsuccess = finish;
      activeRequest.onsuccess = finish;
    };
  });
}

export async function openProjectLibrary(): Promise<{ project: Project | null; projects: ProjectSummary[]; warning: string }> {
  const opened = await openDatabase();
  const warnings: string[] = opened.warning ? [opened.warning] : [];
  let fallback: Project | null = null;
  try {
    const legacy = readLegacy();
    if (legacy.warning) warnings.push(legacy.warning);
    if (legacy.text) {
      let legacyProject: Project | null = null;
      try { legacyProject = restoreProject(legacy.text); }
      catch (error) {
        warnings.push(`旧本地任务记录损坏，已保留原记录，请保留原文件用于备份恢复：${(error as Error).message}`);
      }
      if (legacyProject) {
        try {
          const canRemove = await migrateLegacy(opened.db, legacyProject);
          if (canRemove) {
            const removalWarning = removeLegacy();
            if (removalWarning) warnings.push(removalWarning);
          } else {
            warnings.push('旧本地任务与已迁入的版本不同，已保留原记录，未改动项目库；请备份旧任务后手动恢复。');
          }
        } catch (error) {
          fallback = legacyProject;
          warnings.push(`${(error as Error).message}旧本地任务尚未迁入，原记录仍保留；没有活动选择时会在当前页面打开旧任务供备份。`);
        }
      }
    }
    const library = await readLibrary(opened.db);
    return {
      project: library.hasActiveSelection ? library.project : library.project || fallback,
      projects: library.projects,
      warning: warnings.join('；'),
    };
  } finally { opened.db.close(); }
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const opened = await openDatabase();
  try {
    return await runTransaction(opened.db, [SUMMARIES_STORE], 'readonly', (transaction, setResult, fail) => {
      const request = transaction.objectStore(SUMMARIES_STORE).getAll();
      request.onerror = requestError(fail);
      request.onsuccess = () => setResult(sortedSummaries(request.result as ProjectSummary[]));
    });
  } finally { opened.db.close(); }
}

export async function getProject(id: string): Promise<Project | null> {
  const opened = await openDatabase();
  try {
    return await runTransaction(opened.db, [PROJECTS_STORE], 'readonly', (transaction, setResult, fail) => {
      const request = transaction.objectStore(PROJECTS_STORE).get(id);
      request.onerror = requestError(fail);
      request.onsuccess = () => setResult((request.result as Project | undefined) || null);
    });
  } finally { opened.db.close(); }
}

export async function saveProject(project: Project, activate = true): Promise<void> {
  const normalized = restoreProject(JSON.stringify(project));
  const opened = await openDatabase();
  try {
    await runTransaction(opened.db, [PROJECTS_STORE, SUMMARIES_STORE, STATE_STORE], 'readwrite', (transaction, setResult) => {
      transaction.objectStore(PROJECTS_STORE).put(normalized);
      transaction.objectStore(SUMMARIES_STORE).put(summaryOf(normalized));
      if (activate) transaction.objectStore(STATE_STORE).put(normalized.id, ACTIVE_KEY);
      setResult(undefined);
    });
  } finally { opened.db.close(); }
}

export async function setActiveProject(id: string | null): Promise<void> {
  const opened = await openDatabase();
  try {
    await runTransaction(opened.db, [PROJECTS_STORE, STATE_STORE], 'readwrite', (transaction, setResult, fail) => {
      if (id !== null) {
        const request = transaction.objectStore(PROJECTS_STORE).get(id);
        request.onerror = requestError(fail);
        request.onsuccess = () => {
          if (!request.result) { fail(new Error('找不到要切换的项目。')); return; }
          transaction.objectStore(STATE_STORE).put(id, ACTIVE_KEY);
          setResult(undefined);
        };
      } else {
        transaction.objectStore(STATE_STORE).put(null, ACTIVE_KEY);
        setResult(undefined);
      }
    });
  } finally { opened.db.close(); }
}

export async function deleteProject(id: string): Promise<void> {
  const opened = await openDatabase();
  try {
    await runTransaction(opened.db, [PROJECTS_STORE, SUMMARIES_STORE, STATE_STORE], 'readwrite', (transaction, setResult, fail) => {
      const stateStore = transaction.objectStore(STATE_STORE);
      const activeRequest = stateStore.get(ACTIVE_KEY);
      activeRequest.onerror = requestError(fail);
      activeRequest.onsuccess = () => {
        transaction.objectStore(PROJECTS_STORE).delete(id);
        transaction.objectStore(SUMMARIES_STORE).delete(id);
        const active = activeRequest.result as string | null | undefined;
        if (active === id) stateStore.put(null, ACTIVE_KEY);
        setResult(undefined);
      };
    });
  } finally { opened.db.close(); }
}

export async function clearProjects(): Promise<void> {
  const opened = await openDatabase();
  try {
    await runTransaction(opened.db, [PROJECTS_STORE, SUMMARIES_STORE, STATE_STORE], 'readwrite', (transaction, setResult) => {
      transaction.objectStore(PROJECTS_STORE).clear();
      transaction.objectStore(SUMMARIES_STORE).clear();
      transaction.objectStore(STATE_STORE).put(null, ACTIVE_KEY);
      setResult(undefined);
    });
  } finally { opened.db.close(); }
  const removalWarning = removeLegacy();
  if (removalWarning) throw new Error(removalWarning);
}

export async function loadQueueData(): Promise<string | null> {
  const opened = await openDatabase();
  try {
    return await runTransaction(opened.db, [STATE_STORE], 'readonly', (transaction, setResult, fail) => {
      const request = transaction.objectStore(STATE_STORE).get(QUEUE_KEY);
      request.onerror = requestError(fail);
      request.onsuccess = () => {
        setResult(typeof request.result === 'string' ? request.result : null);
      };
    });
  } finally { opened.db.close(); }
}

export async function saveQueueData(text: string | null): Promise<void> {
  const opened = await openDatabase();
  try {
    await runTransaction(opened.db, [STATE_STORE], 'readwrite', (transaction, setResult) => {
      const store = transaction.objectStore(STATE_STORE);
      if (text === null) store.delete(QUEUE_KEY);
      else store.put(text, QUEUE_KEY);
      setResult(undefined);
    });
  } finally { opened.db.close(); }
}
