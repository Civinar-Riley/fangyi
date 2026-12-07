import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBDatabase, IDBFactory, IDBObjectStore, IDBVersionChangeEvent } from 'fake-indexeddb';
import {
  clearProjects, deleteProject, getProject, listProjects, loadQueueData,
  openProjectLibrary, saveProject, saveQueueData, setActiveProject,
} from '../src/core/projectDatabase';
import { backupProject, LEGACY_PROJECT_KEY, restoreProject } from '../src/core/storage';
import type { Entry, Project } from '../src/core/types';

const entry = (patch: Partial<Entry> = {}): Entry => ({
  id: 'example/item.iron', namespace: 'example', key: 'item.iron', source: 'Iron Ingot',
  selected: true, status: 'pending', ...patch,
});
const project = (id = 'first', patch: Partial<Project> = {}): Project => ({
  schemaVersion: 1, id, name: `任务 ${id}`, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', sourceLocale: 'en_us', targetLocale: 'zh_cn',
  entries: [entry()], namespaces: ['example'], locales: ['en_us'], issues: [],
  modInfo: { name: 'Example', version: '1.2.3', minecraft: '1.21', loader: 'Fabric' },
  modFile: { name: 'example.jar', size: 12 }, ...patch,
});
let data: Map<string, string>;
let local: { getItem: ReturnType<typeof vi.fn>; setItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  data = new Map();
  local = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { data.set(key, value); }),
    removeItem: vi.fn((key: string) => { data.delete(key); }),
  };
  vi.stubGlobal('localStorage', local);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function rawDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('fangyi-projects', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function stateValue(key: string): Promise<unknown> {
  const db = await rawDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('state', 'readonly');
      const request = transaction.objectStore('state').get(key);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

// Let a request succeed, then abort its transaction before oncomplete.
function abortWrite(storeName: string) {
  const put = IDBObjectStore.prototype.put;
  return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    const request = put.apply(this, args);
    if (this.name === storeName) request.addEventListener('success', () => this.transaction.abort());
    return request;
  });
}

