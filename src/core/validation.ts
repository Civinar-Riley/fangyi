import type { Entry } from './types';
import { resolveValue } from './project';

export const placeholders = (value: string): string[] =>
  value.match(/%(?:\d+\$)?[-#+ 0,(<]*\d*(?:\.\d+)?(?:[tT][a-zA-Z]|[bBhHsScCdoxXeEfgGaAn%])/g) || [];
export const formatCodes = (value: string): string[] => value.match(/§[0-9a-fk-or]/gi)?.map(code => code.toLowerCase()) || [];
const sameItems = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function validateText(source: string, value: string, allowFormatChange = false): string[] {
  const problems: string[] = [];
  if (source.trim() && !value.trim()) return ['译文为空'];
  if (!sameItems(placeholders(source), placeholders(value))) problems.push('变量占位符与原文不一致，请保留 %s、%1$s 等完整写法');
  if (!allowFormatChange && JSON.stringify(formatCodes(source)) !== JSON.stringify(formatCodes(value))) problems.push('原文的颜色或样式码发生变化，请保留 § 格式码及顺序');
  if (/§(?:[^0-9a-fk-or]|$)/i.test(value)) problems.push('包含无效的 § 格式码，首版仅支持传统颜色和样式');
  return problems;
}

export function validateEntry(entry: Entry): string[] {
  const { value, origin } = resolveValue(entry);
  const problems = validateText(entry.source, value, origin === 'manual' || entry.formatEdited);
  if (entry.sourceChanged) problems.push('原文已变化，请复核沿用的中文');
  if (entry.status === 'error' && entry.error) problems.push(entry.error);
  return [...new Set(problems)];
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
