import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BatchFormatError, INDEX_DEFAULT, batchRequestBody, estimateCost,
  partitionTranslationEntries, requestBody, translateBatch, translateOne,
} from '../src/services/translation';
import type { Entry, ServiceConfig } from '../src/core/types';
import { PROTECTION_PROMPT } from '../src/services/protection';

const config: ServiceConfig = {
  ...INDEX_DEFAULT, preset: 'custom', model: 'test-model', baseUrl: 'https://service.example/v1',
  apiKey: 'test-key', concurrency: 3, batchSize: 20,
};
const item = (id: string, source = 'Hello'): Pick<Entry, 'id' | 'namespace' | 'key' | 'source'> => ({
  id, namespace: 'example', key: `item.${id}`, source,
});
const signal = () => new AbortController().signal;
const response = (content: unknown, finishReason = 'stop') => new Response(JSON.stringify({
  choices: [{ finish_reason: finishReason, message: { content } }],
}), { status: 200 });
const rows = [{ id: 'example:item.one', translation: '你好' }, { id: 'other:item.one', translation: '再见' }];
const items = [item(rows[0].id), item(rows[1].id, 'Goodbye')];

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('批量分组', () => {
  it.each([20, 35, 50])('短句按配置每批最多 %s 条，保留原对象和顺序', batchSize => {
    const entries = Array.from({ length: 107 }, (_, index) => item(String(index)));
    const batches = partitionTranslationEntries(entries, { ...config, batchSize });
    expect(batches.map(batch => batch.length)).toEqual([
      ...Array(Math.floor(entries.length / batchSize)).fill(batchSize), entries.length % batchSize,
    ]);
    expect(batches.flat()).toEqual(entries);
    expect(batches[0][0]).toBe(entries[0]);
  });

  it('Index 与关闭批量始终每批一条，空输入没有批次', () => {
    expect(partitionTranslationEntries(items, { ...config, preset: 'index', batchSize: 50 })).toEqual(items.map(value => [value]));
    expect(partitionTranslationEntries(items, { ...config, batchSize: 1 })).toEqual(items.map(value => [value]));
    expect(partitionTranslationEntries([], config)).toEqual([]);
  });

  it('500字符仍是短句；超过500或换行是长文，连续长文最多5条且不混短句', () => {
    const short = Array.from({ length: 7 }, (_, index) => item(`short-${index}`, 'a'.repeat(500)));
    const long = Array.from({ length: 7 }, (_, index) => item(`long-${index}`, index % 2 ? 'a'.repeat(501) : 'a\nb'));
    const entries = [...short, ...long, item('last')];
    const batches = partitionTranslationEntries(entries, config);
    expect(batches.map(batch => batch.length)).toEqual([7, 5, 2, 1]);
    expect(batches.flat()).toEqual(entries);
    expect(partitionTranslationEntries([item('cr', 'a\rb'), ...short], config).map(batch => batch.length)).toEqual([1, 7]);
  });

  it('Patchouli 手册内容单独成批并按长文提示保留宏和链接', () => {
    const handbook = Array.from({ length: 12 }, (_, index) => ({
      ...item(`handbook-${index}`, `Page $(br) ${index}`),
      patchouli: { path: 'assets/example/patchouli_books/guide/en_us/entries/intro.json', pointer: `/pages/${index}` },
    }));
    const mixed = [item('short'), handbook[0], { ...handbook[1], id: 'other' }];
    expect(partitionTranslationEntries(mixed, config).map(batch => batch.length)).toEqual([1, 2]);
    expect(partitionTranslationEntries(handbook, config).map(batch => batch.length)).toEqual([5, 5, 2]);
    const body = batchRequestBody(handbook.slice(0, 2), config, [], 'en_us');
    expect(body.messages[0].content).toContain('Patchouli 手册');
    expect(body.messages[0].content).toContain('$(l:…) 链接');
  });

  it('同类条目的源文总字符限制8000，单条超长保留完整且独占', () => {
    const short = Array.from({ length: 40 }, (_, index) => item(String(index), 'a'.repeat(500)));
    expect(partitionTranslationEntries(short, { ...config, batchSize: 50 }).map(batch => batch.length)).toEqual([16, 16, 8]);
    const entries = [item('one', 'a'.repeat(4000)), item('two', 'b'.repeat(4000)), item('three', 'c'.repeat(8001)), item('four', 'd'.repeat(1000))];
    expect(partitionTranslationEntries(entries, config).map(batch => batch.map(value => value.id))).toEqual([['one', 'two'], ['three'], ['four']]);
    expect(entries[2].source).toHaveLength(8001);
  });
});

