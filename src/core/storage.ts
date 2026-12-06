import type { Entry, ExportMode, Project } from './types';
import { EXPORT_MODES } from './types';
import { validLocale } from './locales';
import { extractFtbQuestStrings, ftbQuestKey, ftbQuestPath, type FtbQuestFiles } from './ftbQuests';
import { patchouliKey, patchouliPath, translationEntryId, type PatchouliFiles } from './patchouli';

const STORAGE_KEY = 'fangyi.project.v1';
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const text = (value: unknown) => typeof value === 'string' ? value : '';
const patchouliFiles = (value: unknown): PatchouliFiles | undefined => {
  if (!object(value)) return undefined;
  const files: PatchouliFiles = Object.create(null);
  for (const [path, document] of Object.entries(value)) {
    if (!patchouliPath.test(path) || !object(document)) continue;
    files[path] = document;
  }
  return Object.keys(files).length ? files : undefined;
};

export function restoreProject(json: string): Project {
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error('任务备份不是有效的 JSON 文件。'); }
  if (!object(value) || value.schemaVersion !== 1 || !Array.isArray(value.entries) || !object(value.modInfo) || !object(value.modFile)) {
    throw new Error('这不是受支持的方译任务备份，请选择“备份任务”导出的 JSON。');
  }
  if (!strings(value.namespaces) || !strings(value.locales) || typeof value.sourceLocale !== 'string') throw new Error('备份缺少语言或命名空间信息。');
  if (value.targetLocale !== undefined && !validLocale(value.targetLocale)) throw new Error('备份中的目标语言代码格式不正确。');
  const ftbQuests: FtbQuestFiles = Object.create(null);
  const questItems = new Map<string, Map<string, ReturnType<typeof extractFtbQuestStrings>[number]>>();
  if (value.ftbQuests !== undefined) {
    if (!object(value.ftbQuests)) throw new Error('备份中的任务书结构不正确。');
    for (const [path, document] of Object.entries(value.ftbQuests)) {
      if (!ftbQuestPath.test(path) || typeof document !== 'string') throw new Error('备份中的任务书文件或路径不正确。');
      try { questItems.set(path, new Map(extractFtbQuestStrings(document).map(field => [field.pointer, field]))); }
      catch (error) { throw new Error(path + '：' + (error as Error).message); }
      ftbQuests[path] = document;
    }
  }
  const seen = new Set<string>();
  const entries: Entry[] = value.entries.map((item: unknown) => {
    if (!object(item) || typeof item.namespace !== 'string' || !/^[a-z0-9_.-]+$/.test(item.namespace) || typeof item.key !== 'string' || typeof item.source !== 'string') {
      throw new Error('备份中的翻译条目格式不正确。');
    }
    let patchouli: Entry['patchouli'];
    if (item.patchouli !== undefined) {
      const location = item.patchouli;
      if (!object(location) || typeof location.path !== 'string' || typeof location.pointer !== 'string'
        || !patchouliPath.test(location.path) || !location.pointer.startsWith('/')
        || patchouliPath.exec(location.path)?.[1] !== item.namespace || patchouliKey(location.path, location.pointer) !== item.key) throw new Error('备份中的手册字段位置不正确。');
      patchouli = { path: location.path, pointer: location.pointer };
    }
    let ftbQuest: Entry['ftbQuest'];
    if (item.ftbQuest !== undefined) {
      const location = item.ftbQuest;
      if (!object(location) || typeof location.path !== 'string' || typeof location.pointer !== 'string' || patchouli || item.namespace !== 'ftbquests') throw new Error('备份中的任务书字段位置不正确。');
      const field = questItems.get(location.path)?.get(location.pointer);
      if (!ftbQuestPath.test(location.path) || !location.pointer.startsWith('/') || !item.key.startsWith(ftbQuestKey(location.path, ''))) throw new Error('备份中的任务书字段位置不正确。');
      if (item.orphan !== true && (!field || ftbQuestKey(location.path, field.key) !== item.key || field.text !== item.source)) throw new Error('备份中的任务书文本与原字段不一致，请使用完整任务备份。');
      ftbQuest = { path: location.path, pointer: location.pointer };
    }
    if (item.kubejs === true && (patchouli || ftbQuest)) throw new Error('备份中的内容类型不正确。');
    const id = translationEntryId(item.namespace, item.key, patchouli, ftbQuest);
    if (seen.has(id)) throw new Error(`备份中有重复条目：${item.namespace} / ${item.key}`);
    seen.add(id);
    const entry: Entry = {
      id, namespace: item.namespace, key: item.key, source: item.source, ...(patchouli ? { patchouli } : {}), ...(ftbQuest ? { ftbQuest } : {}), ...(item.kubejs === true ? { kubejs: true } : {}), selected: item.selected !== false,
      status: ['pending', 'done', 'error'].includes(String(item.status)) ? item.status as Entry['status'] : 'pending',
    };
    for (const field of ['mod', 'pack', 'machine', 'manual', 'personal-dict', 'community-dict', 'memory', 'personalDictName', 'communityDictName', 'error', 'previousSource'] as const) {
      if (typeof item[field] === 'string') entry[field] = item[field];
    }
    if (item.memoryKind === 'manual' || item.memoryKind === 'machine') entry.memoryKind = item.memoryKind;
    for (const field of ['sourceChanged', 'orphan', 'formatEdited'] as const) if (item[field] === true) entry[field] = true;
    if (['pack', 'mod', 'machine'].includes(String(item.preferred))) entry.preferred = item.preferred as Entry['preferred'];
    return entry;
  });
  const descriptor = (item: Record<string, unknown>) => ({ name: text(item.name), size: typeof item.size === 'number' ? item.size : 0 });
  return {
    schemaVersion: 1, id: text(value.id) || crypto.randomUUID(), name: text(value.name),
    createdAt: text(value.createdAt), updatedAt: text(value.updatedAt), sourceLocale: value.sourceLocale, targetLocale: value.targetLocale as string | undefined ?? 'zh_cn',
    ...(typeof value.legacyLanguage === 'boolean' ? { legacyLanguage: value.legacyLanguage } : {}),
    namespaces: [...value.namespaces], locales: [...value.locales], entries,
    patchouli: patchouliFiles(value.patchouli), patchouliPack: patchouliFiles(value.patchouliPack),
    ftbQuests: Object.keys(ftbQuests).length ? ftbQuests : undefined,
    modInfo: { name: text(value.modInfo.name), version: text(value.modInfo.version), minecraft: text(value.modInfo.minecraft), loader: text(value.modInfo.loader) },
    modFile: descriptor(value.modFile),
    packFile: object(value.packFile) ? descriptor(value.packFile) : undefined,
    packMetadata: object(value.packMetadata) ? value.packMetadata : undefined,
    exportSettings: object(value.exportSettings) ? {
      mode: (EXPORT_MODES as readonly string[]).includes(String(value.exportSettings.mode)) ? value.exportSettings.mode as ExportMode : 'new',
      fileName: text(value.exportSettings.fileName), target: text(value.exportSettings.target), metadataText: text(value.exportSettings.metadataText),
      icon: value.exportSettings.icon === null ? null : typeof value.exportSettings.icon === 'string' && value.exportSettings.icon.startsWith('data:image/png;base64,') ? value.exportSettings.icon : undefined,
      cfpaSlug: text(value.exportSettings.cfpaSlug), cfpaVersion: text(value.exportSettings.cfpaVersion),
    } : undefined,
    issues: Array.isArray(value.issues) ? value.issues.filter(object).map(issue => ({ path: text(issue.path), message: text(issue.message) })) : [],
  };
}

export function backupProject(project: Project): string {
  return JSON.stringify(restoreProject(JSON.stringify(project)), null, 2);
}

export function saveProject(project: Project): void {
  try { localStorage.setItem(STORAGE_KEY, backupProject(project)); }
  catch { throw new Error('本机自动保存失败，可能是浏览器空间不足或禁用了存储。请立即备份任务；当前页面中的修改仍然保留。'); }
}

export function loadProject(): Project | null {
  let saved: string | null;
  try { saved = localStorage.getItem(STORAGE_KEY); }
  catch { throw new Error('无法读取本机任务。可以继续工作，请用任务备份保存进度。'); }
  return saved ? restoreProject(saved) : null;
}

export const clearProject = () => localStorage.removeItem(STORAGE_KEY);
