import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { entryId, readArchive } from '../src/core/archives';
import { createProject, resolveValue } from '../src/core/project';
import { backupProject, restoreProject } from '../src/core/storage';
import type { Entry, Project } from '../src/core/types';
import { loadDictionaries, lookupDictionary, parseCsvRows, parseDictionary, parseDictionaryCsv, saveDictionaries } from '../src/services/dictionary';
import { LocalStorageMemory, TranslationMemory, type MemoryRecord, type MemoryStore } from '../src/services/memory';
import { applyReuse } from '../src/services/reuse';

const entry = (patch: Partial<Entry> = {}): Entry => ({
  id: entryId('example', 'item.iron'), namespace: 'example', key: 'item.iron', source: 'Iron Ingot',
  selected: true, status: 'pending', ...patch,
});
const project = (entries = [entry()], sourceLocale = 'en_us'): Project => ({
  schemaVersion: 1, id: 'test', name: 'Example', createdAt: '', updatedAt: '', sourceLocale, entries,
  namespaces: ['example'], locales: [sourceLocale], issues: [], modInfo: { name: 'Example', version: '1', minecraft: '', loader: '' },
  modFile: { name: 'example.jar', size: 1 },
});
function storage() {
  const data = new Map<string, string>();
  const value = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, text: string) => { data.set(key, text); }),
  };
  vi.stubGlobal('localStorage', value);
  return { ...value, data };
}
function memoryStore(records: unknown = []): MemoryStore & { save: ReturnType<typeof vi.fn> } {
  return { load: () => records, save: vi.fn() };
}
const record = (patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '铁锭', kind: 'manual',
  sourceLocale: 'en_us', updatedAt: '2026-01-01T00:00:00.000Z', ...patch,
});
afterEach(() => vi.unstubAllGlobals());

