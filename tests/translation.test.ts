import { afterEach, describe, expect, it, vi } from 'vitest';
import { INDEX_DEFAULT, endpoint, requestBody, translateOne } from '../src/services/translation';
import { TranslationQueue, type QueueCallbacks } from '../src/services/queue';
import { applicableTerms, effectiveTerms } from '../src/services/glossary';
import type { Entry, ServiceConfig } from '../src/core/types';
import { clearKey, loadConfig, saveConfig } from '../src/services/settings';

const entry = (id = 'one'): Entry => ({ id, namespace: 'example', key: `item.${id}`, source: 'Stored: %s / %s', selected: true, status: 'pending' });
const custom: ServiceConfig = { ...INDEX_DEFAULT, preset: 'custom', model: 'my-model', baseUrl: 'https://my-service.example/v1', apiKey: 'private-key', rememberKey: false };
const response = (content: string) => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }), { status: 200 });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('Index 使用官方模型和单条文本请求，不假设批量JSON返回', () => {
  const body = requestBody(entry(), INDEX_DEFAULT, [], 'en_us');
  expect(body.model).toBe('Index-Translate-35B-A3B');
  expect(body.messages).toHaveLength(1);
  expect(body.messages[0].content).toContain('【源文】');
  expect(body.messages[0].content).not.toContain('item.one');
  expect(endpoint(INDEX_DEFAULT)).toBe('https://index-translate.bilibili.com/v1/chat/completions');
  expect(() => endpoint({ ...custom, baseUrl: 'https://user:secret@example.com/v1' })).toThrow('认证信息');
  expect(() => endpoint({ ...custom, baseUrl: 'https://example.com/v1?key=secret' })).toThrow();
});

it('只发送适用术语，用户同名词条覆盖内置', () => {
  const terms = effectiveTerms([{ source: 'Iron Ingot', target: '铁块锭' }]);
  expect(applicableTerms('An Iron Ingot', terms)).toEqual([{ source: 'Iron Ingot', target: '铁块锭' }]);
  expect(applicableTerms('Diamondsomething', terms)).toEqual([]);
});

it('自定义接口验证ID、格式与占位符，认证只给当前地址', async () => {
  const mock = vi.fn().mockResolvedValue(response(JSON.stringify({ id: 'one', translation: '已储存：%s / %s' })));
  vi.stubGlobal('fetch', mock);
  expect(await translateOne(entry(), custom, [], 'en_us', new AbortController().signal)).toBe('已储存：%s / %s');
  expect(mock.mock.calls[0][0]).toBe('https://my-service.example/v1/chat/completions');
  expect(mock.mock.calls[0][1].headers.Authorization).toBe('Bearer private-key');
  expect(mock.mock.calls[0][1].body).not.toContain('private-key');
  mock.mockResolvedValueOnce(response(JSON.stringify({ id: 'wrong', translation: '已储存：%s / %s' })));
  await expect(translateOne(entry(), custom, [], 'en_us', new AbortController().signal)).rejects.toThrow('ID 不匹配');
  mock.mockResolvedValueOnce(response(JSON.stringify({ id: 'one', translation: '已储存：%s' })));
  await expect(translateOne(entry(), custom, [], 'en_us', new AbortController().signal)).rejects.toThrow('占位符');
});

