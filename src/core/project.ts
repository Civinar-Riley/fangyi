import type { Archive, Entry, Origin, Project } from './types';
import { entryId, sourceLocales } from './archives';
import { targetLocaleOf, validLocale } from './locales';
import { extractFtbQuestStrings, ftbQuestKey } from './ftbQuests';
import { archiveEntryValue, extractPatchouliStrings, patchouliKey, patchouliPath, translationEntryId } from './patchouli';

export const ORIGIN_LABELS: Record<Origin, string> = { manual: '人工修改', pack: '资源包', mod: '模组自带', machine: '机器翻译', 'personal-dict': '个人词典', 'community-dict': '社区词典', memory: '翻译记忆', missing: '待补译' };

export function resolveValue(entry: Entry): { value: string; origin: Origin; dictName?: string } {
  const order: Exclude<Origin, 'missing'>[] = ['manual', ...(entry.preferred ? [entry.preferred] : []), 'pack', 'mod', 'personal-dict', 'community-dict', 'memory', 'machine'];
  for (const origin of order) {
    const value = entry[origin];
    if (typeof value === 'string' && (origin === 'manual' || value.trim().length > 0)) {
      const dictName = origin === 'personal-dict' ? entry.personalDictName : origin === 'community-dict' ? entry.communityDictName : undefined;
      return dictName !== undefined ? { value, origin, dictName } : { value, origin };
    }
  }
  return { value: '', origin: 'missing' };
}

export function createProject(mod: Archive, sourceLocale: string, previous?: Project, targetLocale = previous ? targetLocaleOf(previous) : 'zh_cn'): Project {
  if (!validLocale(targetLocale)) throw new Error('目标语言代码格式不正确。');
  if (sourceLocale === targetLocale) throw new Error('源语言与目标语言不能相同，请选择另一种语言。');
  if (!sourceLocales(mod).includes(sourceLocale)) throw new Error('模组没有这个源语言，请从发现的语言中选择。');
  const now = new Date().toISOString();
  const namespaces = new Set(mod.namespaces);
  const legacyLanguage = Object.values(mod.zip.files).some(file => {
    const match = /^assets\/([^/]+)\/lang\/([^/]+)\.lang$/.exec(file.name);
    return !file.dir && !!match && namespaces.has(match[1]) && match[2].toLowerCase() === sourceLocale.toLowerCase();
  });
  const compatible = previous && targetLocaleOf(previous) === targetLocale ? previous : undefined;
  const old = new Map(compatible?.entries.map(entry => [entry.id, entry]));
  const entries: Entry[] = [];
  const issues = [...mod.issues];
  for (const namespace of mod.namespaces) {
    const source = mod.languages[namespace]?.[sourceLocale];
    if (!source) {
      if (mod.languages[namespace]) issues.push({ path: `assets/${namespace}/lang/${sourceLocale}.json`, message: '这个命名空间没有所选源语言，不计入覆盖率。已有语言资源仍会在原包中保留。' });
      continue;
    }
    const translated = mod.languages[namespace]?.[targetLocale] || {};
    for (const [key, value] of Object.entries(source)) {
      const id = entryId(namespace, key);
      const prior = old.get(id);
      const entry: Entry = {
        id, namespace, key, source: value, mod: translated[key], selected: true, status: 'pending',
        ...(mod.kubejs?.[namespace]?.[sourceLocale]?.includes(key) ? { kubejs: true } : {}),
        ...(prior ? {
          manual: prior.manual,
          pack: prior.pack,
          machine: prior.machine,
          formatEdited: prior.formatEdited,
          preferred: prior.preferred,
          ...(previous?.sourceLocale === sourceLocale && prior.source === value ? {
            'personal-dict': prior['personal-dict'],
            'community-dict': prior['community-dict'],
            memory: prior.memory,
            personalDictName: prior.personalDictName,
            communityDictName: prior.communityDictName,
            memoryKind: prior.memoryKind,
          } : {}),
          sourceChanged: prior.source !== value || prior.sourceChanged,
          previousSource: prior.source !== value ? prior.source : prior.previousSource,
        } : {}),
      };
      entry.status = resolveValue(entry).origin === 'missing' ? 'pending' : 'done';
      entries.push(entry);
      old.delete(id);
    }
    for (const [key, value] of Object.entries(translated)) {
      const id = entryId(namespace, key);
      if (Object.hasOwn(source, key)) continue;
      const prior = old.get(id);
      entries.push({ id, namespace, key, source: prior?.source || '', mod: value, ...prior, selected: false, orphan: true, status: 'done' });
      old.delete(id);
    }
  }
  for (const [path, document] of Object.entries(mod.patchouli || {})) {
    const match = patchouliPath.exec(path)!;
    if (match[3] !== sourceLocale) continue;
    for (const { pointer, text } of extractPatchouliStrings(document)) {
      const patchouli = { path, pointer };
      const namespace = match[1];
      const key = patchouliKey(path, pointer);
      const id = translationEntryId(namespace, key, patchouli);
      const prior = old.get(id);
      const entry: Entry = {
        id, namespace, key, source: text, patchouli, selected: true, status: 'pending',
        ...(prior ? {
          manual: prior.manual, pack: prior.pack, machine: prior.machine, preferred: prior.preferred,
          formatEdited: prior.formatEdited,
          sourceChanged: prior.source !== text || prior.sourceChanged,
          previousSource: prior.source !== text ? prior.source : prior.previousSource,
        } : {}),
      };
      entry.mod = archiveEntryValue(mod, entry, targetLocale);
      entry.status = resolveValue(entry).origin === 'missing' ? 'pending' : 'done';
      entries.push(entry);
      old.delete(id);
    }
  }
  for (const [path, document] of Object.entries(mod.ftbQuests || {})) {
    for (const item of extractFtbQuestStrings(document)) {
      const ftbQuest = { path, pointer: item.pointer };
      const key = ftbQuestKey(path, item.key);
      const namespace = 'ftbquests';
      const id = translationEntryId(namespace, key, undefined, ftbQuest);
      const prior = old.get(id);
      const entry: Entry = {
        id, namespace, key, source: item.text, ftbQuest, selected: true, status: 'pending',
        ...(prior ? {
          manual: prior.manual, machine: prior.machine, formatEdited: prior.formatEdited,
          sourceChanged: prior.source !== item.text || prior.sourceChanged,
          previousSource: prior.source !== item.text ? prior.source : prior.previousSource,
        } : {}),
      };
      entry.status = resolveValue(entry).origin === 'missing' ? 'pending' : 'done';
      entries.push(entry);
      old.delete(id);
    }
  }
  for (const entry of old.values()) entries.push({ ...entry, orphan: true, selected: false, status: resolveValue(entry).origin === 'missing' ? 'pending' : 'done' });
  return {
    schemaVersion: 1, id: previous?.id || crypto.randomUUID(), name: mod.info.name,
    createdAt: previous?.createdAt || now, updatedAt: now, sourceLocale, targetLocale, legacyLanguage, entries,
    namespaces: mod.namespaces, locales: sourceLocales(mod), issues, patchouli: mod.patchouli, ftbQuests: mod.ftbQuests, modInfo: mod.info,
    modFile: { name: mod.fileName, size: mod.size },
    packFile: previous?.packFile, packMetadata: previous?.packMetadata, patchouliPack: compatible?.patchouliPack, exportSettings: compatible?.exportSettings,
  };
}

