import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Entry, Project } from '../src/core/types';
import { parseDictionary, lookupDictionary, loadDictionaries, saveDictionaries } from '../src/services/dictionary';
import { TranslationMemory, type MemoryRecord, type MemoryStore } from '../src/services/memory';
import { applyReuse } from '../src/services/reuse';

const entry = (): Entry => ({
  id: 'example/item.iron', namespace: 'example', key: 'item.iron', source: 'Iron Ingot',
  selected: true, status: 'pending',
});
const project = (sourceLocale = 'en_us', targetLocale = 'zh_cn'): Project & { targetLocale: string } => ({
  schemaVersion: 1, id: 'test', name: 'Example', createdAt: '', updatedAt: '', sourceLocale, targetLocale,
  entries: [entry()], namespaces: ['example'], locales: [sourceLocale], issues: [],
  modInfo: { name: 'Example', version: '1', minecraft: '', loader: '' }, modFile: { name: 'example.jar', size: 1 },
});
function memoryStore(records: unknown = []): MemoryStore & { save: ReturnType<typeof vi.fn> } {
  return { load: () => records, save: vi.fn() };
}
const record = (patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '铁锭', kind: 'manual',
  sourceLocale: 'en_us', updatedAt: '2026-01-01T00:00:00.000Z', ...patch,
});

afterEach(() => vi.unstubAllGlobals());

describe('目标语言记忆与词典隔离', () => {
  it('为旧记忆补上 zh_cn，并且源、目标语言共同限定精确和共享索引', () => {
    const old = record();
    delete (old as Partial<MemoryRecord>).targetLocale;
    const memory = new TranslationMemory(memoryStore([
      old,
      record({ namespace: 'other', key: 'other.iron', target: 'Iron Ingot', targetLocale: 'fr_fr' }),
    ]));

    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')).toMatchObject({ target: '铁锭', targetLocale: 'zh_cn' });
    expect(memory.lookup('other', 'other.iron', 'Iron Ingot', 'en_us', 'fr_fr')).toMatchObject({ target: 'Iron Ingot', targetLocale: 'fr_fr' });
    expect(memory.lookup('different', 'key', 'Iron Ingot', 'en_us', 'de_de')).toBeUndefined();
    expect(JSON.parse(memory.export())).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: '铁锭', targetLocale: 'zh_cn' }),
      expect.objectContaining({ target: 'Iron Ingot', targetLocale: 'fr_fr' }),
    ]));
  });

  it('remember 保存目标语言；不同目标的同源记忆不会互相覆盖', () => {
    const memory = new TranslationMemory(memoryStore());
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: '铁锭', kind: 'manual' });
    memory.remember({ namespace: 'example', key: 'item.iron', source: 'Iron Ingot', target: 'lingot de fer', kind: 'manual', targetLocale: 'fr_fr' });

    expect(memory.lookup('example', 'item.iron', 'Iron Ingot')?.target).toBe('铁锭');
    expect(memory.lookup('example', 'item.iron', 'Iron Ingot', 'en_us', 'fr_fr')?.target).toBe('lingot de fer');
    expect(memory.size).toBe(2);
  });

  it('旧词典默认 en_us → zh_cn；不同源或目标语言不匹配时不复用', () => {
    const old = parseDictionary('{"by_source":{"Iron Ingot":"铁锭"}}', '旧词典');
    expect(lookupDictionary(old, 'example', 'item.iron', 'Iron Ingot')).toBe('铁锭');
    expect(lookupDictionary(old, 'example', 'item.iron', 'Iron Ingot', 'de_de', 'zh_cn')).toBeUndefined();
    expect(lookupDictionary(old, 'example', 'item.iron', 'Iron Ingot', 'en_us', 'fr_fr')).toBeUndefined();
  });

  it('JSON 词典语言绑定可解析、保存、读取，并保留在导出字段中', () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    });
    const dictionary = parseDictionary('{"sourceLocale":"en_us","targetLocale":"fr_fr","by_source":{"Iron Ingot":"lingot de fer"}}', '法语词典');
    saveDictionaries({ personal: dictionary });
    const saved = JSON.parse(vi.mocked(localStorage.setItem).mock.calls[0][1]);
    vi.mocked(localStorage.getItem).mockReturnValue(JSON.stringify(saved));

    expect(loadDictionaries().personal).toEqual(dictionary);
    expect(saved.personal).toMatchObject({ sourceLocale: 'en_us', targetLocale: 'fr_fr' });
    expect(parseDictionary(JSON.stringify({
      sourceLocale: dictionary.sourceLocale, targetLocale: dictionary.targetLocale,
      by_key: dictionary.byKey, by_source: dictionary.bySource,
    }), '导出词典')).toEqual({ ...dictionary, name: '导出词典' });
  });

  it('applyReuse 按项目源、目标语言筛选词典和记忆；未声明目标语言的项目默认 zh_cn', () => {
    const memory = new TranslationMemory(memoryStore([
      record({ target: '铁锭' }), record({ target: 'lingot de fer', targetLocale: 'fr_fr' }),
    ]));
    const chinese = parseDictionary('{"by_source":{"Iron Ingot":"铁锭词典"}}', '中文词典');
    const french = parseDictionary('{"sourceLocale":"en_us","targetLocale":"fr_fr","by_source":{"Iron Ingot":"lingot dictionnaire"}}', '法语词典');

    expect(applyReuse(project(), french, undefined, memory).entries[0]).toMatchObject({ 'personal-dict': undefined, memory: '铁锭' });
    expect(applyReuse(project('en_us', 'fr_fr'), chinese, undefined, memory).entries[0]).toMatchObject({ 'personal-dict': undefined, memory: 'lingot de fer' });
    expect(applyReuse(project('en_us', 'fr_fr'), french, undefined, memory).entries[0]).toMatchObject({ 'personal-dict': 'lingot dictionnaire', memory: 'lingot de fer' });
  });
});