describe('词典导入与持久保存', () => {
  it('接受裸 JSON、两种按键/按原文结构，保留原文和译文空格', () => {
    expect(parseDictionary('\uFEFF {"item.iron":"铁锭"}', '裸词典').byKey['item.iron']).toBe('铁锭');
    expect(parseDictionary('{"by_key":{"example/item.iron":"精铁锭"},"by_source":{" Iron ":" 铁 "}}', '社区')).toEqual({
      name: '社区', byKey: { 'example/item.iron': '精铁锭' }, bySource: { ' Iron ': ' 铁 ' },
    });
    expect(parseDictionary('{"byKey":{},"bySource":{"Iron Ingot":"铁锭"}}', '个人').bySource['Iron Ingot']).toBe('铁锭');
    expect(() => parseDictionary('{"bad":1}', '坏词典')).toThrow('不是字符串');
    expect(() => parseDictionary('{"by_source":[]}', '坏词典')).toThrow('必须是');
    expect(() => parseDictionary('[]', '坏词典')).toThrow('必须是对象');
    expect(() => parseDictionary('{bad', '坏词典')).toThrow('JSON');
  });

  it('按命名空间键、裸键、原文的顺序匹配，忽略原型属性', () => {
    const dictionary = parseDictionary('{"by_key":{"example/item.iron":"命名空间","item.iron":"裸键"},"by_source":{"Iron Ingot":"原文"}}', '词典');
    expect(lookupDictionary(dictionary, 'example', 'item.iron', 'Iron Ingot')).toBe('命名空间');
    expect(lookupDictionary(dictionary, 'other', 'item.iron', 'Iron Ingot')).toBe('裸键');
    expect(lookupDictionary(dictionary, 'other', 'other.key', 'Iron Ingot')).toBe('原文');
    expect(lookupDictionary(dictionary, 'other', 'toString', 'changed')).toBeUndefined();
    expect(lookupDictionary(dictionary, 'other', 'other.key', 'Iron Ingot ')).toBeUndefined();
  });

  it('CSV 正确跳过两列和三列表头，支持无表头和跨行引号', () => {
    const two = parseDictionary('\uFEFFsource,target\r\n"Iron, Ingot","铁""锭"\r\n"First\nSecond","第一\n第二"', '个人 CSV');
    expect(two.bySource).toEqual({ 'Iron, Ingot': '铁"锭', 'First\nSecond': '第一\n第二' });
    expect(two.bySource.source).toBeUndefined();
    const three = parseDictionary('key,source,target\nexample/item.iron,Iron Ingot,铁锭\n,Gold Ingot,金锭', '社区 CSV');
    expect(three.byKey).toEqual({ 'example/item.iron': '铁锭' });
    expect(three.bySource).toEqual({ 'Iron Ingot': '铁锭', 'Gold Ingot': '金锭' });
    expect(parseDictionary(' Iron , 铁 ', '无表头').bySource).toEqual({ ' Iron ': ' 铁 ' });
    expect(parseDictionaryCsv('item.iron,Iron Ingot,铁锭', '无表头').byKey['item.iron']).toBe('铁锭');
  });

  it.each([
    'source,target\nIron,铁,多列', 'key,source,target\na,Iron', 'source,target\nIron,',
    'source,target\n,铁', 'source,target\n"Iron,铁', 'source,target\nI"ron,铁',
    'source,target\n"Iron"tail,铁', 'key,target\na,铁', 'target,source\n铁,Iron',
  ])('CSV 拒绝坏列、空数据和坏引号：%s', text => {
    expect(() => parseDictionaryCsv(text, '坏 CSV')).toThrow('CSV');
  });

  it('CSV 空行可跳过，闭合的空单元格和裸回车能正确解析', () => {
    expect(parseCsvRows('\r\nsource,target\r"",铁\r')).toEqual([['source', 'target'], ['', '铁']]);
  });

  it('个人/社区词典保存、读取、清除后不残留，读写错误可见', () => {
    const local = storage();
    expect(loadDictionaries()).toEqual({});
    const dictionaries = { personal: parseDictionary('{"a":"甲"}', '个人'), community: parseDictionary('{"bySource":{"A":"乙"}}', '社区') };
    saveDictionaries(dictionaries);
    expect(loadDictionaries()).toEqual(dictionaries);
    saveDictionaries({});
    expect(loadDictionaries()).toEqual({});
    local.getItem.mockReturnValueOnce('{broken');
    expect(() => loadDictionaries()).toThrow('损坏');
    local.getItem.mockReturnValueOnce('{"personal":{"name":"坏词典","byKey":{"a":7},"bySource":{}}}');
    expect(() => loadDictionaries()).toThrow('损坏');
    local.getItem.mockImplementationOnce(() => { throw new Error('denied'); });
    expect(() => loadDictionaries()).toThrow('无法读取');
    local.setItem.mockImplementationOnce(() => { throw new Error('quota'); });
    expect(() => saveDictionaries(dictionaries)).toThrow('保存失败');
  });
});

