import type { Entry, GlossaryTerm } from './types';
import { resolveValue } from './project';
import { qualityReport, type QualityIssue } from './qualityChecks';
import { BUILTIN_TERMS } from '../services/glossary';
import { isChineseTarget, languageName } from './locales';
export { placeholders, formatCodes } from '../services/protection';

/** Compatibility interface used by export: suggestions never block delivery. */
export function validateText(source: string, value: string, allowFormatChange = false, targetLocale = 'zh_cn'): string[] {
  return qualityReport(source, value, [], { allowFormatChange, targetLocale }).filter(issue => issue.blocking).map(issue => issue.message);
}

export function entryQualityReport(entry: Entry, terms?: GlossaryTerm[], targetLocale = 'zh_cn'): QualityIssue[] {
  const { value, origin } = resolveValue(entry);
  const issues = qualityReport(entry.source, value, terms ?? (isChineseTarget(targetLocale) ? BUILTIN_TERMS : []), { allowFormatChange: origin === 'manual' || entry.formatEdited, targetLocale });
  if (entry.sourceChanged) issues.push({ kind: 'source-changed', blocking: true, message: `原文已变化，请复核沿用的${isChineseTarget(targetLocale) ? '中文' : languageName(targetLocale)}` });
  if (entry.status === 'error' && entry.error) issues.push({ kind: 'translation-error', blocking: true, message: entry.error });
  return issues.filter((issue, index) => issues.findIndex(other => other.blocking === issue.blocking && other.message === issue.message) === index);
}

export function validateEntry(entry: Entry, terms?: GlossaryTerm[], targetLocale = 'zh_cn'): string[] {
  return entryQualityReport(entry, terms, targetLocale).filter(issue => issue.blocking).map(issue => issue.message);
}

export function entryWarnings(entry: Entry, terms?: GlossaryTerm[], targetLocale = 'zh_cn'): string[] {
  return entryQualityReport(entry, terms, targetLocale).filter(issue => !issue.blocking).map(issue => issue.message);
}

export const COLORS = [
  ['0', '黑色', '#000000'], ['1', '深蓝', '#0000aa'], ['2', '深绿', '#00aa00'], ['3', '湖蓝', '#00aaaa'],
  ['4', '暗红', '#aa0000'], ['5', '紫色', '#aa00aa'], ['6', '金色', '#ffaa00'], ['7', '灰色', '#aaaaaa'],
  ['8', '深灰', '#555555'], ['9', '蓝色', '#5555ff'], ['a', '绿色', '#55ff55'], ['b', '天蓝', '#55ffff'],
  ['c', '红色', '#ff5555'], ['d', '粉红', '#ff55ff'], ['e', '黄色', '#ffff55'], ['f', '白色', '#ffffff'],
] as const;

export function previewSegments(value: string) {
  const parts = value.split(/(§[0-9a-fk-or])/gi);
  let style: { color?: string; fontWeight?: number; fontStyle?: string; textDecoration?: string } = {};
  return parts.flatMap((part, index) => {
    if (/^§[0-9a-fk-or]$/i.test(part)) {
      const code = part[1].toLowerCase();
      const color = COLORS.find(item => item[0] === code);
      if (color) style = { color: color[2] };
      else if (code === 'r') style = {};
      else if (code === 'l') style = { ...style, fontWeight: 700 };
      else if (code === 'o') style = { ...style, fontStyle: 'italic' };
      else if (code === 'n') style = { ...style, textDecoration: `${style.textDecoration || ''} underline`.trim() };
      else if (code === 'm') style = { ...style, textDecoration: `${style.textDecoration || ''} line-through`.trim() };
      return [];
    }
    return [{ text: part, style: { ...style }, key: index }];
  });
}
