import { describe, expect, it, vi } from 'vitest';
import { searchDictionary, type Dictionary } from '../src/services/dictionary';
import { TranslationMemory, type MemoryRecord, type MemoryStore } from '../src/services/memory';
import { searchReferences } from '../src/services/referenceSearch';

function memoryStore(records: unknown = []): MemoryStore & { save: ReturnType<typeof vi.fn> } {
  return { load: () => records, save: vi.fn() };
}
const record = (patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '铁锭', kind: 'manual',
  sourceLocale: 'en_us', updatedAt: '2026-01-01T00:00:00.000Z', ...patch,
});
const dictionary = (bySource: Record<string, string>, byKey: Record<string, string> = {}, patch: Partial<Dictionary> = {}): Dictionary => ({ name: 'mine.json', byKey, bySource, ...patch });

describe('翻译记忆查找、批量保存与移除', () => {
  it('按原文、译文或翻译键查找，只返回当前源、目标语言的记录', () => {
    const memory = new TranslationMemory(memoryStore([
      record({ source: 'Iron Ingot', target: '铁锭' }),
      record({ namespace: 'other', key: 'block.anvil', source: 'Heavy Block', target: '铁砧', kind: 'machine' }),
      record({ source: 'Golden Apple', target: '金苹果' }),
      record({ source: 'Iron Ingot', target: 'Eisenbarren', targetLocale: 'de_de' }),
    ]));
    expect(memory.search('ingot').map(item => item.target)).toEqual(['铁锭']);
    expect(memory.search('铁').map(item => item.target)).toEqual(['铁锭', '铁砧']);
    expect(memory.search('anvil').map(item => item.key)).toEqual(['block.anvil']);
    expect(memory.search('ingot', 'en_us', 'de_de').map(item => item.target)).toEqual(['Eisenbarren']);
    expect(memory.search('   ')).toEqual([]);
  });

  it('原文完全相同的排在前面，同原文同译文只保留人工或较新的一条', () => {
    const memory = new TranslationMemory(memoryStore([
      record({ namespace: 'a', key: 'x', source: 'Steel Ingot', target: '钢锭', kind: 'machine', updatedAt: '2026-01-02T00:00:00.000Z' }),
      record({ namespace: 'b', key: 'y', source: 'Steel Ingot', target: '钢锭', kind: 'manual', updatedAt: '2026-01-01T00:00:00.000Z' }),
      record({ namespace: 'c', key: 'z', source: 'Steel', target: '钢' }),
    ]));
    expect(memory.search('steel').map(item => [item.namespace, item.kind, item.target])).toEqual([['c', 'manual', '钢'], ['b', 'manual', '钢锭']]);
  });

  it('批量记忆只写一次存储，空译文仍跳过', () => {
    const store = memoryStore();
    const memory = new TranslationMemory(store);
    memory.rememberAll([record({ key: 'a', target: '' }), record({ key: 'b' }), record({ namespace: 'other', key: 'c', source: 'Other', kind: 'machine' })]);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(memory.size).toBe(2);
    memory.rememberAll([record({ key: 'd', target: '  ' })]);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(memory.lookup('example', 'b', 'Iron Ingot')?.kind).toBe('manual');
    expect(memory.lookup('other', 'c', 'Other')?.kind).toBe('machine');
  });

  it('移除记忆后同原文不再提示，其他原文的记录保留', () => {
    const store = memoryStore([record({ namespace: 'other', key: 'c', source: 'Other', target: '其他译文' })]);
    const memory = new TranslationMemory(store);
    memory.remember(record({ key: 'b' }));
    memory.forgetAll([{ namespace: 'example', key: 'b', source: 'Iron Ingot' }]);
    expect(memory.size).toBe(1);
    expect(memory.lookup('example', 'b', 'Iron Ingot')).toBeUndefined();
    expect(memory.lookup('anywhere', 'any', 'Iron Ingot')).toBeUndefined();
    expect(memory.lookup('other', 'c', 'Other')?.target).toBe('其他译文');
    expect(store.save).toHaveBeenCalledTimes(2);
  });

  it('移除后同原文的其他记录重新选代表：人工优先，同来源取较新', () => {
    const memory = new TranslationMemory(memoryStore([
      record({ namespace: 'a', key: 'own', source: 'Shared', target: '自己的', updatedAt: '2026-03-01T00:00:00.000Z' }),
      record({ namespace: 'b', key: 'one', source: 'Shared', target: '机翻一', kind: 'machine', updatedAt: '2026-02-01T00:00:00.000Z' }),
      record({ namespace: 'c', key: 'two', source: 'Shared', target: '人工二', updatedAt: '2026-01-01T00:00:00.000Z' }),
      record({ namespace: 'd', key: 'three', source: 'Shared', target: '机翻三', kind: 'machine', updatedAt: '2026-02-02T00:00:00.000Z' }),
    ]));
    expect(memory.lookup('anywhere', 'any', 'Shared')).toMatchObject({ namespace: 'a' });
    memory.forgetAll([{ namespace: 'a', key: 'own', source: 'Shared' }]);
    expect(memory.lookup('anywhere', 'any', 'Shared')).toMatchObject({ namespace: 'c', target: '人工二' });
    memory.forgetAll([{ namespace: 'c', key: 'two', source: 'Shared' }]);
    expect(memory.lookup('anywhere', 'any', 'Shared')).toMatchObject({ namespace: 'd', target: '机翻三' });
  });
});

