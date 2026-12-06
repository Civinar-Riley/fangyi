import type { Entry, Origin } from './types';
import { resolveValue } from './project';
import { parseCsvRows } from '../services/dictionary';

export type ProofreadType = 'lang' | 'patchouli' | 'ftbquest';
const typeOf = (entry: Entry): ProofreadType => entry.ftbQuest ? 'ftbquest' : entry.patchouli ? 'patchouli' : 'lang';
const identity = (type: string, namespace: string, key: string) => JSON.stringify([type, namespace, key]);

const escapeCell = (value: string) => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/** 校对表列为 namespace,type,key,source,translation,origin；带 BOM，便于表格软件按 UTF-8 读取。 */
export function proofreadCsv(entries: Entry[], labels: Record<Origin, string>): string {
  const lines = ['namespace,type,key,source,translation,origin'];
  for (const entry of entries) {
    const { value, origin } = resolveValue(entry);
    lines.push([entry.namespace, typeOf(entry), entry.key, entry.source, value, labels[origin]].map(escapeCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export interface ProofreadRow {
  entry: Entry;
  /** 校对表里的原文。 */
  source: string;
  translation: string;
  current: string;
  /** 文件中的数据行号，表头为第 1 行。 */
  line: number;
  /** 校对表里的原文与条目当前原文一致。 */
  sourceMatches: boolean;
}
export interface ProofreadImport {
  /** 译文有变化且原文一致，可直接导入。 */
  updates: ProofreadRow[];
  /** 译文有变化，但校对表里的原文与当前不同，需确认后导入。 */
  changedSource: ProofreadRow[];
  /** 译文与当前相同，不需要改动。 */
  unchanged: number;
  /** 译文为空的行，不覆盖已有译文。 */
  empty: number;
  /** 未导入的行及原因。 */
  skipped: { line: number; message: string }[];
}

/** 按表头名称取列，列顺序和附加列不影响；条目按命名空间、类型和翻译键对应，不按行号。 */
export function parseProofreadCsv(text: string, entries: Entry[]): ProofreadImport {
  if (/[\u0000\uFFFD]/.test(text)) throw new Error('这个 CSV 不是 UTF-8 编码，无法正确读取。请在表格软件中另存为“CSV UTF-8”后再导入。');
  const rows = parseCsvRows(text);
  const header = (rows[0] || []).map(cell => cell.trim().toLowerCase());
  const missing = ['namespace', 'key', 'source', 'translation'].filter(name => !header.includes(name));
  if (missing.length) throw new Error(`不是方译校对表：缺少 ${missing.join('、')} 列。请选择“下载 CSV 校对表”生成的文件。`);
  const column = Object.fromEntries(header.map((name, index) => [name, index]));
  const byIdentity = new Map<string, Entry>();
  for (const entry of entries) if (!entry.orphan) byIdentity.set(identity(typeOf(entry), entry.namespace, entry.key), entry);
  const result: ProofreadImport = { updates: [], changedSource: [], unchanged: 0, empty: 0, skipped: [] };
  const placed = new Map<string, { row: ProofreadRow; list?: ProofreadRow[] }>();
  const conflicted = new Set<string>();
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    const line = index + 1;
    const cell = (name: string) => row[column[name]] ?? '';
    const type = column.type === undefined ? 'lang' : cell('type').trim();
    const namespace = cell('namespace');
    const key = cell('key');
    if (!namespace || !key || !['lang', 'patchouli', 'ftbquest'].includes(type)) { result.skipped.push({ line, message: '缺少命名空间、翻译键，或类型无法识别' }); continue; }
    const entry = byIdentity.get(identity(type, namespace, key));
    if (!entry) { result.skipped.push({ line, message: `找不到条目 ${namespace} / ${key}` }); continue; }
    const translation = cell('translation');
    if (!translation.trim()) { result.empty++; continue; }
    const id = identity(type, namespace, key);
    const prior = placed.get(id);
    if (prior) {
      // 同一条目出现不同译文时无法判断该用哪个，两行都不导入。
      if (prior.row.translation !== translation && !conflicted.has(id)) {
        conflicted.add(id);
        if (prior.list) prior.list.splice(prior.list.indexOf(prior.row), 1);
        else result.unchanged--;
        result.skipped.push({ line, message: `同一条目出现不同译文：${namespace} / ${key}` });
      }
      continue;
    }
    const source = cell('source');
    const current = resolveValue(entry).value;
    const item: ProofreadRow = { entry, source, translation, current, line, sourceMatches: source === entry.source };
    if (translation === current) {
      result.unchanged++;
      placed.set(id, { row: item });
      continue;
    }
    const list = item.sourceMatches ? result.updates : result.changedSource;
    list.push(item);
    placed.set(id, { row: item, list });
  }
  return result;
}
