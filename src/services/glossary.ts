import type { GlossaryTerm } from '../core/types';

// Vanilla Simplified Chinese names, kept deliberately small and editable.
export const BUILTIN_TERMS: GlossaryTerm[] = [
  { source: 'Iron Ingot', target: '铁锭' },
  { source: 'Gold Ingot', target: '金锭' },
  { source: 'Copper Ingot', target: '铜锭' },
  { source: 'Diamond', target: '钻石' },
  { source: 'Redstone', target: '红石' },
  { source: 'Netherite', target: '下界合金' },
  { source: 'Obsidian', target: '黑曜石' },
  { source: 'Crafting Table', target: '工作台' },
  { source: 'Furnace', target: '熔炉' },
  { source: 'Enchantment', target: '附魔' },
];

export function effectiveTerms(user: GlossaryTerm[]): GlossaryTerm[] {
  const map = new Map(BUILTIN_TERMS.map(term => [term.source.toLocaleLowerCase(), term]));
  for (const term of user) if (term.source.trim() && term.target.trim()) map.set(term.source.toLocaleLowerCase(), term);
  return [...map.values()];
}

export function applicableTerms(source: string, terms: GlossaryTerm[]): GlossaryTerm[] {
  return terms.filter(term => {
    const escaped = term.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![a-zA-Z])${escaped}(?![a-zA-Z])`, 'i').test(source);
  });
}

export function parseTerms(text: string): GlossaryTerm[] {
  return text.split('\n').filter(line => line.trim()).map((line, index) => {
    const separator = line.includes('=') ? line.indexOf('=') : line.indexOf('→');
    if (separator < 1 || !line.slice(separator + 1).trim()) throw new Error(`术语表第 ${index + 1} 行请写成“原词 = 译名”。`);
    return { source: line.slice(0, separator).trim(), target: line.slice(separator + 1).trim() };
  });
}