describe('批量请求协议', () => {
  it('发送完整身份和各自适用的术语，保护要求不混用条目上下文', () => {
    const terms = [{ source: 'Iron Ingot', target: '铁锭' }, { source: 'Diamond', target: '钻石' }, { source: 'Furnace', target: '熔炉' }];
    const entries = [item('a:item.same', 'Iron Ingot %s'), { ...item('b:item.same', 'Diamond {player}'), namespace: 'other' }];
    const body = batchRequestBody(entries, config, terms, 'en_gb');
    expect(body).toMatchObject({ model: config.model, stream: false, temperature: config.temperature });
    expect(body.messages[0].content).toContain(PROTECTION_PROMPT);
    expect(body.messages[0].content).toContain('严格输出 JSON 数组');
    expect(body.messages[0].content).toContain('不得混用条目上下文');
    expect(JSON.parse(body.messages[1].content)).toEqual(entries.map((entry, index) => ({ ...entry, sourceLocale: 'en_gb', targetLocale: 'zh_cn', terms: [terms[index]] })));
    expect(JSON.stringify(body)).not.toContain('熔炉');
    expect(JSON.stringify(body)).not.toContain(config.apiKey);
  });

  it('响应允许乱序，按完整ID返回输入顺序；认证遵守当前服务与中转设置', async () => {
    const mock = vi.fn().mockImplementation(async () => response(JSON.stringify([...rows].reverse())));
    vi.stubGlobal('fetch', mock);
    expect(await translateBatch(items, config, [], 'en_us', signal())).toEqual(rows);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock.mock.calls[0][0]).toBe('https://service.example/v1/chat/completions');
    expect(mock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
    expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual(batchRequestBody(items, config, [], 'en_us'));
    await translateBatch(items, { ...config, relay: true, relayOwnsKey: true }, [], 'en_us', signal());
    expect(mock.mock.calls[1][1].headers.Authorization).toBeUndefined();
  });

  it.each([
    ['缺少条目', [rows[0]]],
    ['多余条目', [...rows, { id: 'extra', translation: '额外' }]],
    ['重复ID', [rows[0], rows[0]]],
    ['陌生ID', [rows[0], { id: 'item.one', translation: '再见' }]],
    ['缺少ID', [rows[0], { translation: '再见' }]],
    ['ID不是字符串', [rows[0], { id: 2, translation: '再见' }]],
    ['译文不是字符串', [rows[0], { id: rows[1].id, translation: null }]],
    ['译文是对象', [rows[0], { id: rows[1].id, translation: { text: '再见' } }]],
    ['缺少译文', [rows[0], { id: rows[1].id }]],
    ['数组内null', [rows[0], null]],
    ['不是数组', { translations: rows }],
    ['顶层null', null],
  ])('%s 整批抛出格式错误，不返回部分成功或自行重发', async (_label, value) => {
    const mock = vi.fn().mockResolvedValue(response(JSON.stringify(value)));
    vi.stubGlobal('fetch', mock);
    await expect(translateBatch(items, config, [], 'en_us', signal())).rejects.toBeInstanceOf(BatchFormatError);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['JSON损坏', '[{"id":'],
    ['输出围栏', `\`\`\`json\n${JSON.stringify(rows)}\n\`\`\``],
    ['文本解释', `结果：${JSON.stringify(rows)}`],
    ['content非字符串', rows],
  ])('%s 是格式错误', async (_label, content) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(content)));
    await expect(translateBatch(items, config, [], 'en_us', signal())).rejects.toBeInstanceOf(BatchFormatError);
  });

  it('finish_reason为length时即使JSON完整也按截断回退', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(JSON.stringify(rows), 'length')));
    await expect(translateBatch(items, config, [], 'en_us', signal())).rejects.toThrow(BatchFormatError);
  });

  it('外层响应不是JSON或缺少content也属于格式错误', async () => {
    const mock = vi.fn()
      .mockResolvedValueOnce(new Response('<html>invalid</html>'))
      .mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', mock);
    await expect(translateBatch(items, config, [], 'en_us', signal())).rejects.toBeInstanceOf(BatchFormatError);
    await expect(translateBatch(items, config, [], 'en_us', signal())).rejects.toBeInstanceOf(BatchFormatError);
  });

  it('先核对整批结构：前项有质量问题，后项非法ID仍整批格式失败', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(JSON.stringify([
      { id: items[0].id, translation: '' }, { id: 'wrong', translation: '你好' },
    ]))));
    await expect(translateBatch(items, config, [], 'en_us', signal())).rejects.toBeInstanceOf(BatchFormatError);
  });
});