describe('跨任务翻译记忆', () => {
  it('精确命中和跨模组原文命中，原文变化或空格差异不命中', () => {
    const memory = new TranslationMemory(memoryStore());
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '铁锭', kind: 'manual' });
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')).toMatchObject({ target: '铁锭', sourceLocale: 'en_us' });
    expect(memory.lookup('other', 'other.key', 'Iron Ingot')?.target).toBe('铁锭');
    expect(memory.lookup('example', 'item.iron', 'Pure Iron Ingot')).toBeUndefined();
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot ')).toBeUndefined();
    expect(memory.size).toBe(1);
  });

  it('精确人工胜过跨模组人工；跨模组人工胜过精确机翻', () => {
    const memory = new TranslationMemory(memoryStore([
      record({ target: '精确机翻', kind: 'machine' }),
      record({ namespace: 'other', key: 'other.key', target: '共享人工' }),
    ]));
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('共享人工');
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '精确人工', kind: 'manual' });
    memory.remember({ namespace: 'other', key: 'other.key', source: 'Iron Ingot', target: '共享机翻', kind: 'machine' });
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '后续机翻', kind: 'machine' });
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('精确人工');
    expect(JSON.parse(memory.export())).not.toEqual(expect.arrayContaining([expect.objectContaining({ target: '后续机翻' })]));
  });

  it('机翻在没有人工记忆时优先精确键；同种来源更新保留新记录', () => {
    const memory = new TranslationMemory(memoryStore([
      record({ kind: 'machine', target: '精确机翻' }),
      record({ namespace: 'other', kind: 'machine', target: '其他机翻', updatedAt: '2026-02-01' }),
      record({ namespace: 'other', kind: 'machine', target: '过期机翻', updatedAt: '2025-01-01' }),
    ]));
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('精确机翻');
    expect(memory.lookup('third', 'key', 'Iron Ingot')?.target).toBe('其他机翻');
  });

  it('源语言隔离，旧记录缺 sourceLocale 默认 en_us', () => {
    const { sourceLocale: _locale, ...legacy } = record();
    const memory = new TranslationMemory(memoryStore([legacy]));
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot', 'de_de')).toBeUndefined();
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '德语同形词', kind: 'machine', sourceLocale: 'de_de' });
    expect(memory.lookup('other', 'key', 'Iron Ingot')?.target).toBe('铁锭');
    expect(memory.lookup('other', 'key', 'Iron Ingot', 'de_de')?.target).toBe('德语同形词');
    expect(memory.size).toBe(2);
  });

  it('索引字段分隔无歧义，查询返回的记录不能改坏实例', () => {
    const memory = new TranslationMemory(memoryStore([
      record({ namespace: 'a\u0000b', key: 'c', target: '甲', kind: 'machine' }),
      record({ namespace: 'a', key: 'b\u0000c', target: '乙', kind: 'machine' }),
    ]));
    const found = memory.lookup('a\u0000b', 'c', 'Iron Ingot')!;
    found.target = '外部修改';
    expect(memory.lookup('a\u0000b', 'c', 'Iron Ingot')?.target).toBe('甲');
    expect(memory.lookup('a', 'b\u0000c', 'Iron Ingot')?.target).toBe('乙');
  });

  it('默认构造持久化，导出和重载保留记录，清空两个索引并持久化', () => {
    storage();
    const memory = new TranslationMemory();
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '铁锭', kind: 'manual' });
    expect(new TranslationMemory().size).toBe(1);
    expect(JSON.parse(memory.export())[0]).toMatchObject({ source: 'Iron Ingot', sourceLocale: 'en_us' });
    memory.clear();
    expect(memory.size).toBe(0);
    expect(memory.export()).toBe('[]');
    expect(memory.lookup('other', 'other', 'Iron Ingot')).toBeUndefined();
    expect(new TranslationMemory().size).toBe(0);
  });

  it('导出数组可整批导入恢复，只保存一次且保留原记录', () => {
    const original = new TranslationMemory(memoryStore([
      record(), record({ sourceLocale: 'de_de', target: '德语同形词' }),
    ]));
    const store = memoryStore([record({ key: 'item.gold', source: 'Gold Ingot', target: '金锭' })]);
    const restored = new TranslationMemory(store);
    expect(restored.import('\uFEFF' + original.export())).toBe(2);
    expect(restored.size).toBe(3);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(store.save).toHaveBeenCalledWith(JSON.parse(restored.export()));
    expect(restored.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('铁锭');
    expect(restored.lookup('other', 'other.key', 'Iron Ingot')?.target).toBe('铁锭');
    expect(restored.lookup('other', 'other.key', 'Iron Ingot', 'de_de')?.target).toBe('德语同形词');
    expect(restored.lookup('other', 'other.key', 'Iron Ingot', 'ru_ru')).toBeUndefined();
    expect(restored.lookup('example', 'item.gold', 'Gold Ingot')?.target).toBe('金锭');
    expect(new TranslationMemory(memoryStore(store.save.mock.calls[0][0])).export()).toBe(restored.export());
  });

  it('导入保留人工优先、同来源较新记录和旧备份的默认源语言', () => {
    const store = memoryStore([
      record({ target: '原人工' }),
      record({ key: 'item.gold', source: 'Gold Ingot', target: '旧机翻', kind: 'machine' }),
    ]);
    const memory = new TranslationMemory(store);
    const { sourceLocale: _locale, ...legacy } = record({ key: 'item.gold', source: 'Gold Ingot', target: '人工金锭' });
    const imported = [
      record({ target: '新机翻', kind: 'machine', updatedAt: '2026-02-01T00:00:00.000Z' }),
      legacy,
      record({ namespace: 'other', target: '跨模组机翻', kind: 'machine', updatedAt: '2026-02-01T00:00:00.000Z' }),
      record({ target: '过期人工', updatedAt: '2025-01-01T00:00:00.000Z' }),
      record({ key: 'item.gold', source: 'Gold Ingot', target: '后续机翻', kind: 'machine', updatedAt: '2026-02-01T00:00:00.000Z' }),
    ];
    expect(memory.import(JSON.stringify(imported))).toBe(imported.length);
    expect(memory.size).toBe(3);
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('原人工');
    expect(memory.lookup('other', 'item.iron', 'Iron Ingot')?.target).toBe('原人工');
    expect(memory.lookup('example', 'item.gold', 'Gold Ingot')).toMatchObject({ target: '人工金锭', sourceLocale: 'en_us', kind: 'manual' });
    expect(memory.lookup('example', 'item.gold', 'Gold Ingot', 'de_de')).toBeUndefined();
    expect(store.save).toHaveBeenCalledTimes(1);
  });

  it.each([
    '{bad', '{}', 'null',
    JSON.stringify([record({ key: 'added', source: 'New', target: '新增' }), null]),
    JSON.stringify([record({ target: '不可部分覆盖' }), { source: 'Bad', target: '坏记录' }]),
    JSON.stringify([record({ target: '不可部分覆盖' }), record({ kind: 'invalid' as MemoryRecord['kind'] })]),
    JSON.stringify([record({ target: '不可部分覆盖' }), record({ sourceLocale: '' })]),
    JSON.stringify([record({ target: '不可部分覆盖' }), record({ target: '' })]),
  ])('坏导入不部分修改两个索引，也不保存：%s', json => {
    const store = memoryStore([record()]);
    const memory = new TranslationMemory(store);
    const before = memory.export();
    expect(() => memory.import(json)).toThrow('翻译记忆');
    expect(memory.export()).toBe(before);
    expect(memory.size).toBe(1);
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('铁锭');
    expect(memory.lookup('other', 'key', 'Iron Ingot')?.target).toBe('铁锭');
    expect(memory.lookup('other', 'key', 'New')).toBeUndefined();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('导入保存失败抛错且保留合并内容，仍能导出并恢复', () => {
    const store = memoryStore([record({ target: '旧机翻', kind: 'machine' })]);
    const memory = new TranslationMemory(store);
    store.save.mockImplementationOnce(() => { throw new Error('存储已满'); });
    expect(() => memory.import(JSON.stringify([
      record(), record({ key: 'item.gold', source: 'Gold Ingot', target: '金锭' }),
    ]))).toThrow('存储已满');
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(memory.size).toBe(2);
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('铁锭');
    expect(memory.lookup('other', 'key', 'Gold Ingot')?.target).toBe('金锭');
    const recovered = new TranslationMemory(memoryStore());
    expect(recovered.import(memory.export())).toBe(2);
    expect(recovered.export()).toBe(memory.export());
  });

  it('导入空数组不清空现有记忆，返回零并只保存一次', () => {
    const store = memoryStore([record()]);
    const memory = new TranslationMemory(store);
    expect(memory.import('[]')).toBe(0);
    expect(memory.size).toBe(1);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('铁锭');
  });

  it('清空保存失败时保留记录、数量和两个查询索引', () => {
    const store = memoryStore([record()]);
    const memory = new TranslationMemory(store);
    const before = memory.export();
    store.save.mockImplementationOnce(() => { throw new Error('存储被禁用'); });
    expect(() => memory.clear()).toThrow('存储被禁用');
    expect(store.save).toHaveBeenCalledWith([]);
    expect(memory.size).toBe(1);
    expect(memory.export()).toBe(before);
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('铁锭');
    expect(memory.lookup('other', 'other.key', 'Iron Ingot')?.target).toBe('铁锭');
    memory.clear();
    expect(memory.size).toBe(0);
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')).toBeUndefined();
    expect(memory.lookup('other', 'other.key', 'Iron Ingot')).toBeUndefined();
  });

  it('空译文不进入全局记忆；保存失败抛出且保留本次记忆供导出', () => {
    const store = memoryStore();
    const memory = new TranslationMemory(store);
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '', kind: 'manual' });
    expect(memory.size).toBe(0);
    expect(store.save).not.toHaveBeenCalled();
    store.save.mockImplementationOnce(() => { throw new Error('存储已满'); });
    expect(() => memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '铁锭', kind: 'manual' })).toThrow('存储已满');
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('铁锭');
  });

  it('存储权限、坏 JSON、坏数组和坏条目不静默变成空记忆', () => {
    const local = storage();
    local.getItem.mockImplementationOnce(() => { throw new Error('denied'); });
    expect(() => new TranslationMemory()).toThrow('无法读取');
    local.getItem.mockReturnValueOnce('{broken');
    expect(() => new TranslationMemory()).toThrow('损坏');
    expect(() => new TranslationMemory(memoryStore({}))).toThrow('必须是数组');
    expect(() => new TranslationMemory(memoryStore([{ source: 'A', target: '甲' }]))).toThrow('缺少');
    expect(() => new TranslationMemory(memoryStore([record({ sourceLocale: '' })]))).toThrow('源语言');
    local.setItem.mockImplementationOnce(() => { throw new Error('quota'); });
    expect(() => new LocalStorageMemory().save([])).toThrow('保存失败');
  });
});

