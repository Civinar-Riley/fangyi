import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Entry, ServiceConfig } from '../src/core/types';
import { INDEX_DEFAULT, PROVIDER_PRESETS, createProviderConfig, endpoint, localProviderHint, probeProvider, providerName } from '../src/services/providers';
import { estimateCost, requestBody, translateOne } from '../src/services/translation';
import { loadConfig, saveConfig } from '../src/services/settings';

const item: Entry = { id: 'one', key: 'item.one', namespace: 'example', source: 'Diamond %s', selected: true, status: 'pending' };
const signal = () => new AbortController().signal;
const configFor = (id: ServiceConfig['preset']): ServiceConfig => ({ ...createProviderConfig(id), model: 'installed-model' });
const chat = (content: unknown = '好', finish_reason = 'stop') => new Response(JSON.stringify({ choices: [{ finish_reason, message: { content } }] }));
const compatibleIds = PROVIDER_PRESETS.filter(preset => preset.id !== 'index').map(preset => preset.id);

function storage() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  return values;
}

// 不依赖存储键名，保留原有格式并模拟旧设置或用户修改地址。
function editSaved(values: Map<string, string>, patch: Record<string, unknown>) {
  for (const [key, value] of values) {
    const saved = JSON.parse(value);
    if ('preset' in saved || 'baseUrl' in saved) values.set(key, JSON.stringify({ ...saved, ...patch }));
  }
}

function abortableFetch() {
  const mock = vi.fn((_url: unknown, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  }));
  vi.stubGlobal('fetch', mock);
  return mock;
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('服务预设与设置', () => {
  it('提供全部官方地址和模型，本地模型不代填', () => {
    expect(PROVIDER_PRESETS.map(preset => preset.id)).toEqual(['index', 'custom', 'deepseek', 'openai', 'gemini', 'ollama', 'llamacpp']);
    expect(createProviderConfig('index')).toEqual(INDEX_DEFAULT);
    for (const [id, baseUrl, model] of [
      ['deepseek', 'https://api.deepseek.com', 'deepseek-chat'],
      ['openai', 'https://api.openai.com/v1', 'gpt-4o-mini'],
      ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash'],
      ['ollama', 'http://localhost:11434/v1', ''],
      ['llamacpp', 'http://localhost:8080/v1', ''],
    ] as const) expect(createProviderConfig(id)).toMatchObject({ baseUrl, model });
    expect(createProviderConfig('custom')).toMatchObject({ baseUrl: '', model: '' });
    expect(PROVIDER_PRESETS.filter(preset => preset.local).every(preset => !preset.keyRequired)).toBe(true);
  });

  it.each(PROVIDER_PRESETS.map(preset => preset.id))('切到 %s 及再次选用时密钥、记住和中转标记全部清空', id => {
    const previous = createProviderConfig(id);
    Object.assign(previous, { apiKey: 'private-key', rememberKey: true, relay: true, relayOwnsKey: true });
    const switched = createProviderConfig(id);
    expect(switched).toMatchObject({ preset: id, apiKey: '', rememberKey: false, relay: false, relayOwnsKey: false });
    expect(providerName(switched)).toBe(PROVIDER_PRESETS.find(preset => preset.id === id)!.name);
    expect(INDEX_DEFAULT.apiKey).toBe('');
  });

  it.each(PROVIDER_PRESETS.map(preset => preset.id))('%s 配置保存加载往返，不主动保存密钥', id => {
    const values = storage();
    const config = { ...configFor(id), baseUrl: id === 'custom' ? 'https://custom.example/v1' : createProviderConfig(id).baseUrl, apiKey: 'private-key', temperature: 0.7, relay: true };
    saveConfig(config);
    expect(loadConfig()).toEqual({ ...config, apiKey: '' });
    expect([...values.values()].join('')).not.toContain('private-key');
    saveConfig({ ...config, rememberKey: true });
    expect(loadConfig()).toEqual({ ...config, rememberKey: true });
  });

  it('密钥只恢复给同一个 endpoint，改地址后不沿用', () => {
    const values = storage();
    const config = { ...configFor('openai'), apiKey: 'private-key', rememberKey: true };
    saveConfig(config);
    editSaved(values, { baseUrl: `${config.baseUrl}/chat/completions/` });
    expect(loadConfig().apiKey).toBe('private-key');
    editSaved(values, { baseUrl: 'https://other.example/v1' });
    expect(loadConfig()).toMatchObject({ preset: 'openai', apiKey: '', rememberKey: false });
  });

  it('中转保管密钥时不保存也不恢复上游密钥', () => {
    const values = storage();
    const config = { ...configFor('deepseek'), apiKey: 'private-key', rememberKey: true, relay: true };
    saveConfig(config);
    editSaved(values, { relayOwnsKey: true });
    expect(loadConfig()).toMatchObject({ apiKey: '', rememberKey: false });
    saveConfig({ ...config, relayOwnsKey: true });
    expect([...values.values()].join('')).not.toContain('private-key');
  });

  it('兼容旧 custom、缺少 preset 和未知 preset，缺省字段按新预设补齐', () => {
    const values = storage();
    saveConfig({ ...configFor('custom'), baseUrl: 'https://legacy.example/v1' });
    expect(loadConfig()).toMatchObject({ preset: 'custom', baseUrl: 'https://legacy.example/v1' });
    editSaved(values, { preset: undefined });
    expect(loadConfig()).toMatchObject({ preset: 'index', baseUrl: 'https://legacy.example/v1' });
    editSaved(values, { preset: 'future' });
    expect(loadConfig().preset).toBe('index');
    for (const preset of PROVIDER_PRESETS) {
      editSaved(values, { preset: preset.id, baseUrl: undefined, model: undefined });
      expect(loadConfig()).toEqual(createProviderConfig(preset.id));
    }
    values.clear();
    expect(loadConfig()).toEqual(INDEX_DEFAULT);
  });
});