describe('质量问题按项分离', () => {
  it('合格、禁翻损坏、英文残留、术语不符分别返回；批量阶段不自行修正', async () => {
    const entries = [item('ok', 'Iron Ingot'), item('broken', 'Stored: %s'), item('english', 'Hello'), item('term', 'Diamond')];
    const terms = [{ source: 'Iron Ingot', target: '铁锭' }, { source: 'Diamond', target: '钻石' }];
    const mock = vi.fn().mockResolvedValue(response(JSON.stringify([
      { id: 'term', translation: '宝石' }, { id: 'broken', translation: '已储存' },
      { id: 'ok', translation: '铁锭' }, { id: 'english', translation: 'Hello' },
    ])));
    vi.stubGlobal('fetch', mock);
    const result = await translateBatch(entries, config, terms, 'en_us', signal());
    expect(result).toEqual([
      { id: 'ok', translation: '铁锭' },
      { id: 'broken', error: expect.stringContaining('占位符') },
      { id: 'english', correction: { translation: 'Hello', issues: [expect.stringContaining('残留英文')] } },
      { id: 'term', correction: { translation: '宝石', issues: [expect.stringContaining('术语未满足')] } },
    ]);
    expect(mock).toHaveBeenCalledTimes(1);
    for (const value of result.slice(1)) expect(value.translation).toBeUndefined();
  });

  it('其他条目的英文术语目标不能豁免本条残留；单项阻断问题优先于可修正问题', async () => {
    const entries = [item('one', 'Mana'), item('two', 'Hello'), item('three', 'Diamond %s')];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(JSON.stringify([
      { id: 'one', translation: 'Mana' }, { id: 'two', translation: 'Mana' }, { id: 'three', translation: 'Diamond' },
    ]))));
    const result = await translateBatch(entries, config, [{ source: 'Mana', target: 'Mana' }], 'en_us', signal());
    expect(result[0]).toEqual({ id: 'one', translation: 'Mana' });
    expect(result[1]).toMatchObject({ id: 'two', correction: { issues: [expect.stringContaining('残留英文')] } });
    expect(result[2]).toEqual({ id: 'three', error: expect.stringContaining('占位符') });
  });

  it('空译文阻断，&样式提示不触发修正', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(JSON.stringify([
      { id: 'empty', translation: '' }, { id: 'amp', translation: '你好 &b' },
    ]))));
    expect(await translateBatch([item('empty'), item('amp', 'Hello &a')], config, [], 'en_us', signal())).toEqual([
      { id: 'empty', error: '译文为空' }, { id: 'amp', translation: '你好 &b' },
    ]);
  });
});