it('Index 译文、格式码和术语也经过检查，失败不会冒充成功', async () => {
  const mock = vi.fn().mockResolvedValue(response('已储存：%s / %s'));
  vi.stubGlobal('fetch', mock);
  expect(await translateOne(entry(), INDEX_DEFAULT, [], 'en_us', new AbortController().signal)).toBe('已储存：%s / %s');
  expect(mock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  mock.mockResolvedValueOnce(response('颜色错误'));
  await expect(translateOne({ ...entry(), source: '§aIron Ingot§r' }, INDEX_DEFAULT, [], 'en_us', new AbortController().signal)).rejects.toThrow('颜色或样式码');
  mock.mockResolvedValueOnce(response('金属锭'));
  await expect(translateOne({ ...entry(), source: 'Iron Ingot' }, INDEX_DEFAULT, [{ source: 'Iron Ingot', target: '铁锭' }], 'en_us', new AbortController().signal)).rejects.toThrow('术语未满足');
});

it.each([[401, '认证'], [429, '限流'], [404, '模型不存在'], [503, '不可用']])('HTTP %s 显示可操作的原因，不切换服务', async (status, expected) => {
  const mock = vi.fn().mockResolvedValue(new Response('', { status: Number(status) }));
  vi.stubGlobal('fetch', mock);
  await expect(translateOne(entry(), INDEX_DEFAULT, [], 'en_us', new AbortController().signal)).rejects.toThrow(String(expected));
  expect(mock).toHaveBeenCalledTimes(1);
});

it('跨域与网络访问失败有明确说明，中转保管密钥时不发送上游认证', async () => {
  const mock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', mock);
  await expect(translateOne(entry(), { ...custom, relay: true, relayOwnsKey: true }, [], 'en_us', new AbortController().signal)).rejects.toThrow('跨域');
  expect(mock.mock.calls[0][1].headers.Authorization).toBeUndefined();
});

function callbacks() {
  return { canWrite: vi.fn(() => true), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn(), onReset: vi.fn(), onState: vi.fn() } satisfies QueueCallbacks;
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('任务队列', () => {
  it('暂停与继续保留成功项，不重复翻译已完成项', async () => {
    const cb = callbacks();
    let queue: TranslationQueue;
    const translate = vi.fn(async (item: Pick<Entry, 'id'>) => {
      if (item.id === 'one') queue.pause();
      return '已储存：%s / %s';
    });
    queue = new TranslationQueue(INDEX_DEFAULT, [], 'en_us', cb, translate);
    queue.start([entry('one'), entry('two')]);
    await tick();
    expect(cb.onState).toHaveBeenCalledWith('paused');
    expect(cb.onReset).toHaveBeenCalledTimes(1);
    translate.mockImplementation(async () => '已储存：%s / %s');
    queue.resume();
    await tick();
    expect(cb.onSuccess).toHaveBeenCalledTimes(2);
    expect(cb.onState).toHaveBeenLastCalledWith('complete');
  });

  it('取消剩余任务，成功结果不被撤销', async () => {
    const cb = callbacks();
    let queue: TranslationQueue;
    const translate = vi.fn(async () => '已储存：%s / %s');
    cb.onSuccess.mockImplementation(() => queue.cancel());
    queue = new TranslationQueue(INDEX_DEFAULT, [], 'en_us', cb, translate);
    queue.start([entry('one'), entry('two')]);
    await tick();
    expect(translate).toHaveBeenCalledTimes(1);
    expect(cb.onSuccess).toHaveBeenCalledTimes(1);
    expect(cb.onState).toHaveBeenLastCalledWith('cancelled');
  });

  it('限流后暂停，不继续发送后面的文字', async () => {
    const cb = callbacks();
    const translate = vi.fn(async () => { throw new Error('服务限流（429）'); });
    const queue = new TranslationQueue(INDEX_DEFAULT, [], 'en_us', cb, translate);
    queue.start([entry('one'), entry('two')]);
    await tick();
    expect(translate).toHaveBeenCalledTimes(1);
    expect(cb.onState).toHaveBeenLastCalledWith('paused');
    expect(cb.onError).toHaveBeenCalledWith(expect.objectContaining({ id: 'one' }), '服务限流（429）');
  });

  it('请求期间人工修改后，旧响应不能覆盖人工值', async () => {
    const cb = callbacks();
    let finish!: (value: string) => void;
    const translate = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const queue = new TranslationQueue(INDEX_DEFAULT, [], 'en_us', cb, translate);
    queue.start([entry()]);
    cb.canWrite.mockReturnValue(false);
    finish('已储存：%s / %s');
    await tick();
    expect(cb.onSuccess).not.toHaveBeenCalled();
  });

  it('请求期间人工修改后，旧请求失败不能把人工条目标为失败', async () => {
    const cb = callbacks();
    let fail!: (reason: Error) => void;
    const translate = vi.fn(() => new Promise<string>((_resolve, reject) => { fail = reject; }));
    const queue = new TranslationQueue(INDEX_DEFAULT, [], 'en_us', cb, translate);
    queue.start([entry()]);
    cb.canWrite.mockReturnValue(false);
    fail(new Error('翻译服务暂时不可用（503）'));
    await tick();
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onState).toHaveBeenLastCalledWith('complete');
  });
});

it('密钥默认不保存，主动记住可恢复并清除，不给另一个地址沿用', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  saveConfig(custom);
  expect(loadConfig().apiKey).toBe('');
  expect([...values.values()].join('')).not.toContain('private-key');
  saveConfig({ ...custom, rememberKey: true });
  expect(loadConfig().apiKey).toBe('private-key');
  clearKey();
  expect(loadConfig().apiKey).toBe('');
});
