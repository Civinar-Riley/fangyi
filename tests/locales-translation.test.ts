import { afterEach, describe, expect, it, vi } from 'vitest';
import { qualityReport } from '../src/core/qualityChecks';
import { entryWarnings } from '../src/core/validation';
import type { Entry, GlossaryTerm, ServiceConfig } from '../src/core/types';
import { TranslationQueue, type QueueCallbacks } from '../src/services/queue';
import { BUILTIN_TERMS, effectiveTerms } from '../src/services/glossary';
import { INDEX_DEFAULT, batchRequestBody, estimateCost, requestBody, translateBatch, translateOne } from '../src/services/translation';
import { loadTerms, saveTerms } from '../src/services/settings';

const config: ServiceConfig = {
  ...INDEX_DEFAULT, preset: 'custom', model: 'locale-test', baseUrl: 'https://translation.example/v1',
  batchSize: 20, concurrency: 1,
};
const item = (id: string, source = 'Hello'): Pick<Entry, 'id' | 'namespace' | 'key' | 'source'> => ({
  id, namespace: 'example', key: `item.${id}`, source,
});
const okResponse = (content: string) => new Response(JSON.stringify({
  choices: [{ finish_reason: 'stop', message: { content } }],
}), { status: 200 });
const signal = () => new AbortController().signal;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('目标语言兼容与术语', () => {
  it('旧接口默认简体中文，中文才使用内置术语；其他语言保留用户术语', () => {
    const custom: GlossaryTerm[] = [{ source: 'Unusual Mod Term', target: 'Sonderbegriff' }];
    expect(effectiveTerms([])).toEqual(BUILTIN_TERMS);
    expect(effectiveTerms(custom, 'zh_cn')).toContainEqual(custom[0]);
    expect(effectiveTerms(custom, 'de_de')).toEqual(custom);
    expect(effectiveTerms([], 'ja_jp')).toEqual([]);
  });

  it('术语存储保留 zh_cn 旧 key，并隔离其他目标语言', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const chinese = [{ source: 'Diamond', target: '钻石' }];
    const japanese = [{ source: 'Diamond', target: 'ダイヤモンド' }];
    saveTerms(chinese);
    saveTerms(japanese, 'ja_jp');
    expect(loadTerms()).toEqual(chinese);
    expect(loadTerms('zh_cn')).toEqual(chinese);
    expect(loadTerms('ja_jp')).toEqual(japanese);
    expect(values.size).toBe(2);
  });

  it('英文残留只在指定目标语言启用，简中内置术语默认不用于英语目标', () => {
    expect(qualityReport('Hello', 'Hello')).toContainEqual(expect.objectContaining({ kind: 'residual-english' }));
    expect(qualityReport('Hello', 'Hello', [], { targetLocale: 'zh_hk' })).toContainEqual(expect.objectContaining({ kind: 'residual-english' }));
    expect(qualityReport('Hello', 'Hello', [], { targetLocale: 'ja_jp' })).toContainEqual(expect.objectContaining({ kind: 'residual-english' }));
    expect(qualityReport('Hello', 'Hello', [], { targetLocale: 'ko_kr' })).toContainEqual(expect.objectContaining({ kind: 'residual-english' }));
    expect(qualityReport('Hello', 'Hello', [], { targetLocale: 'en_us' })).not.toContainEqual(expect.objectContaining({ kind: 'residual-english' }));
    expect(qualityReport('Hello', 'Hello', [], { targetLocale: 'de_de' })).not.toContainEqual(expect.objectContaining({ kind: 'residual-english' }));
    const englishTranslation: Entry = { ...item('diamond', 'Diamond'), selected: true, status: 'done', manual: 'Diamond' };
    expect(entryWarnings(englishTranslation, undefined, 'en_us')).toEqual([]);
  });
});

describe('目标语言翻译调用', () => {
  it('单条请求和一次修正都携带目标语言，并按目标语言进行质量检查', async () => {
    const current = item('single', 'Stone');
    const mock = vi.fn()
      .mockResolvedValueOnce(okResponse(JSON.stringify({ id: 'single', translation: 'Stein' })))
      .mockResolvedValueOnce(okResponse(JSON.stringify({ id: 'single', translation: 'Stein' })));
    vi.stubGlobal('fetch', mock);
    const body = requestBody(current, config, [], 'en_us', undefined, 'de_de');
    expect(body.messages[0].content).toContain('德语');
    expect(body.messages[1].content).toContain('"targetLocale":"de_de"');
    expect(await translateOne(current, config, [], 'en_us', signal(), { translation: 'Stone', issues: ['校正翻译'] }, 'de_de')).toBe('Stein');
    const request = JSON.parse(mock.mock.calls[0][1].body);
    expect(request.messages[0].content).toContain('德语');
    expect(request.messages[1].content).toContain('【一次修正】');
    expect(request.messages[1].content).toContain('"targetLocale":"de_de"');
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('批量请求、批量质量判断和离线估算保留目标语言', async () => {
    const entries = [item('one', 'Hello'), item('two', 'Goodbye')];
    const translations = entries.map(entry => ({ id: entry.id, translation: entry.id === 'one' ? 'Hallo' : 'Auf Wiedersehen' }));
    const mock = vi.fn().mockResolvedValue(okResponse(JSON.stringify(translations)));
    vi.stubGlobal('fetch', mock);
    const body = batchRequestBody(entries, config, [], 'en_us', 'de_de');
    expect(body.messages[0].content).toContain('德语');
    expect(JSON.parse(body.messages[1].content)).toEqual(entries.map(entry => ({ ...entry, sourceLocale: 'en_us', targetLocale: 'de_de', terms: [] })));
    expect(await translateBatch(entries, config, [], 'en_us', signal(), 'de_de')).toEqual(translations);
    expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual(body);
    expect(estimateCost(entries, config, [], 'en_us', 'de_de').inputTokens).toBeGreaterThan(0);
    expect(estimateCost(entries, config, [], 'en_us', 'de_de').inputTokens).toBeLessThan(estimateCost(entries, config, [], 'en_us').inputTokens);

    const legacyMock = vi.fn().mockResolvedValue(okResponse(JSON.stringify(translations)));
    vi.stubGlobal('fetch', legacyMock);
    await translateBatch(entries, config, [], 'en_us', signal());
    expect(JSON.parse(legacyMock.mock.calls[0][1].body).messages[0].content).toContain('简体中文');
  });

  it('队列把目标语言传给单条处理器，兼容第七参数', async () => {
    const callbacks: QueueCallbacks = {
      canWrite: () => true, onStart: () => {}, onSuccess: vi.fn(), onError: vi.fn(), onReset: () => {}, onState: () => {},
    };
    const translate = vi.fn(async () => 'Hallo');
    const queue = new TranslationQueue(config, [], 'en_us', callbacks, translate, undefined, 'de_de');
    queue.start([{ ...item('queued'), selected: true, status: 'pending' }]);
    await tick();
    expect(translate).toHaveBeenCalledWith(expect.objectContaining({ id: 'queued' }), config, [], 'en_us', expect.any(AbortSignal), undefined, 'de_de');
    expect(callbacks.onSuccess).toHaveBeenCalledWith(expect.objectContaining({ id: 'queued' }), 'Hallo');
  });
});
