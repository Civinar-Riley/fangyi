import type { GlossaryTerm } from '../core/types';
import { isChineseTarget } from '../core/locales';
import starter from './data/minecraft-glossary.json';
import { withoutProtectedText } from './protection';

// The starter contains 196 terms; retain the two existing broader terms as well.
export const BUILTIN_TERMS: GlossaryTerm[] = [
  ...starter.terms.map(({ source, target }) => ({ source, target })),
  { source: 'Netherite', target: '下界合金' },
  { source: 'Enchantment', target: '附魔' },
];

export function effectiveTerms(user: GlossaryTerm[], targetLocale = 'zh_cn'): GlossaryTerm[] {
  const map = new Map((isChineseTarget(targetLocale) ? BUILTIN_TERMS : []).map(term => [term.source.toLowerCase(), term]));
  for (const term of user) {
    const source = term.source.trim();
    const target = term.target.trim();
    if (source && target) map.set(source.toLowerCase(), { source, target });
  }
  return [...map.values()];
}

/** Prefer the longest phrase at each occurrence, e.g. Blast Furnace over Furnace. */
export function applicableTerms(source: string, terms: GlossaryTerm[]): GlossaryTerm[] {
  const prose = withoutProtectedText(source);
  const occupied: { start: number; end: number }[] = [];
  const applicable = new Set<GlossaryTerm>();
  for (const term of [...terms].filter(term => term.source.trim() && term.target.trim()).sort((a, b) => b.source.length - a.source.length)) {
    const escaped = term.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?<![a-zA-Z0-9_])${escaped}(?![a-zA-Z0-9_])`, 'gi');
    for (const match of prose.matchAll(pattern)) {
      const start = match.index!;
      const end = start + match[0].length;
      if (occupied.some(span => start < span.end && end > span.start)) continue;
      occupied.push({ start, end });
      applicable.add(term);
    }
  }
  return terms.filter(term => applicable.has(term));
}

function checkedTerms(value: unknown): GlossaryTerm[] {
  if (!Array.isArray(value)) throw new Error('术语 JSON 应包含 terms 数组，每条需要 source 和 target。');
  return value.map((item: unknown, index) => {
    if (!item || typeof item !== 'object' || !('source' in item) || !('target' in item)
      || typeof item.source !== 'string' || typeof item.target !== 'string'
      || !item.source.trim() || !item.target.trim()) {
      throw new Error(`术语表第 ${index + 1} 条需要非空的 source 和 target 字符串。`);
    }
    return { source: item.source.trim(), target: item.target.trim() };
  });
}

/** Import either the existing “source = target” / “source → target” text or JSON. */
export function importTerms(text: string): GlossaryTerm[] {
  const content = text.replace(/^\uFEFF/, '').trim();
  if (/^[{[]/.test(content)) {
    let parsed: unknown;
    try { parsed = JSON.parse(content); } catch { throw new Error('术语 JSON 格式不正确。'); }
    return checkedTerms(Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && 'terms' in parsed ? parsed.terms : undefined);
  }
  return text.split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    const separator = line.search(/[=→]/);
    if (separator < 1 || !line.slice(0, separator).trim() || !line.slice(separator + 1).trim()) {
      throw new Error(`术语表第 ${index + 1} 行请写成“原词 = 译名”。`);
    }
    return [{ source: line.slice(0, separator).trim(), target: line.slice(separator + 1).trim() }];
  });
}

export const parseTerms = importTerms;

/** Export exactly the supplied list; callers choose personal or effective terms. */
export function exportTerms(terms: GlossaryTerm[]): string {
  return JSON.stringify({ terms: checkedTerms(terms) }, null, 2);
}