describe('项目库', () => {
  it('多个任务独立保存、读取和更新，等待写事务完成后才能读取', async () => {
    const first = project('first');
    const second = project('second', { name: '第二个任务' });
    await saveProject(first);
    await saveProject(second);
    await saveProject({ ...first, name: '更新后的第一个任务' }, false);
    expect((await getProject('first'))?.name).toBe('更新后的第一个任务');
    expect(await getProject('second')).toEqual(restoreProject(JSON.stringify(second)));
    expect((await openProjectLibrary()).project?.id).toBe('second');
    expect((await listProjects()).map(item => item.id).sort()).toEqual(['first', 'second']);
  });

  it('摘要按更新时间倒序，使用实际有效译文计数和模组版本', async () => {
    await saveProject(project('old'));
    const newer = project('new', {
      updatedAt: '2026-02-01T00:00:00.000Z', targetLocale: 'ja_jp',
      entries: [entry({ manual: '铁锭' }), entry({ key: 'blank', manual: '', status: 'pending' }),
        entry({ key: 'missing', machine: '  ', status: 'done' }), entry({ key: 'dict', 'personal-dict': '词典译文' }),
        entry({ key: 'orphan', manual: '已移除译文', orphan: true }), entry({ key: 'orphan-missing', orphan: true })],
    });
    await saveProject(newer);
    expect(await listProjects()).toEqual([
      { id: 'new', name: newer.name, updatedAt: newer.updatedAt, sourceLocale: 'en_us', targetLocale: 'ja_jp', entryCount: 4, translatedCount: 3, version: '1.2.3' },
      { id: 'old', name: '任务 old', updatedAt: '2026-01-01T00:00:00.000Z', sourceLocale: 'en_us', targetLocale: 'zh_cn', entryCount: 1, translatedCount: 0, version: '1.2.3' },
    ]);
  });

  it('显式切换活动项目，空值在重新打开和后台保存后仍保持空工作台', async () => {
    await saveProject(project('first'));
    await saveProject(project('second'));
    await setActiveProject('first');
    expect((await openProjectLibrary()).project?.id).toBe('first');
    await setActiveProject(null);
    await saveProject(project('second', { name: '后台更新' }), false);
    expect((await openProjectLibrary()).project).toBeNull();
    expect(await stateValue('activeProjectId')).toBeNull();
    expect(await listProjects()).toHaveLength(2);
  });

  it('读取或删除不存在的 id 不切换；切换不存在的 id 报错并保留当前选择', async () => {
    await saveProject(project());
    expect(await getProject('missing')).toBeNull();
    await deleteProject('missing');
    await expect(setActiveProject('missing')).rejects.toThrow('找不到');
    expect((await openProjectLibrary()).project?.id).toBe('first');
  });

  it('删除非当前任务隔离其他任务，删除当前任务清空工作台而不自动切换', async () => {
    await saveProject(project('first'));
    await saveProject(project('second'));
    await deleteProject('first');
    expect(await getProject('first')).toBeNull();
    expect((await openProjectLibrary()).project?.id).toBe('second');
    await saveProject(project('third'), false);
    await deleteProject('second');
    expect((await openProjectLibrary()).project).toBeNull();
    expect((await listProjects()).map(item => item.id)).toEqual(['third']);
  });

  it('保存与备份使用相同规范化，丢弃密钥和未知字段并重置运行状态', async () => {
    const value = { ...project(), apiKey: 'project-secret', settings: { authorization: 'auth-secret' },
      entries: [{ ...entry({ status: 'running' }), apiKey: 'entry-secret' }],
      modInfo: { ...project().modInfo, apiKey: 'mod-secret' },
    };
    await saveProject(value);
    const restored = await getProject(value.id);
    expect(restored).toEqual(restoreProject(backupProject(value)));
    expect(restored?.entries[0].status).toBe('pending');
    expect(JSON.stringify(restored)).not.toMatch(/secret|apiKey|authorization|settings/);
    expect(JSON.stringify(await listProjects())).not.toMatch(/secret|apiKey|authorization|settings/);
  });

  it('写请求成功但事务最终中止时拒绝，项目、摘要和活动选择一起回滚', async () => {
    await saveProject(project('first'));
    const failure = abortWrite('summaries');
    await expect(saveProject(project('second'))).rejects.toThrow('备份');
    failure.mockRestore();
    expect(await getProject('second')).toBeNull();
    expect((await listProjects()).map(item => item.id)).toEqual(['first']);
    expect((await openProjectLibrary()).project?.id).toBe('first');
  });

  it('清理只清任务，保留其他 localStorage、队列和迁移标记，同时移除旧任务键', async () => {
    data.set(LEGACY_PROJECT_KEY, backupProject(project('legacy')));
    data.set('fangyi-config', 'api configuration');
    data.set('fangyi-dictionary', 'dictionary');
    data.set('fangyi-memory', 'memory');
    await openProjectLibrary();
    const marker = await stateValue('legacyProjectMigrated');
    await saveProject(project('new'));
    await saveQueueData('{"items":[]}');
    data.set(LEGACY_PROJECT_KEY, backupProject(project('old-copy')));
    await clearProjects();
    expect(await listProjects()).toEqual([]);
    expect((await openProjectLibrary()).project).toBeNull();
    expect(data.has(LEGACY_PROJECT_KEY)).toBe(false);
    expect(data.get('fangyi-config')).toBe('api configuration');
    expect(data.get('fangyi-dictionary')).toBe('dictionary');
    expect(data.get('fangyi-memory')).toBe('memory');
    expect(await loadQueueData()).toBe('{"items":[]}');
    expect(await stateValue('legacyProjectMigrated')).toEqual(marker);
    expect(local.removeItem.mock.calls.every(([key]) => key === LEGACY_PROJECT_KEY)).toBe(true);
  });

  it('清理旧键失败时明确报错，数据库清理已提交且空工作台选择保留', async () => {
    await saveProject(project());
    data.set(LEGACY_PROJECT_KEY, backupProject(project('legacy')));
    local.removeItem.mockImplementation(() => { throw new Error('denied'); });
    await expect(clearProjects()).rejects.toThrow('无法删除旧本地任务记录');
    expect(await listProjects()).toEqual([]);
    expect(await stateValue('activeProjectId')).toBeNull();
    expect(data.has(LEGACY_PROJECT_KEY)).toBe(true);
  });
});

