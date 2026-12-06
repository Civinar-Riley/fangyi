import type { GlossaryTerm } from '../core/types';
import { searchDictionary, type Dictionary } from './dictionary';
import type { TranslationMemory } from './memory';

export type ReferenceSource = 'personal-dict' | 'community-dict' | 'memory' | 'term';
export interface ReferenceHit { source: string; target: string; origin: ReferenceSource; name?: string; kind?: 'manual' | 'machine'; exact: boolean }
export interface ReferenceOptions {
  query: string;
  /** 输入了关键词时查术语表；留空时按当前原文只查词典和记忆，适用术语另在下方显示。 */
  typed: boolean;
  namespace: string;
  key: string;
  sourceLocale: string;
  targetLocale: string;
  /** 当前译文：与它相同的候选没有可填入的内容，不再列出。 */
  current: string;
  personal?: Dictionary;
  community?: Dictionary;
  memory?: TranslationMemory;
  terms: GlossaryTerm[];
  limit?: number;
}

export const REFERENCE_LABELS: Record<ReferenceSource, string> = { 'personal-dict': '个人词典', 'community-dict': '社区词典', memory: '翻译记忆', term: '术语表' };

/** 按来源优先级列出候选：个人词典、社区词典、翻译记忆、术语表；同原文同译文只保留最靠前的来源。 */
export function searchReferences(options: ReferenceOptions): { hits: ReferenceHit[]; total: number } {
  const { query, typed, namespace, key, sourceLocale, targetLocale, current, personal, community, memory, terms } = options;
  const hits: ReferenceHit[] = [];
  const entry = typed ? undefined : { namespace, key };
  const add = (hit: ReferenceHit) => { if (hit.target !== current) hits.push(hit); };
  for (const [dictionary, origin] of [[personal, 'personal-dict'], [community, 'community-dict']] as const) {
    for (const hit of searchDictionary(dictionary, query, sourceLocale, targetLocale, entry)) add({ ...hit, origin, name: dictionary?.name });
  }
  for (const record of memory?.search(query, sourceLocale, targetLocale) || []) add({ source: record.source, target: record.target, origin: 'memory', kind: record.kind, exact: record.source === query });
  if (typed) {
    const needle = query.trim().toLowerCase();
    for (const term of terms) {
      if ([term.source, term.target].some(text => text.toLowerCase().includes(needle))) add({ source: term.source, target: term.target, origin: 'term', exact: term.source.toLowerCase() === needle });
    }
  }
  const seen = new Set<string>();
  const unique = hits.filter(hit => {
    const id = JSON.stringify([hit.source, hit.target]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return { hits: unique.slice(0, options.limit || 8), total: unique.length };
}
