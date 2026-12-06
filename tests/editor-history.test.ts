import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorHistory, applyChanges, captureChanges, findReplace, TYPING_GAP_MS, type EntryChange, type HistoryGroup } from '../src/core/editorHistory';
import type { Entry } from '../src/core/types';

const entry = (id: string, patch: Partial<Entry> = {}): Entry => ({
  id, namespace: 'example', key: id, source: `Source ${id}`, selected: true, status: 'pending', ...patch,
});
const change = (id: string, before: Partial<Entry>, after: Partial<Entry>): EntryChange => ({ id, before, after });
const typing = (id: string, before: string | undefined, after: string): HistoryGroup => ({ label: '修改译文', typingId: id, at: 0, changes: [change(id, { manual: before }, { manual: after })] });
afterEach(() => vi.useRealTimers());

describe('记录一步操作的变化', () => {
  it('只记录确实改动的字段，未变化的条目不进入记录', () => {
    const changes = captureChanges([entry('a', { manual: '旧', status: 'done' }), entry('b')], [['a', { manual: '旧', status: 'pending' }], ['b', { selected: true }]]);
    expect(changes).toEqual([change('a', { status: 'done' }, { status: 'pending' })]);
  });

  it('忽略任务里不存在的条目，同一条目的多份改动合并后比较', () => {
    const changes = captureChanges([entry('a')], [['missing', { manual: '无' }], ['a', { manual: '甲' }], ['a', { status: 'done' }]]);
    expect(changes).toEqual([change('a', { manual: undefined, status: 'pending' }, { manual: '甲', status: 'done' })]);
  });

  it('撤销和重做只改动这一步涉及的字段，其余保持当前值', () => {
    const current = [entry('a', { manual: '新', status: 'done', selected: false, pack: '资源包' })];
    const step = [change('a', { manual: undefined, status: 'error' }, { manual: '新', status: 'done' })];
    expect(applyChanges(current, step, 'before')).toEqual([{ ...current[0], manual: undefined, status: 'error' }]);
    expect(applyChanges(current, step, 'after')).toEqual(current);
  });
});