describe('本地访问提示与非 Index 协议', () => {
  it.each(['http://localhost:11434/v1', 'http://127.0.0.1:8080/v1', 'http://[::1]:8080/v1'])('按实际地址识别本地接口 %s', baseUrl => {
    const hint = localProviderHint({ ...configFor('custom'), baseUrl });
    for (const word of ['OLLAMA_ORIGINS', 'CORS', 'HTTP', '本地运行', '中转']) expect(hint).toContain(word);
  });

  it.each(['https://remote.example/v1', 'http://localhost.example/v1', 'invalid'])('远程或无效地址不误报本地 %s', baseUrl => {
    expect(localProviderHint({ ...configFor('ollama'), baseUrl })).toBeUndefined();
  });

  it.each(compatibleIds)('%s 使用 JSON 条目协议并验证 id，保留质量检查', async id => {
    const config = { ...configFor(id), baseUrl: 'https://service.example/v1' };
    const mock = vi.fn().mockImplementation(async () => chat('```json\n' + JSON.stringify({ id: item.id, translation: '钻石 %s' }) + '\n```'));
    vi.stubGlobal('fetch', mock);
    expect(requestBody(item, config, [], 'en_us').messages).toHaveLength(2);
    expect(await translateOne(item, config, [], 'en_us', signal())).toBe('钻石 %s');
    mock.mockResolvedValueOnce(chat(JSON.stringify({ id: 'wrong', translation: '钻石 %s' })));
    await expect(translateOne(item, config, [], 'en_us', signal())).rejects.toThrow('ID 不匹配');
    mock.mockResolvedValueOnce(chat(JSON.stringify({ id: item.id, translation: '钻石' })));
    await expect(translateOne(item, config, [], 'en_us', signal())).rejects.toThrow('占位符');
  });

  it.each(['ollama', 'llamacpp'] as const)('%s 可不带密钥翻译和探测，网络失败给具体本地提示', async id => {
    const config = configFor(id);
    const mock = vi.fn().mockResolvedValueOnce(chat(JSON.stringify({ id: item.id, translation: '钻石 %s' }))).mockResolvedValueOnce(chat());
    vi.stubGlobal('fetch', mock);
    expect(await translateOne(item, config, [], 'en_us', signal())).toBe('钻石 %s');
    await expect(probeProvider(config, signal())).resolves.toContain('连接成功');
    for (const [, options] of mock.mock.calls) expect(options.headers.Authorization).toBeUndefined();
    mock.mockRejectedValue(new TypeError('Failed to fetch with private-key'));
    await expect(translateOne(item, config, [], 'en_us', signal())).rejects.toThrow('OLLAMA_ORIGINS');
    await expect(probeProvider(config, signal())).rejects.toThrow('本地服务已启动');
  });
});