describe('批量交给单条的一次修正', () => {
  it.each(['index', 'custom'] as const)('%s 直接发带问题的修正请求，合格后仅请求一次', async preset => {
    const entry = item('one', 'Diamond {player}');
    const encode = (text: string) => preset === 'index' ? text : JSON.stringify({ id: entry.id, translation: text });
    const mock = vi.fn().mockResolvedValue(response(encode('钻石 {player}')));
    vi.stubGlobal('fetch', mock);
    const correction = { translation: 'Diamond {player}', issues: ['译文中残留英文：Diamond', '术语未满足'] };
    expect(await translateOne(entry, { ...config, preset }, [{ source: 'Diamond', target: '钻石' }], 'en_us', signal(), correction)).toBe('钻石 {player}');
    expect(mock).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(JSON.parse(mock.mock.calls[0][1].body));
    expect(body).toContain('【一次修正】');
    expect(body).toContain('previousTranslation');
    expect(body).toContain('译文中残留英文：Diamond');
  });

  it.each(['Diamond {player}', '钻石'])('修正后仍不合格不再重试：%s', async text => {
    const mock = vi.fn().mockResolvedValue(response(JSON.stringify({ id: 'one', translation: text })));
    vi.stubGlobal('fetch', mock);
    await expect(translateOne(item('one', 'Diamond {player}'), config, [{ source: 'Diamond', target: '钻石' }], 'en_us', signal(), {
      translation: 'Diamond {player}', issues: ['残留英文'],
    })).rejects.toThrow('一次修正后仍需处理');
    expect(mock).toHaveBeenCalledTimes(1);
  });
});

