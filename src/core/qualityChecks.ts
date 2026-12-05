import type { GlossaryTerm } from './types';
import { applicableTerms } from '../services/glossary';
import {
  ampCodes, bracePlaceholders, formatCodes, patchouliMacros, placeholders,
  protectedTokens, sameTokens, withoutProtectedText,
} from '../services/protection';

export { ampCodes, bracePlaceholders, patchouliMacros } from '../services/protection';

export interface QualityIssue {
  kind: 'empty' | 'placeholder' | 'format-code' | 'amp-code' | 'macro' | 'resource-id'
    | 'translation-key' | 'keybind' | 'url' | 'path' | 'residual-english' | 'glossary' | 'length' | 'source-changed' | 'translation-error';
  message: string;
  blocking: boolean;
}

/** Acronyms, placeholders, IDs, macros, paths, URLs and explicit glossary targets are excluded. */
export function residualEnglish(value: string, allowedTargets: string[] = []): string[] {
  let prose = withoutProtectedText(value);
  for (const target of allowedTargets.filter(Boolean)) {
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    prose = prose.replace(new RegExp(`(?<![a-zA-Z0-9_])${escaped}(?![a-zA-Z0-9_])`, 'g'), ' ');
  }
  const words = prose.match(/[A-Za-z][A-Za-z'-]{2,}/g) || [];
  return [...new Set(words.filter(word => word !== word.toUpperCase()))];
}

/** blocking governs export; only residual English and glossary issues request machine correction. */
export function qualityReport(
  source: string,
  value: string,
  terms: GlossaryTerm[] = [],
  options: { allowFormatChange?: boolean; targetLocale?: string } = {},
): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const add = (kind: QualityIssue['kind'], blocking: boolean, message: string) => issues.push({ kind, blocking, message });
  if (source.trim() && !value.trim()) return [{ kind: 'empty', blocking: true, message: '译文为空' }];
  if (!sameTokens(placeholders(source), placeholders(value))) {
    add('placeholder', true, '变量占位符与原文不一致，请保留 %s、%1$s 等完整写法');
  }
  if (!options.allowFormatChange && !sameTokens(formatCodes(source), formatCodes(value), true)) {
    add('format-code', true, '原文的颜色或样式码发生变化，请保留 § 格式码及顺序');
  }
  if (/§(?:[^0-9a-fk-or]|$)/i.test(value)) add('format-code', true, '包含无效的 § 格式码，首版仅支持传统颜色和样式');
  if (!sameTokens(bracePlaceholders(source), bracePlaceholders(value))) {
    add('placeholder', true, '花括号占位符 {…} 与原文不一致');
  }
  if (!sameTokens(ampCodes(source), ampCodes(value), true)) {
    add('amp-code', false, '& 颜色/样式码或顺序与原文不一致，请确认是有意修改');
  }
  if (!sameTokens(patchouliMacros(source), patchouliMacros(value), true)) {
    add('macro', true, 'Patchouli $(…) 宏或顺序与原文不一致，链接或排版可能失效');
  }
  for (const [kind, name] of [
    ['resource-id', '资源位置'], ['translation-key', '翻译键'], ['keybind', '键位名'], ['url', '链接'], ['path', '文件路径'],
  ] as const) {
    if (!sameTokens(protectedTokens(source, kind), protectedTokens(value, kind))) {
      add(kind, true, `${name}与原文不一致，必须原样保留且不得增删`);
    }
  }
  const applicable = applicableTerms(source, terms);
  const residual = ['zh_cn', 'zh_tw', 'zh_hk', 'ja_jp', 'ko_kr'].includes(options.targetLocale ?? 'zh_cn')
    ? residualEnglish(value, applicable.map(term => term.target)) : [];
  if (residual.length) {
    add('residual-english', false, `译文中残留英文：${residual.slice(0, 6).join('、')}${residual.length > 6 ? '…' : ''}`);
  }
  for (const term of applicable) {
    if (!value.includes(term.target)) add('glossary', false, `术语未满足：“${term.source}”应译为“${term.target}”`);
  }
  if (source.length >= 20 && value.length > source.length * 2.5) {
    add('length', false, '译文明显长于原文，界面中可能溢出');
  }
  return issues;
}