export function mergePack(project: Project, pack: Archive): Project {
  const entries: Entry[] = project.entries.map(entry => {
    const value = archiveEntryValue(pack, entry, targetLocaleOf(project));
    const next = { ...entry, pack: value, error: undefined };
    next.status = resolveValue(next).origin === 'missing' ? 'pending' as const : 'done' as const;
    return next;
  });
  const known = new Set(entries.map(entry => entry.id));
  for (const namespace of project.namespaces) {
    for (const [key, value] of Object.entries(pack.languages[namespace]?.[targetLocaleOf(project)] || {})) {
      const id = entryId(namespace, key);
      if (!known.has(id)) entries.push({ id, namespace, key, source: '', pack: value, orphan: true, selected: false, status: 'done' });
    }
  }
  return {
    ...project, entries,
    patchouliPack: Object.fromEntries(Object.entries(pack.patchouli || {}).filter(([path]) => patchouliPath.exec(path)?.[3] === targetLocaleOf(project))),
    packFile: { name: pack.fileName, size: pack.size }, packMetadata: pack.metadata,
    issues: [...project.issues.filter(issue => !issue.message.startsWith('资源包：')), ...pack.issues.map(issue => ({ ...issue, message: `资源包：${issue.message}` }))],
    updatedAt: new Date().toISOString(),
  };
}

export function conflicts(entry: Entry) {
  const choices = (['pack', 'mod', 'machine'] as const)
    .flatMap(origin => entry[origin]?.trim() ? [{ origin, value: entry[origin]! }] : []);
  return new Set(choices.map(choice => choice.value)).size > 1 ? choices : [];
}

export function matchesOriginal(project: Project, mod: Archive): boolean {
  if (project.modFile.name !== mod.fileName || project.modFile.size !== mod.size) return false;
  if (project.modInfo.name !== mod.info.name || project.modInfo.version !== mod.info.version) return false;
  const entries = project.entries.filter(entry => !entry.orphan);
  const questTexts = new Map(Object.entries(mod.ftbQuests || {}).map(([path, document]) => [path, new Map(extractFtbQuestStrings(document).map(item => [item.pointer, item.text]))]));
  const count = Object.values(mod.languages).reduce((sum, languages) => sum + Object.keys(languages[project.sourceLocale] || {}).length, 0)
    + Object.entries(mod.patchouli || {}).filter(([path]) => patchouliPath.exec(path)?.[3] === project.sourceLocale).reduce((sum, [, document]) => sum + extractPatchouliStrings(document).length, 0)
    + [...questTexts.values()].reduce((sum, texts) => sum + texts.size, 0);
  const documents = Object.fromEntries(Object.entries(mod.patchouli || {}).filter(([path]) => patchouliPath.exec(path)?.[3] === project.sourceLocale));
  const savedDocuments = Object.fromEntries(Object.entries(project.patchouli || {}).filter(([path]) => patchouliPath.exec(path)?.[3] === project.sourceLocale));
  const questFiles = mod.ftbQuests || {};
  const savedQuestFiles = project.ftbQuests || {};
  const sameQuests = Object.keys(questFiles).length === Object.keys(savedQuestFiles).length
    && Object.entries(questFiles).every(([path, text]) => savedQuestFiles[path] === text);
  return sameQuests && count === entries.length && entries.every(entry => (entry.ftbQuest
    ? questTexts.get(entry.ftbQuest.path)?.get(entry.ftbQuest.pointer)
    : archiveEntryValue(mod, entry, project.sourceLocale)) === entry.source)
    && JSON.stringify(savedDocuments) === JSON.stringify(documents);
}
