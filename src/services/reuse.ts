import type { Entry, Project } from '../core/types';
import { resolveValue } from '../core/project';
import { targetLocaleOf } from '../core/locales';
import { lookupDictionary, type Dictionary } from './dictionary';
import type { TranslationMemory } from './memory';

/** 词典切换、记忆清空、任务创建或恢复后统一重算；不把自动候选写入 manual。 */
export function applyReuse(project: Project, personal?: Dictionary, community?: Dictionary, memory?: TranslationMemory): Project {
  const targetLocale = targetLocaleOf(project);
  const entries = project.entries.map(entry => {
    const personalValue = entry.orphan ? undefined : lookupDictionary(personal, entry.namespace, entry.key, entry.source, project.sourceLocale, targetLocale);
    const communityValue = entry.orphan ? undefined : lookupDictionary(community, entry.namespace, entry.key, entry.source, project.sourceLocale, targetLocale);
    const remembered = entry.orphan ? undefined : memory?.lookup(entry.namespace, entry.key, entry.source, project.sourceLocale, targetLocale);
    const next: Entry = {
      ...entry,
      'personal-dict': personalValue,
      'community-dict': communityValue,
      personalDictName: personalValue !== undefined ? personal?.name : undefined,
      communityDictName: communityValue !== undefined ? community?.name : undefined,
      memory: remembered?.target,
      memoryKind: remembered?.kind,
    };
    const replenished = entry.status === 'error' && resolveValue(entry).origin === 'missing' && resolveValue(next).origin !== 'missing';
    if (entry.status !== 'running' && (entry.status !== 'error' || replenished)) {
      if (resolveValue(next).origin !== 'missing') {
        next.status = 'done';
        next.error = undefined;
      } else {
        next.status = 'pending';
      }
    }
    return next;
  });
  return { ...project, entries };
}