describe('连接探测', () => {
  it.each(PROVIDER_PRESETS.map(preset => preset.id))('%s 只发一条固定短请求，成功信息不回显响应内容', async id => {
    const config = { ...configFor(id), baseUrl: 'https://service.example/v1', apiKey: 'private-key' };
    const mock = vi.fn().mockResolvedValue(chat('private-key'));
    vi.stubGlobal('fetch', mock);
    const result = await probeProvider(config, signal());
    expect(result).toContain(providerName(config));
    expect(result).toContain('连接成功');
    expect(result).not.toContain('private-key');
    expect(mock).toHaveBeenCalledTimes(1);
    const [url, options] = mock.mock.calls[0];
    expect(url).toBe(endpoint(config));
    expect(options.method).toBe('POST');
    expect(options.headers.Authorization).toBe('Bearer private-key');
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ model: config.model, stream: false });
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].role).toBe('user');
    expect(body.messages[0].content.length).toBeLessThan(40);
    expect(options.body).not.toMatch(/private-key|Diamond|namespace|item.one/);
    if (id === 'index') expect(body.messages[0].content).toContain('翻译');
    else expect(body.messages[0].content).toContain('回复');
  });

  it('中转保管密钥时不发 Authorization', async () => {
    const mock = vi.fn().mockResolvedValue(chat());
    vi.stubGlobal('fetch', mock);
    await probeProvider({ ...configFor('openai'), apiKey: 'private-key', relay: true, relayOwnsKey: true }, signal());
    expect(mock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it.each([[401, '认证'], [403, '权限'], [404, '模型不存在'], [429, '限流'], [500, '不可用'], [503, '不可用'], [400, '拒绝']] as const)('HTTP %s 给操作提示且不泄露响应 body', async (status, expected) => {
    const mock = vi.fn().mockResolvedValue(new Response('private-key', { status }));
    vi.stubGlobal('fetch', mock);
    const error = await probeProvider(configFor('openai'), signal()).catch(error => error);
    expect(error.message).toContain(expected);
    expect(error.message).toContain(String(status));
    expect(error.message).not.toContain('private-key');
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['非 JSON', () => new Response('private-key'), '不是 JSON'],
    ['空 choices', () => new Response(JSON.stringify({ choices: [] })), '有效文字'],
    ['空对象', () => new Response('{}'), '有效文字'],
    ['null', () => new Response('null'), '有效文字'],
    ['空文本', () => chat('  '), '有效文字'],
    ['非文本', () => chat({ key: 'private-key' }), '有效文字'],
    ['仅思考', () => chat('<think>private-key</think>'), '有效文字'],
    ['未完成思考', () => chat('<think>private-key'), '思考内容'],
    ['截断', () => chat('private-key', 'length'), '截断'],
  ] as const)('%s 不冒充连接成功，也不回显 body', async (_name, response, expected) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response()));
    const error = await probeProvider(configFor('openai'), signal()).catch(error => error);
    expect(error.message).toContain(expected);
    expect(error.message).not.toContain('private-key');
  });

  it('远程网络错误提示跨域和中转，不回显异常中的密钥', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('private-key')));
    const error = await probeProvider(configFor('openai'), signal()).catch(error => error);
    expect(error.message).toContain('跨域');
    expect(error.message).toContain('中转');
    expect(error.message).not.toContain('private-key');
  });

  it('未填本地模型或地址无效时不发送请求', async () => {
    const mock = vi.fn();
    vi.stubGlobal('fetch', mock);
    await expect(probeProvider(createProviderConfig('ollama'), signal())).rejects.toThrow('已安装');
    await expect(probeProvider({ ...configFor('custom'), baseUrl: 'invalid' }, signal())).rejects.toThrow('接口地址');
    expect(mock).not.toHaveBeenCalled();
  });

  it('提前取消不发请求，请求中取消中止 fetch 并清理计时器', async () => {
    vi.useFakeTimers();
    const mock = abortableFetch();
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(probeProvider(configFor('openai'), cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mock).not.toHaveBeenCalled();
    const controller = new AbortController();
    const result = probeProvider(configFor('openai'), controller.signal);
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError', message: '连接测试已取消' });
    controller.abort();
    await rejected;
    expect(mock.mock.calls[0][1].signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('20秒超时会中止请求并给中文提示', async () => {
    vi.useFakeTimers();
    const mock = abortableFetch();
    const result = probeProvider(configFor('openai'), signal());
    const rejected = expect(result).rejects.toThrow('超过 20 秒');
    await vi.advanceTimersByTimeAsync(19999);
    expect(mock.mock.calls[0][1].signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(mock.mock.calls[0][1].signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('读取响应期间取消不会返回成功', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => {
      controller.abort();
      return { choices: [{ message: { content: '好' } }] };
    } }));
    await expect(probeProvider(configFor('openai'), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('离线用量粗估，不计算价格', () => {
  it('空列表为零；确定性计算条目数、字符数和 token，不访问网络也不改输入', () => {
    const mock = vi.fn();
    vi.stubGlobal('fetch', mock);
    const config = configFor('openai');
    expect(estimateCost([], config, [], 'en_us')).toEqual({ entries: 0, sourceCharacters: 0, inputTokens: 0, outputTokens: 0 });
    const entries = Object.freeze([Object.freeze({ ...item, source: 'Hello 💎' }), Object.freeze(item)]);
    const result = estimateCost(entries, config, [], 'en_us');
    expect(result).toEqual(estimateCost(entries, config, [], 'en_us'));
    expect(result).toMatchObject({ entries: 2, sourceCharacters: 7 + item.source.length });
    expect(result.inputTokens).toBeGreaterThan(result.sourceCharacters);
    expect(result.outputTokens).toBeGreaterThan(0);
    expect(mock).not.toHaveBeenCalled();
  });

  it('适用术语和上下文变长会增加输入；不适用术语、密钥和中转不影响用量', () => {
    const config = configFor('openai');
    const base = estimateCost([item], config, [], 'en_us');
    const terms = [{ source: 'Diamond', target: '钻石以及较长的术语说明'.repeat(10) }];
    expect(estimateCost([item], config, terms, 'en_us').inputTokens).toBeGreaterThan(base.inputTokens);
    expect(estimateCost([{ ...item, namespace: 'context'.repeat(40), key: 'key'.repeat(40) }], config, [], 'en_us').inputTokens).toBeGreaterThan(base.inputTokens);
    expect(estimateCost([item], config, [], 'locale'.repeat(40)).inputTokens).toBeGreaterThan(base.inputTokens);
    expect(estimateCost([item], config, [{ source: 'Unrelated', target: '无关'.repeat(20) }], 'en_us')).toEqual(base);
    expect(estimateCost([item], { ...config, apiKey: 'private-key', rememberKey: true, relay: true }, [], 'en_us')).toEqual(base);
  });

  it('两种请求协议使用各自实际序列化内容，重复条目逐条计入提示词开销', () => {
    const index = estimateCost([item], INDEX_DEFAULT, [], 'en_us');
    const compatible = estimateCost([item], configFor('openai'), [], 'en_us');
    expect(compatible.inputTokens).not.toBe(index.inputTokens);
    expect(compatible.outputTokens).toBeGreaterThan(index.outputTokens);
    expect(estimateCost([item, item], INDEX_DEFAULT, [], 'en_us')).toEqual({ entries: 2, sourceCharacters: index.sourceCharacters * 2, inputTokens: index.inputTokens * 2, outputTokens: index.outputTokens * 2 });
    expect(estimateCost([item], INDEX_DEFAULT, [{ source: 'Diamond', target: '钻石'.repeat(40) }], 'en_us').inputTokens).toBeGreaterThan(index.inputTokens);
  });
});