describe('服务失败与取消不触发格式回退', () => {
  it.each([[401, '认证'], [403, '访问被拒绝'], [404, '模型不存在'], [429, '429'], [503, '不可用']])('HTTP %s 保留服务错误，只请求一次', async (status, message) => {
    const mock = vi.fn().mockResolvedValue(new Response('', { status: Number(status) }));
    vi.stubGlobal('fetch', mock);
    const error = await translateBatch(items, config, [], 'en_us', signal()).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BatchFormatError);
    expect(error.message).toContain(message);
    expect(error.message).not.toContain('已暂停');
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('单条429也不声称已暂停', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })));
    const error = await translateOne(items[0], config, [], 'en_us', signal()).catch(error => error);
    expect(error.message).toContain('429');
    expect(error.message).not.toContain('已暂停');
  });

  it.each(['fetch', 'body'])('网络错误发生在 %s 时不能冒充格式错误', async stage => {
    const mock = stage === 'fetch'
      ? vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
      : vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new TypeError('Failed to fetch'); } });
    vi.stubGlobal('fetch', mock);
    const error = await translateBatch(items, config, [], 'en_us', signal()).catch(error => error);
    expect(error).not.toBeInstanceOf(BatchFormatError);
    expect(error.message).toContain('网页无法访问接口');
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('请求前已取消不会访问接口', async () => {
    const controller = new AbortController();
    controller.abort();
    const mock = vi.fn();
    vi.stubGlobal('fetch', mock);
    await expect(translateBatch(items, config, [], 'en_us', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mock).not.toHaveBeenCalled();
  });

  it('请求中取消传递到fetch，结果不是格式失败', async () => {
    const controller = new AbortController();
    const mock = vi.fn().mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    vi.stubGlobal('fetch', mock);
    const pending = translateBatch(items, config, [], 'en_us', controller.signal);
    const check = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await check;
    expect(mock.mock.calls[0][1].signal.aborted).toBe(true);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('读取响应时取消不能返回已完成的译文', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => {
      controller.abort();
      return { choices: [{ message: { content: JSON.stringify(rows) } }] };
    } }));
    await expect(translateBatch(items, config, [], 'en_us', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('60秒超时为等待错误，不是格式错误；请求收到中止信号', async () => {
    vi.useFakeTimers();
    const mock = vi.fn().mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    vi.stubGlobal('fetch', mock);
    const pending = translateBatch(items, config, [], 'en_us', signal());
    const check = expect(pending).rejects.toThrow('超过 60 秒');
    await vi.advanceTimersByTimeAsync(60000);
    await check;
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it.each(['index', 'custom'] as const)('关闭批量或Index只发送单条协议并包装结果：%s', async preset => {
    const disabled = { ...config, preset, batchSize: preset === 'index' ? 50 : 1 };
    const mock = vi.fn().mockImplementation(async (_url, options) => {
      const body = JSON.parse(options.body);
      if (preset === 'index') return response('你好');
      return response(JSON.stringify({ id: JSON.parse(body.messages[1].content).id, translation: '你好' }));
    });
    vi.stubGlobal('fetch', mock);
    expect(await translateBatch(items, disabled, [], 'en_us', signal())).toEqual(items.map(entry => ({ id: entry.id, translation: '你好' })));
    expect(mock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual(requestBody(items[0], disabled, [], 'en_us'));
  });
});

// 按ASCII/非ASCII字符分别计数，独立核对离线估算所计入的实际请求与响应外壳。
const tokens = (text: string) => {
  const ascii = text.match(/[\x00-\x7f]/g)?.length ?? 0;
  return Math.ceil(ascii / 4 + [...text.replace(/[\x00-\x7f]/g, '')].length);
};

describe('按实际分批估算用量', () => {
  it('计入每批完整请求和数组外壳，单项尾批按单对象协议估算；共享提示降低输入开销', () => {
    const entries = Array.from({ length: 41 }, (_, index) => item(`example:${index}`, 'Hello'));
    const batches = partitionTranslationEntries(entries, config);
    const estimate = estimateCost(entries, config, [], 'en_us');
    expect(estimate).toEqual({
      entries: 41, sourceCharacters: 205,
      inputTokens: batches.reduce((total, batch) => total + tokens(JSON.stringify(batch.length > 1
        ? batchRequestBody(batch, config, [], 'en_us') : requestBody(batch[0], config, [], 'en_us'))), 0),
      outputTokens: 41 * 4 + batches.reduce((total, batch) => {
        const shape = batch.map(entry => ({ id: entry.id, translation: '' }));
        return total + tokens(JSON.stringify(batch.length > 1 ? shape : shape[0]));
      }, 0),
    });
    expect(estimate.inputTokens).toBeLessThan(estimateCost(entries, { ...config, batchSize: 1 }, [], 'en_us').inputTokens);
  });

  it('长文切换与8000字符上限形成的每个批次均计入开销', () => {
    const entries = [item('one'), ...Array.from({ length: 3 }, (_, index) => item(`long-${index}`, 'a'.repeat(4000))), item('last')];
    const batches = partitionTranslationEntries(entries, config);
    expect(batches.map(batch => batch.length)).toEqual([1, 2, 1, 1]);
    expect(estimateCost(entries, config, [], 'en_us').inputTokens).toBe(batches.reduce((total, batch) => total + tokens(JSON.stringify(batch.length > 1
      ? batchRequestBody(batch, config, [], 'en_us') : requestBody(batch[0], config, [], 'en_us'))), 0));
  });

  it('开启批量时单项尾批仍发单对象协议，估算与实际请求体一致', async () => {
    const entries = [item('tail', 'Hello')];
    const mock = vi.fn().mockResolvedValue(response(JSON.stringify({ id: 'tail', translation: '你好' })));
    vi.stubGlobal('fetch', mock);
    expect(await translateBatch(entries, config, [], 'en_us', signal())).toEqual([{ id: 'tail', translation: '你好' }]);
    expect(mock).toHaveBeenCalledTimes(1);
    const body = mock.mock.calls[0][1].body;
    expect(JSON.parse(body)).toEqual(requestBody(entries[0], config, [], 'en_us'));
    expect(estimateCost(entries, config, [], 'en_us').inputTokens).toBe(tokens(body));
    expect(estimateCost(entries, config, [], 'en_us')).toEqual(estimateCost(entries, { ...config, batchSize: 1 }, [], 'en_us'));
  });

  it('Index始终保留单条估算，关闭批量的兼容接口保留对象外壳', () => {
    for (const single of [{ ...config, preset: 'index' as const }, { ...config, batchSize: 1 }]) {
      const estimate = estimateCost(items, single, [], 'en_us');
      expect(estimate.inputTokens).toBe(items.reduce((total, entry) => total + tokens(JSON.stringify(requestBody(entry, single, [], 'en_us'))), 0));
      expect(estimate.outputTokens).toBe(items.reduce((total, entry) => total + Math.ceil(entry.source.length * 0.8)
        + (single.preset === 'index' ? 0 : tokens(JSON.stringify({ id: entry.id, translation: '' }))), 0));
    }
    expect(estimateCost([], config, [], 'en_us')).toEqual({ entries: 0, sourceCharacters: 0, inputTokens: 0, outputTokens: 0 });
  });
});