describe('旧单项目迁移', () => {
  it('迁入项目、摘要、活动选择和一次完成标记，提交后再移除旧键', async () => {
    const original = project('legacy');
    data.set(LEGACY_PROJECT_KEY, backupProject(original));
    const library = await openProjectLibrary();
    expect(library.warning).toBe('');
    expect(library.project).toEqual(restoreProject(JSON.stringify(original)));
    expect(library.projects.map(item => item.id)).toEqual(['legacy']);
    expect(data.has(LEGACY_PROJECT_KEY)).toBe(false);
    expect(await stateValue('legacyProjectMigrated')).toEqual({ id: 'legacy', updatedAt: project('legacy').updatedAt });
  });

  it('迁入不覆盖同 id 新任务，也不改变已有活动选择', async () => {
    await saveProject(project('legacy', { name: '数据库新任务' }));
    await saveProject(project('chosen'));
    data.set(LEGACY_PROJECT_KEY, backupProject(project('legacy', { name: '旧任务' })));
    const library = await openProjectLibrary();
    expect(library.project?.id).toBe('chosen');
    expect((await getProject('legacy'))?.name).toBe('数据库新任务');
    expect(library.projects.find(item => item.id === 'legacy')?.name).toBe('数据库新任务');
    expect(data.has(LEGACY_PROJECT_KEY)).toBe(false);
  });

  it('已有 active null 时迁入项目但保持空工作台', async () => {
    await setActiveProject(null);
    data.set(LEGACY_PROJECT_KEY, backupProject(project('legacy')));
    const library = await openProjectLibrary();
    expect(library.project).toBeNull();
    expect(library.projects.map(item => item.id)).toEqual(['legacy']);
  });

  it('源为空不封死迁移，之后恢复旧源仍能迁入', async () => {
    expect((await openProjectLibrary()).warning).toBe('');
    expect(await stateValue('legacyProjectMigrated')).toBeUndefined();
    data.set(LEGACY_PROJECT_KEY, backupProject(project('recovered')));
    expect((await openProjectLibrary()).project?.id).toBe('recovered');
  });

  it('旧源损坏时保留原文并返回 warning，已有列表和活动项目仍可读取', async () => {
    await saveProject(project('current'));
    data.set(LEGACY_PROJECT_KEY, '{broken');
    const library = await openProjectLibrary();
    expect(library.warning).toMatch(/损坏.*保留/);
    expect(library.project?.id).toBe('current');
    expect(library.projects.map(item => item.id)).toEqual(['current']);
    expect(data.get(LEGACY_PROJECT_KEY)).toBe('{broken');
    expect(await stateValue('legacyProjectMigrated')).toBeUndefined();
    data.set(LEGACY_PROJECT_KEY, backupProject(project('repaired')));
    expect((await openProjectLibrary()).projects).toHaveLength(2);
  });

  it('旧源读取失败会警告但保留数据库列表，不记录迁入完成', async () => {
    await saveProject(project());
    local.getItem.mockImplementation(() => { throw new Error('denied'); });
    const library = await openProjectLibrary();
    expect(library.warning).toContain('无法读取旧本地任务');
    expect(library.projects).toHaveLength(1);
    expect(await stateValue('legacyProjectMigrated')).toBeUndefined();
  });

  it('迁移写事务中止时旧源保留且标记回滚，恢复写入后可重试', async () => {
    await saveProject(project('current'));
    const source = backupProject(project('legacy'));
    data.set(LEGACY_PROJECT_KEY, source);
    const failure = abortWrite('summaries');
    const library = await openProjectLibrary();
    failure.mockRestore();
    expect(library.warning).toContain('备份');
    expect(library.project?.id).toBe('current');
    expect(library.projects.map(item => item.id)).toEqual(['current']);
    expect(data.get(LEGACY_PROJECT_KEY)).toBe(source);
    expect(local.removeItem).not.toHaveBeenCalled();
    expect(await stateValue('legacyProjectMigrated')).toBeUndefined();
    expect((await openProjectLibrary()).projects).toHaveLength(2);
    expect(data.has(LEGACY_PROJECT_KEY)).toBe(false);
  });

  it('首次迁移写失败时返回有效旧任务供内存备份，且保留旧源和空数据库', async () => {
    const legacy = project('legacy');
    const source = backupProject(legacy);
    data.set(LEGACY_PROJECT_KEY, source);
    const failure = abortWrite('summaries');
    const library = await openProjectLibrary();
    failure.mockRestore();
    expect(library.project).toEqual(restoreProject(source));
    expect(library.projects).toEqual([]);
    expect(library.warning).toMatch(/备份.*尚未迁入/);
    expect(await getProject('legacy')).toBeNull();
    expect(await stateValue('activeProjectId')).toBeUndefined();
    expect(await stateValue('legacyProjectMigrated')).toBeUndefined();
    expect(data.get(LEGACY_PROJECT_KEY)).toBe(source);
    expect(local.removeItem).not.toHaveBeenCalled();
  });

  it('显式空工作台不被迁移失败的内存回退覆盖', async () => {
    await setActiveProject(null);
    data.set(LEGACY_PROJECT_KEY, backupProject(project('legacy')));
    const failure = abortWrite('summaries');
    const library = await openProjectLibrary();
    failure.mockRestore();
    expect(library.project).toBeNull();
    expect(library.warning).toContain('尚未迁入');
    expect(await stateValue('activeProjectId')).toBeNull();
    expect(data.has(LEGACY_PROJECT_KEY)).toBe(true);
  });

  it.each([
    ['不同 id', backupProject(project('other'))],
    ['不同更新时间', backupProject(project('legacy', { updatedAt: '2026-02-01T00:00:00.000Z' }))],
    ['损坏原文', '{broken'],
  ])('已有迁移标记后遇到%s保留旧源并警告，不覆盖项目或活动选择', async (_kind, text) => {
    data.set(LEGACY_PROJECT_KEY, backupProject(project('legacy')));
    await openProjectLibrary();
    await saveProject(project('chosen'));
    data.set(LEGACY_PROJECT_KEY, text);
    local.removeItem.mockClear();
    const library = await openProjectLibrary();
    expect(library.warning).toMatch(/不同|损坏/);
    expect(library.project?.id).toBe('chosen');
    expect(library.projects.map(item => item.id).sort()).toEqual(['chosen', 'legacy']);
    expect((await getProject('legacy'))?.updatedAt).toBe(project('legacy').updatedAt);
    expect(data.get(LEGACY_PROJECT_KEY)).toBe(text);
    expect(local.removeItem).not.toHaveBeenCalled();
    expect(await stateValue('legacyProjectMigrated')).toEqual({ id: 'legacy', updatedAt: project('legacy').updatedAt });
  });

  it('旧键删除失败有 warning，删除迁入项目后重开也不会重复迁入', async () => {
    data.set(LEGACY_PROJECT_KEY, backupProject(project('legacy')));
    local.removeItem.mockImplementation(() => { throw new Error('denied'); });
    expect((await openProjectLibrary()).warning).toContain('无法删除旧本地任务记录');
    expect(await stateValue('legacyProjectMigrated')).toEqual({ id: 'legacy', updatedAt: project('legacy').updatedAt });
    await deleteProject('legacy');
    const library = await openProjectLibrary();
    expect(library.projects).toEqual([]);
    expect(library.project).toBeNull();
    expect(library.warning).toContain('无法删除');
    expect(await stateValue('legacyProjectMigrated')).toEqual({ id: 'legacy', updatedAt: project('legacy').updatedAt });
    local.removeItem.mockImplementation((key: string) => { data.delete(key); });
    expect((await openProjectLibrary()).warning).toBe('');
    expect(data.has(LEGACY_PROJECT_KEY)).toBe(false);
  });
});