describe('词典与参考查找', () => {
  const personal = dictionary({ 'Iron Ingot': '铁锭', 'Gold Ingot': '金锭' }, { 'example/item.iron': '铁矿', 'item.gold': '金矿' });

  it('按原文、译文和翻译键查找，命中当前翻译键的整句译文排在前面', () => {
    expect(searchDictionary(personal, 'ingot').map(hit => hit.source)).toEqual(['Iron Ingot', 'Gold Ingot']);
    expect(searchDictionary(personal, '金').map(hit => hit.target)).toEqual(['金锭', '金矿']);
    expect(searchDictionary(personal, 'whatever', 'en_us', 'zh_cn', { namespace: 'example', key: 'item.iron' })).toEqual([{ source: 'example/item.iron', target: '铁矿', exact: true }]);
    expect(searchDictionary(personal, '铁', 'en_us', 'zh_cn', { namespace: 'example', key: 'item.iron' })).toEqual([
      { source: 'example/item.iron', target: '铁矿', exact: true }, { source: 'Iron Ingot', target: '铁锭', exact: false },
    ]);
  });

  it('词典语言与当前任务不一致时不返回结果', () => {
    expect(searchDictionary({ ...personal, targetLocale: 'de_de' }, 'ingot')).toEqual([]);
    expect(searchDictionary(personal, 'ingot', 'ru_ru')).toEqual([]);
    expect(searchDictionary(undefined, 'ingot')).toEqual([]);
  });

  it('按来源优先级列出候选，同原文同译文只保留最靠前的来源', () => {
    const community = dictionary({ 'Iron Ingot': '铁锭', 'Golden Ingot': '金锭' });
    const memory = new TranslationMemory(memoryStore([
      record({ key: 'item.iron' }),
      record({ namespace: 'smith', key: 'block.anvil', source: 'Iron Ingot', target: '铁锭块' }),
      record({ namespace: 'smith', key: 'item.copper', source: 'Copper Ingot', target: '铜锭', kind: 'machine' }),
    ]));
    const terms = [{ source: 'Ingot', target: '锭' }, { source: 'Netherite', target: '下界合金' }];
    const options = { query: 'ingot', typed: true, namespace: 'example', key: 'item.iron', sourceLocale: 'en_us', targetLocale: 'zh_cn', current: '', personal, community, memory, terms };
    const result = searchReferences(options);
    expect(result.hits.map(hit => [hit.origin, hit.source, hit.target])).toEqual([
      ['personal-dict', 'Iron Ingot', '铁锭'], ['personal-dict', 'Gold Ingot', '金锭'], ['community-dict', 'Golden Ingot', '金锭'],
      ['memory', 'Iron Ingot', '铁锭块'], ['memory', 'Copper Ingot', '铜锭'], ['term', 'Ingot', '锭'],
    ]);
    expect(result.total).toBe(6);
    expect(result.hits.map(hit => hit.name)).toEqual(['mine.json', 'mine.json', 'mine.json', undefined, undefined, undefined]);
    expect(result.hits[3]).toMatchObject({ kind: 'manual', exact: false });
    expect(result.hits[4]).toMatchObject({ kind: 'machine' });
    expect(searchReferences({ ...options, limit: 2 })).toEqual({ hits: result.hits.slice(0, 2), total: 6 });
    expect(searchReferences({ ...options, current: '铁锭' }).hits.map(hit => hit.source)).toEqual(['Gold Ingot', 'Golden Ingot', 'Iron Ingot', 'Copper Ingot', 'Ingot']);
  });

  it('留空时按当前原文和翻译键只查词典与记忆，不重复列出适用术语', () => {
    const keyed = dictionary({}, { 'example/item.iron': '铁矿' });
    const memory = new TranslationMemory(memoryStore([record({ namespace: 'smith', key: 'block.anvil', source: 'Iron Ingot', target: '铁锭块' })]));
    const terms = [{ source: 'Iron Ingot', target: '铁锭' }, { source: 'Steel', target: '钢' }];
    const options = { query: 'Iron Ingot', typed: false, namespace: 'example', key: 'item.iron', sourceLocale: 'en_us', targetLocale: 'zh_cn', current: '', personal: dictionary({ 'Iron Ingot': '铁锭' }), memory, terms };
    expect(searchReferences(options)).toEqual({ total: 2, hits: [
      { source: 'Iron Ingot', target: '铁锭', origin: 'personal-dict', name: 'mine.json', exact: true },
      { source: 'Iron Ingot', target: '铁锭块', origin: 'memory', kind: 'manual', exact: true },
    ] });
    expect(searchReferences({ ...options, personal: keyed, memory: undefined, current: '铁矿' })).toEqual({ hits: [], total: 0 });
    expect(searchReferences({ ...options, personal: keyed, memory: undefined, current: '铁锭' }).hits)
      .toEqual([{ source: 'example/item.iron', target: '铁矿', origin: 'personal-dict', name: 'mine.json', exact: true }]);
    expect(searchReferences({ ...options, typed: true, query: '铁锭', personal: keyed, memory: undefined }).hits)
      .toEqual([{ source: 'Iron Ingot', target: '铁锭', origin: 'term', exact: false }]);
  });
});