describe('统一复用与任务恢复', () => {
  const personal = parseDictionary('{"by_source":{"Iron Ingot":"个人铁锭"}}', '个人矿物词典');
  const community = parseDictionary('{"by_source":{"Iron Ingot":"社区铁锭"}}', '社区矿物词典');

  it('严格遵循全部来源顺序，人工空字符串是显式清空', () => {
    const item = entry({ manual: '', preferred: 'machine', pack: '包', mod: '模组', 'personal-dict': '个人', 'community-dict': '社区', memory: '记忆', machine: '机翻', personalDictName: '个人词典', communityDictName: '社区词典' });
    expect(resolveValue(item)).toEqual({ value: '', origin: 'manual' });
    delete item.manual;
    expect(resolveValue(item)).toEqual({ value: '机翻', origin: 'machine' });
    delete item.preferred;
    expect(resolveValue(item).origin).toBe('pack'); delete item.pack;
    expect(resolveValue(item).origin).toBe('mod'); delete item.mod;
    expect(resolveValue(item)).toEqual({ value: '个人', origin: 'personal-dict', dictName: '个人词典' }); delete item['personal-dict'];
    expect(resolveValue(item)).toEqual({ value: '社区', origin: 'community-dict', dictName: '社区词典' }); delete item['community-dict'];
    expect(resolveValue(item).origin).toBe('memory'); delete item.memory;
    expect(resolveValue(item).origin).toBe('machine'); delete item.machine;
    expect(resolveValue(item)).toEqual({ value: '', origin: 'missing' });
  });

  it('applyReuse 填全候选并保留人工/显式来源，跨模组原文直接补缺', () => {
    const memory = new TranslationMemory(memoryStore([record()]));
    const original = project([entry({ manual: '人工', preferred: 'machine', machine: '机翻' }), entry({ namespace: 'other', key: 'other.key' })]);
    const reused = applyReuse(original, personal, community, memory);
    expect(reused.entries[0]).toMatchObject({ manual: '人工', preferred: 'machine', machine: '机翻', 'personal-dict': '个人铁锭', personalDictName: '个人矿物词典', 'community-dict': '社区铁锭', communityDictName: '社区矿物词典', memory: '铁锭', memoryKind: 'manual', status: 'done' });
    expect(resolveValue(reused.entries[0]).origin).toBe('manual');
    expect(resolveValue(reused.entries[1]).origin).toBe('personal-dict');
    expect(original.entries[0]['personal-dict']).toBeUndefined();
  });

  it('词典切换、撤除和记忆清空移除自动值与来源名，保留人工及机翻', () => {
    const memory = new TranslationMemory(memoryStore([record()]));
    const reused = applyReuse(project([entry(), entry({ manual: '' }), entry({ machine: '机翻', preferred: 'machine' })]), personal, community, memory);
    const switched = applyReuse(reused, undefined, community, memory);
    expect(resolveValue(switched.entries[0]).origin).toBe('community-dict');
    expect(switched.entries[0].personalDictName).toBeUndefined();
    memory.clear();
    const cleared = applyReuse(switched);
    expect(cleared.entries[0]).toMatchObject({ status: 'pending' });
    expect(resolveValue(cleared.entries[0]).origin).toBe('missing');
    expect(cleared.entries[0].memoryKind).toBeUndefined();
    expect(cleared.entries[0].communityDictName).toBeUndefined();
    expect(resolveValue(cleared.entries[1])).toEqual({ value: '', origin: 'manual' });
    expect(resolveValue(cleared.entries[2])).toEqual({ value: '机翻', origin: 'machine' });
  });

  it('applyReuse 使用项目源语言，保留运行状态，词典补齐失败缺项后解除旧错误', () => {
    const memory = new TranslationMemory(memoryStore([record()]));
    expect(resolveValue(applyReuse(project([entry()], 'de_de'), undefined, undefined, memory).entries[0]).origin).toBe('missing');
    const reused = applyReuse(project([entry({ status: 'running' }), entry({ status: 'error', error: '旧错误' })]), personal);
    expect(reused.entries[0].status).toBe('running');
    expect(reused.entries[1]).toMatchObject({ status: 'done', error: undefined, 'personal-dict': '个人铁锭' });
  });

  it('记忆补齐失败缺项后解除错误，仍未命中的失败项保持原状', () => {
    const failed = project([entry({ status: 'error', error: '请求失败' })]);
    expect(applyReuse(failed).entries[0]).toMatchObject({ status: 'error', error: '请求失败' });
    const memory = new TranslationMemory(memoryStore([record()]));
    expect(applyReuse(failed, undefined, undefined, memory).entries[0]).toMatchObject({ status: 'done', error: undefined, memory: '铁锭' });
  });

  it.each([
    { manual: '人工译文' }, { pack: '资源包译文' }, { mod: '模组译文' },
    { machine: '已有机翻' }, { 'personal-dict': '个人铁锭' },
    { 'community-dict': '社区铁锭' }, { memory: '铁锭', memoryKind: 'manual' as const },
  ])('重译已有译文失败后，多次复用刷新仍保留错误：%o', candidate => {
    const memory = new TranslationMemory(memoryStore([record()]));
    const failed = project([entry({ ...candidate, status: 'error', error: '重译请求失败' })]);
    const reused = applyReuse(applyReuse(failed, personal, community, memory), personal, community, memory);
    expect(reused.entries[0]).toMatchObject({ status: 'error', error: '重译请求失败' });
    expect(resolveValue(reused.entries[0]).origin).not.toBe('missing');
    const removed = applyReuse(reused);
    expect(removed.entries[0]).toMatchObject({ status: 'error', error: '重译请求失败' });
  });

  it('旧版本条目不查询或保留自动复用候选，仍保留原有翻译与导出选择', () => {
    const memory = new TranslationMemory(memoryStore([record()]));
    const lookup = vi.spyOn(memory, 'lookup');
    const previous = project([
      entry({ orphan: true, selected: true }),
      entry({ orphan: true, selected: false, status: 'done', 'personal-dict': '过期个人', 'community-dict': '过期社区', memory: '过期记忆', personalDictName: '旧个人', communityDictName: '旧社区', memoryKind: 'manual' }),
      entry({ orphan: true, selected: false, status: 'done', manual: '', pack: '资源包', mod: '模组', machine: '机翻', preferred: 'machine' }),
    ]);
    const reused = applyReuse(previous, personal, community, memory);
    expect(lookup).not.toHaveBeenCalled();
    for (const item of reused.entries) {
      expect(item['personal-dict']).toBeUndefined();
      expect(item['community-dict']).toBeUndefined();
      expect(item.memory).toBeUndefined();
      expect(item.personalDictName).toBeUndefined();
      expect(item.communityDictName).toBeUndefined();
      expect(item.memoryKind).toBeUndefined();
    }
    expect(resolveValue(reused.entries[0]).origin).toBe('missing');
    expect(resolveValue(reused.entries[1]).origin).toBe('missing');
    expect(reused.entries[0]).toMatchObject({ selected: true, orphan: true, status: 'pending' });
    expect(reused.entries[1]).toMatchObject({ selected: false, orphan: true, status: 'pending' });
    expect(reused.entries[2]).toMatchObject({ manual: '', pack: '资源包', mod: '模组', machine: '机翻', preferred: 'machine', selected: false, status: 'done' });
    expect(resolveValue(reused.entries[2])).toEqual({ value: '', origin: 'manual' });
  });

  it('备份恢复保留新增候选、名称和记忆来源，仍只保留任务白名单字段', () => {
    const memory = new TranslationMemory(memoryStore([record()]));
    const reused = applyReuse(project([entry({ manual: '', preferred: 'machine' })]), personal, community, memory);
    const restored = restoreProject(backupProject(reused));
    expect(restored.entries[0]).toEqual(reused.entries[0]);
    expect(resolveValue(restored.entries[0])).toEqual({ value: '', origin: 'manual' });
  });

  it.each([
    { files: { 'assets/example/lang/en_US.lang': 'item.iron=Iron Ingot' }, legacy: true },
    { files: { 'assets/example/lang/en_us.json': '{"item.iron":"Iron Ingot"}', 'assets/other/lang/EN_us.lang': 'item.gold=Gold Ingot' }, legacy: true },
    { files: { 'assets/example/lang/en_us.json': '{"item.iron":"Iron Ingot"}', 'assets/example/lang/de_DE.lang': 'item.iron=Eisenbarren' }, legacy: false },
  ])('新任务识别所选源语言的旧式路径并在备份中保留：%o', async ({ files, legacy }) => {
    const zip = new JSZip();
    for (const [file, text] of Object.entries(files)) zip.file(file, text!);
    const bytes = await zip.generateAsync({ type: 'arraybuffer' });
    const archive = await readArchive({ name: 'example.jar', size: bytes.byteLength, arrayBuffer: async () => bytes }, 'mod');
    const created = createProject(archive, 'en_us');
    expect(created.legacyLanguage).toBe(legacy);
    expect(restoreProject(backupProject(created)).legacyLanguage).toBe(legacy);
  });

  it('旧任务备份未声明旧式语言格式时不猜测', () => {
    expect(restoreProject(backupProject(project())).legacyLanguage).toBeUndefined();
  });

  it('createProject 仅沿用同一源语言同一原文的自动候选，原文变更后移除', async () => {
    const zip = new JSZip();
    zip.file('assets/example/lang/en_us.json', JSON.stringify({ 'item.iron': 'Iron Ingot' }));
    zip.file('assets/example/lang/de_de.json', JSON.stringify({ 'item.iron': 'Iron Ingot' }));
    const bytes = await zip.generateAsync({ type: 'arraybuffer' });
    const archive = await readArchive({ name: 'example.jar', size: bytes.byteLength, arrayBuffer: async () => bytes }, 'mod');
    const memory = new TranslationMemory(memoryStore([record()]));
    const previous = applyReuse(createProject(archive, 'en_us'), personal, community, memory);
    expect(createProject(archive, 'en_us', previous).entries[0]).toMatchObject({ 'personal-dict': '个人铁锭', memory: '铁锭' });
    expect(createProject(archive, 'de_de', previous).entries[0].memory).toBeUndefined();
    archive.languages.example.en_us['item.iron'] = 'Pure Iron Ingot';
    const updated = createProject(archive, 'en_us', previous);
    expect(updated.entries[0]['personal-dict']).toBeUndefined();
    expect(updated.entries[0].memory).toBeUndefined();
    expect(updated.entries[0].sourceChanged).toBe(true);
  });
});