describe('队列原文与数据库错误', () => {
  it('队列只存原字符串，null 删除，清理项目不删除队列', async () => {
    expect(await loadQueueData()).toBeNull();
    const text = '  {"items":[{"id":"one"}]}\n';
    await saveQueueData(text);
    expect(await loadQueueData()).toBe(text);
    expect(await stateValue('modQueue')).toBe(text);
    await clearProjects();
    expect(await loadQueueData()).toBe(text);
    await saveQueueData('');
    expect(await loadQueueData()).toBe('');
    await saveQueueData(null);
    expect(await loadQueueData()).toBeNull();
    expect(await stateValue('modQueue')).toBeUndefined();
  });

  it('队列事务中止时不报成功并保留原字符串', async () => {
    await saveQueueData('old');
    const failure = abortWrite('state');
    await expect(saveQueueData('new')).rejects.toThrow('备份');
    failure.mockRestore();
    expect(await loadQueueData()).toBe('old');
  });

  it('IndexedDB 缺失或打开抛错时拒绝初始化，保留旧源供上层备份', async () => {
    const source = backupProject(project());
    data.set(LEGACY_PROJECT_KEY, source);
    vi.stubGlobal('indexedDB', undefined);
    await expect(openProjectLibrary()).rejects.toThrow('无法初始化项目数据库');
    await expect(saveProject(project())).rejects.toThrow('备份');
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('denied'); } });
    await expect(openProjectLibrary()).rejects.toThrow('备份');
    expect(data.get(LEGACY_PROJECT_KEY)).toBe(source);
    expect(local.removeItem).not.toHaveBeenCalled();
  });

  it('打开请求异步失败时返回中文备份建议', async () => {
    const request: { onerror?: () => void } = {};
    vi.stubGlobal('indexedDB', { open: () => { queueMicrotask(() => request.onerror?.()); return request; } });
    await expect(openProjectLibrary()).rejects.toThrow(/无法初始化.*备份/);
  });

  it('blocked 立即提示关闭其他页面，迟到的连接会关闭', async () => {
    const close = vi.fn();
    const request: { onblocked?: () => void; onsuccess?: () => void; result: { close: typeof close } } = { result: { close } };
    vi.stubGlobal('indexedDB', { open: () => { queueMicrotask(() => request.onblocked?.()); return request; } });
    await expect(openProjectLibrary()).rejects.toThrow('关闭其他方译工作台');
    request.onsuccess?.();
    expect(close).toHaveBeenCalledOnce();
  });

  it('versionchange 会关闭连接以允许其他页面升级', async () => {
    let watched: IDBDatabase | undefined;
    const close = IDBDatabase.prototype.close;
    const spy = vi.spyOn(IDBDatabase.prototype, 'close').mockImplementation(function (this: IDBDatabase) {
      if (this.onversionchange) watched = this;
      return close.call(this);
    });
    await listProjects();
    const calls = spy.mock.calls.length;
    watched!.dispatchEvent(new IDBVersionChangeEvent('versionchange', { oldVersion: 1, newVersion: 2 }));
    expect(spy).toHaveBeenCalledTimes(calls + 1);
  });
});