describe('撤销与重做', () => {
  it('一次批量替换记为一步，可整体撤销再重做', () => {
    const entries = Array.from({ length: 50 }, (_, index) => entry(`key${index}`, { machine: `Diamond ${index}`, status: 'done' }));
    const hits = findReplace(entries, 'Diamond', '钻石');
    expect(hits).toHaveLength(50);
    const history = new EditorHistory();
    history.push({ label: '替换译文（50 条）', at: 0, changes: captureChanges(entries, hits.map(hit => [hit.id, { manual: hit.after }])) });
    const replaced = applyChanges(entries, history.undo()!.changes, 'before');
    expect(replaced.every(item => item.manual === undefined && item.machine === `Diamond ${item.key.slice(3)}`)).toBe(true);
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(true);
    expect(history.redoLabel).toBe('替换译文（50 条）');
    expect(applyChanges(replaced, history.redo()!.changes, 'after').every(item => item.manual === `钻石 ${item.key.slice(3)}`)).toBe(true);
    expect(history.canUndo).toBe(true);
    expect(history.undoLabel).toBe('替换译文（50 条）');
  });

  it('新操作清空重做记录，没有实际变化的操作不进入历史', () => {
    const history = new EditorHistory();
    history.push({ label: '空', at: 0, changes: [] });
    expect(history.canUndo).toBe(false);
    history.push(typing('a', undefined, '甲'));
    history.undo();
    history.push({ label: '勾选', at: 0, changes: [change('b', { selected: true }, { selected: false })] });
    expect(history.canRedo).toBe(false);
    expect(history.undo()?.label).toBe('勾选');
    expect(history.undo()).toBeUndefined();
  });

  it('超过上限时移除最早的一步', () => {
    const history = new EditorHistory(2);
    for (const id of ['a', 'b', 'c']) history.push({ label: id, at: 0, changes: [change(id, { selected: true }, { selected: false })] });
    expect(history.undoLabel).toBe('c');
    history.undo(); history.undo();
    expect(history.undo()).toBeUndefined();
  });

  it('同一条目连续输入合并为一步：改前取最早，改后取最新', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const history = new EditorHistory();
    history.push(typing('a', undefined, '人'));
    vi.advanceTimersByTime(TYPING_GAP_MS - 1);
    history.push(typing('a', '人', '人工'));
    vi.advanceTimersByTime(TYPING_GAP_MS - 1);
    history.push(typing('a', '人工', '人工校对'));
    expect(history.undo()).toMatchObject({ label: '修改译文', changes: [change('a', { manual: undefined }, { manual: '人工校对' })] });
  });

  it('停顿、换条目或使用按钮后另起一步', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const history = new EditorHistory();
    history.push(typing('a', undefined, '甲'));
    vi.advanceTimersByTime(TYPING_GAP_MS + 1);
    history.push(typing('a', '甲', '甲乙'));
    history.push(typing('b', undefined, '另一条'));
    history.push({ label: '插入格式码', at: 0, changes: [change('a', { manual: '甲乙' }, { manual: '甲乙§l' })] });
    expect(history.undo()?.label).toBe('插入格式码');
    expect(history.undo()?.changes[0].id).toBe('b');
    expect(history.undo()).toMatchObject({ label: '修改译文', changes: [change('a', { manual: '甲' }, { manual: '甲乙' })] });
    expect(history.undo()).toMatchObject({ label: '修改译文', changes: [change('a', { manual: undefined }, { manual: '甲' })] });
  });

  it('输入后又改回原值时这一步不再可撤销，撤销之后的新输入不并入旧记录', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const history = new EditorHistory();
    history.push(typing('a', '甲', '乙'));
    vi.advanceTimersByTime(10);
    history.push(typing('a', '乙', '甲'));
    expect(history.canUndo).toBe(false);
    expect(history.undo()).toBeUndefined();
    // 栈顶仍是同一条目的输入、重做记录未清空时，新输入另起一步并清空重做，不并入旧记录。
    history.push(typing('a', '甲', '乙'));
    history.push({ label: '插入格式码', at: 0, changes: [change('a', { manual: '乙' }, { manual: '乙§l' })] });
    history.push(typing('a', '乙§l', '乙§l丙'));
    history.undo(); history.undo();
    expect(history.undo()?.label).toBe('修改译文');
    history.redo();
    expect(history.canRedo).toBe(true);
    history.push(typing('a', '乙§l丙', '乙§l丙丁'));
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toMatchObject({ changes: [change('a', { manual: '乙§l丙' }, { manual: '乙§l丙丁' })] });
    expect(history.undo()).toMatchObject({ changes: [change('a', { manual: '甲' }, { manual: '乙' })] });
    expect(history.undo()).toBeUndefined();
  });
});

describe('查找替换', () => {
  it('按字面查找和替换，不解析正则符号与 $ 写法', () => {
    const [hit] = findReplace([entry('a', { machine: 'a.c $& $1 [x]', status: 'done' })], 'a.c $& $1', '[$&]');
    expect(hit.after).toBe('[$&] [x]');
    expect(hit.count).toBe(1);
  });

  it('默认不区分大小写，可切换为区分', () => {
    const entries = [entry('a', { machine: 'Diamond and diamond', status: 'done' })];
    expect(findReplace(entries, 'DIAMOND', '钻石')[0]).toMatchObject({ after: '钻石 and 钻石', count: 2, parts: [
      { before: '', after: '', changed: false }, { before: 'Diamond', after: '钻石', changed: true },
      { before: ' and ', after: ' and ', changed: false }, { before: 'diamond', after: '钻石', changed: true },
      { before: '', after: '', changed: false },
    ] });
    expect(findReplace(entries, 'Diamond', '钻石', { caseSensitive: true })).toMatchObject([{ after: '钻石 and diamond', count: 1 }]);
  });

  it('替换为留空时删除查找到的文字', () => {
    expect(findReplace([entry('a', { manual: 'x-y-x', status: 'done' })], '-y-', '')[0].after).toBe('xx');
  });

  it('只处理当前生效的译文：没有译文或查找内容为空时不产生结果', () => {
    expect(findReplace([entry('a'), entry('b', { machine: '', status: 'done' })], 'a', 'b')).toEqual([]);
    expect(findReplace([entry('a', { manual: 'abc', status: 'done' })], '', 'x')).toEqual([]);
  });

  it('人工译文优先于机器译文作为被替换的内容', () => {
    const [hit] = findReplace([entry('a', { manual: '人工 Iron', machine: '机翻 Iron', status: 'done' })], 'Iron', '铁');
    expect(hit.before).toBe('人工 Iron');
    expect(hit.after).toBe('人工 铁');
  });
});
