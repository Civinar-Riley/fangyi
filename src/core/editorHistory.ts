import type { Entry } from './types';
import { resolveValue } from './project';

/** 同一条目连续输入超过这个间隔就另记一步；换条目或使用按钮也另起一步。 */
export const TYPING_GAP_MS = 1000;

/** 一条条目在一步操作里的变化：只存被改动的字段及其改前、改后值。 */
export interface EntryChange { id: string; before: Partial<Entry>; after: Partial<Entry> }
export interface HistoryGroup { label: string; changes: EntryChange[]; typingId?: string; at: number }

type Fields = Record<string, unknown>;
const fields = (value: Partial<Entry>) => value as Fields;

/** 只保留改前、改后确实不同的字段；没有变化的条目不进入记录。 */
export function captureChanges(entries: Entry[], patches: Iterable<[id: string, patch: Partial<Entry>]>): EntryChange[] {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const merged = new Map<string, Partial<Entry>>();
  for (const [id, patch] of patches) merged.set(id, { ...merged.get(id), ...patch });
  const changes: EntryChange[] = [];
  for (const [id, patch] of merged) {
    const entry = byId.get(id);
    if (!entry) continue;
    const change: EntryChange = { id, before: {}, after: {} };
    for (const [field, after] of Object.entries(patch) as [keyof Entry, unknown][]) {
      const before = entry[field];
      if (before === after) continue;
      fields(change.before)[field] = before;
      fields(change.after)[field] = after;
    }
    if (Object.keys(fields(change.after)).length) changes.push(change);
  }
  return changes;
}

/** 去掉改前改后相同的字段；整条没有变化时移除。 */
function compact(changes: EntryChange[]): EntryChange[] {
  const result: EntryChange[] = [];
  for (const { id, before, after } of changes) {
    const kept = Object.keys(fields(after)).filter(field => fields(before)[field] !== fields(after)[field]);
    if (!kept.length) continue;
    const pick = (source: Partial<Entry>) => Object.fromEntries(kept.map(field => [field, fields(source)[field]]));
    result.push({ id, before: pick(before), after: pick(after) });
  }
  return result;
}

/** 把后续变化并进同一步：同一条目保留最早的改前值，改后值取最新。 */
function mergeInto(target: EntryChange[], changes: EntryChange[]): EntryChange[] {
  for (const change of changes) {
    const previous = target.find(item => item.id === change.id);
    if (!previous) { target.push(change); continue; }
    for (const [field, after] of Object.entries(fields(change.after))) {
      if (!(field in fields(previous.after))) fields(previous.before)[field] = fields(change.before)[field];
      fields(previous.after)[field] = after;
    }
  }
  return target;
}

/** side 取 before 时还原，取 after 时重做；这一步没有改到的字段保持当前值。 */
export function applyChanges(entries: Entry[], changes: EntryChange[], side: 'before' | 'after'): Entry[] {
  const patches = new Map(changes.map(change => [change.id, change[side]]));
  return entries.map(entry => {
    const patch = patches.get(entry.id);
    return patch ? { ...entry, ...patch } : entry;
  });
}

/** 编辑历史只属于当前页面，不写入任务备份；一步可以是单条输入，也可以是一次批量替换。 */
export class EditorHistory {
  private undoStack: HistoryGroup[] = [];
  private redoStack: HistoryGroup[] = [];

  constructor(private limit = 100) {}

  push(group: HistoryGroup): void {
    const changes = compact(group.changes);
    if (!changes.length) return;
    const now = Date.now();
    const top = this.undoStack[this.undoStack.length - 1];
    if (group.typingId && top?.typingId === group.typingId && now - top.at <= TYPING_GAP_MS && !this.redoStack.length) {
      top.changes = compact(mergeInto(top.changes, changes));
      top.at = now;
      if (!top.changes.length) this.undoStack.pop();
      return;
    }
    this.undoStack.push({ ...group, changes, at: now });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): HistoryGroup | undefined {
    const group = this.undoStack.pop();
    if (group) this.redoStack.push(group);
    return group;
  }

  redo(): HistoryGroup | undefined {
    const group = this.redoStack.pop();
    if (group) this.undoStack.push(group);
    return group;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get undoLabel() { return this.undoStack[this.undoStack.length - 1]?.label || ''; }
  get redoLabel() { return this.redoStack[this.redoStack.length - 1]?.label || ''; }
}

export interface ReplacePart { before: string; after: string; changed: boolean }
export interface ReplaceHit { id: string; namespace: string; key: string; before: string; after: string; count: number; parts: ReplacePart[] }

/** 只在当前生效的译文里做纯文本替换；替换内容按字面写入，不解析 $1、$& 等写法。 */
export function findReplace(entries: Entry[], find: string, replace: string, options: { caseSensitive?: boolean } = {}): ReplaceHit[] {
  if (!find) return [];
  const pattern = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), options.caseSensitive ? 'g' : 'gi');
  const hits: ReplaceHit[] = [];
  for (const entry of entries) {
    const value = resolveValue(entry).value;
    const parts: ReplacePart[] = [];
    let cursor = 0;
    let count = 0;
    for (const match of value.matchAll(pattern)) {
      parts.push({ before: value.slice(cursor, match.index), after: value.slice(cursor, match.index), changed: false }, { before: match[0], after: replace, changed: true });
      cursor = match.index + match[0].length;
      count++;
    }
    if (!count) continue;
    parts.push({ before: value.slice(cursor), after: value.slice(cursor), changed: false });
    hits.push({ id: entry.id, namespace: entry.namespace, key: entry.key, before: value, after: parts.map(part => part.after).join(''), count, parts });
  }
  return hits;
}
