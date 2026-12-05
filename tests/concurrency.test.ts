import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry } from '../src/core/types';

type TranslationItem = Pick<Entry, 'id' | 'key' | 'namespace' | 'source'>;
import { INDEX_DEFAULT, BatchFormatError, type BatchTranslationResult } from '../src/services/translation';
import { TranslationQueue, type QueueCallbacks } from '../src/services/queue';

const entry = (id: number): Entry => ({ id: String(id), namespace: 'example', key: `line.${id}`, source: `Sentence ${id}`, selected: true, status: 'pending' });
const entries = (count: number) => Array.from({ length: count }, (_, index) => entry(index));
const config = { ...INDEX_DEFAULT, concurrency: 3, batchSize: 1 };
const callbacks = () => ({ canWrite: vi.fn<QueueCallbacks['canWrite']>(() => true), onStart: vi.fn<QueueCallbacks['onStart']>(), onSuccess: vi.fn<QueueCallbacks['onSuccess']>(), onError: vi.fn<QueueCallbacks['onError']>(), onReset: vi.fn<QueueCallbacks['onReset']>(), onState: vi.fn<QueueCallbacks['onState']>(), onBatchFallback: vi.fn<NonNullable<QueueCallbacks['onBatchFallback']>>() }) satisfies QueueCallbacks;
const flush = () => vi.advanceTimersByTimeAsync(0);

function delayed(milliseconds: (item: TranslationItem) => number) {
  return vi.fn((item: TranslationItem, _config: unknown, _terms: unknown, _locale: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(`译文${item.id}`); }, milliseconds(item));
    const abort = () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); };
    signal.addEventListener('abort', abort, { once: true });
  }));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('并发调度与限流', () => {
  it('100条模拟翻译并发4比串行快，且不超过配置的请求数', async () => {
    async function measure(concurrency: number) {
      const cb = callbacks();
      let active = 0, peak = 0, elapsed = 0;
      const start = Date.now();
      const work = vi.fn(async () => {
        active++; peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 100));
        active--; return '译文';
      });
      cb.onState.mockImplementation(state => { if (state === 'complete') elapsed = Date.now() - start; });
      new TranslationQueue({ ...config, concurrency }, [], 'en_us', cb, work).start(entries(100));
      await vi.runAllTimersAsync();
      expect(cb.onSuccess).toHaveBeenCalledTimes(100);
      expect(cb.onState).toHaveBeenLastCalledWith('complete');
      return { peak, elapsed };
    }
    expect(await measure(1)).toEqual({ peak: 1, elapsed: 10000 });
    expect(await measure(4)).toEqual({ peak: 4, elapsed: 2500 });
  });

  it('并发数最多8，重复start不替换正在执行的队列', async () => {
    const cb = callbacks();
    const work = delayed(() => 100);
    const queue = new TranslationQueue({ ...config, concurrency: 99 }, [], 'en_us', cb, work);
    queue.start(entries(12)); queue.start([entry(99)]);
    expect(work).toHaveBeenCalledTimes(8);
    await vi.runAllTimersAsync();
    expect(work).toHaveBeenCalledTimes(12);
    expect(cb.onSuccess).toHaveBeenCalledTimes(12);
  });

  it('暂停会取消全部在途请求，快速继续不重复成功项', async () => {
    const cb = callbacks();
    const work = delayed(item => item.id === '0' ? 10 : 100);
    const queue = new TranslationQueue(config, [], 'en_us', cb, work);
    queue.start(entries(5));
    await vi.advanceTimersByTimeAsync(10);
    expect(cb.onSuccess).toHaveBeenCalledTimes(1);
    queue.pause(); queue.resume();
    await vi.runAllTimersAsync();
    expect(cb.onSuccess).toHaveBeenCalledTimes(5);
    expect(new Set(cb.onSuccess.mock.calls.map(call => call[0].id)).size).toBe(5);
    expect(work.mock.calls.filter(call => call[0].id === '0')).toHaveLength(1);
    expect(cb.onReset).toHaveBeenCalledTimes(3);
    expect(cb.onState).toHaveBeenLastCalledWith('complete');
  });

  it('取消保留成功项，清空剩余条目且不留下计时请求', async () => {
    const cb = callbacks();
    const work = delayed(item => item.id === '0' ? 10 : 100);
    const queue = new TranslationQueue(config, [], 'en_us', cb, work);
    queue.start(entries(8));
    await vi.advanceTimersByTimeAsync(10);
    queue.cancel();
    await vi.runAllTimersAsync();
    expect(cb.onSuccess).toHaveBeenCalledTimes(1);
    expect(work).toHaveBeenCalledTimes(4);
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onState).toHaveBeenLastCalledWith('cancelled');
  });

  it('一个通道429后全部等待15秒，限流项和被取消项自动重试', async () => {
    const cb = callbacks();
    let limited = true;
    const wait = delayed(() => 100);
    const work = vi.fn((...args: Parameters<typeof wait>) => {
      if (limited) { limited = false; return Promise.reject(new Error('服务限流（429）')); }
      return wait(...args);
    });
    const queue = new TranslationQueue(config, [], 'en_us', cb, work);
    queue.start(entries(6));
    await flush();
    expect(work).toHaveBeenCalledTimes(3);
    expect(cb.onState).toHaveBeenLastCalledWith('cooldown', Date.now() + 15000);
    expect(cb.onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(14999);
    expect(work).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(6);
    await vi.runAllTimersAsync();
    expect(cb.onSuccess).toHaveBeenCalledTimes(6);
    expect(cb.onState).toHaveBeenLastCalledWith('complete');
  });

  it.each(['pause', 'cancel'] as const)('冷却期间%s不会被旧计时器偷偷恢复', async action => {
    const cb = callbacks();
    const work = vi.fn().mockRejectedValueOnce(new Error('429')).mockResolvedValue('译文');
    const queue = new TranslationQueue({ ...config, concurrency: 1 }, [], 'en_us', cb, work);
    queue.start(entries(2)); await flush();
    queue[action]();
    await vi.advanceTimersByTimeAsync(20000);
    expect(work).toHaveBeenCalledTimes(1);
    expect(cb.onState).toHaveBeenLastCalledWith(action === 'pause' ? 'paused' : 'cancelled');
    if (action === 'pause') {
      queue.resume(); await flush();
      expect(cb.onSuccess).toHaveBeenCalledTimes(2);
    }
  });

  it('冷却期间暂停又继续仍需等满原来的15秒', async () => {
    const cb = callbacks();
    const work = vi.fn().mockRejectedValueOnce(new Error('429')).mockResolvedValue('译文');
    const queue = new TranslationQueue({ ...config, concurrency: 1 }, [], 'en_us', cb, work);
    queue.start(entries(1)); await flush();
    await vi.advanceTimersByTimeAsync(5000);
    queue.pause(); queue.resume();
    await vi.advanceTimersByTimeAsync(9999);
    expect(work).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(cb.onSuccess).toHaveBeenCalledTimes(1);
  });

  it('并发认证失败暂停所有通道，不再派发待处理条目', async () => {
    const cb = callbacks();
    const wait = delayed(() => 100);
    const work = vi.fn((...args: Parameters<typeof wait>) => args[0].id === '0' ? Promise.reject(new Error('认证或访问被拒绝')) : wait(...args));
    const queue = new TranslationQueue(config, [], 'en_us', cb, work);
    queue.start(entries(10)); await flush();
    expect(work).toHaveBeenCalledTimes(3);
    expect(cb.onError).toHaveBeenCalledTimes(1);
    expect(cb.onReset).toHaveBeenCalledTimes(2);
    expect(cb.onState).toHaveBeenLastCalledWith('paused');
    await vi.advanceTimersByTimeAsync(20000);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('晚到的成功和错误都不覆盖人工修改，并跳过尚未发送的人工条目', async () => {
    const cb = callbacks();
    const changed = new Set<string>();
    cb.canWrite.mockImplementation(item => !changed.has(item.id));
    const work = delayed(() => 100);
    const queue = new TranslationQueue({ ...config, concurrency: 2 }, [], 'en_us', cb, work);
    queue.start(entries(4));
    changed.add('0'); changed.add('2');
    await vi.runAllTimersAsync();
    expect(work.mock.calls.map(call => call[0].id)).toEqual(['0', '1', '3']);
    expect(cb.onSuccess.mock.calls.map(call => call[0].id)).toEqual(['1', '3']);
  });
});

describe('批量队列', () => {
  const batchConfig = { ...config, preset: 'custom' as const, batchSize: 20, concurrency: 2 };
  const batchResults = (items: readonly TranslationItem[]): BatchTranslationResult[] => items.map(item => ({ id: item.id, translation: `译文${item.id}` }));

  it('批量回复按ID写入，乱序不能串条目', async () => {
    const cb = callbacks();
    const single = vi.fn();
    const batch = vi.fn(async (items: readonly TranslationItem[]) => batchResults(items).reverse());
    new TranslationQueue(batchConfig, [], 'en_us', cb, single, batch).start(entries(40));
    await flush();
    expect(batch).toHaveBeenCalledTimes(2);
    expect(single).not.toHaveBeenCalled();
    expect(cb.onSuccess).toHaveBeenCalledTimes(40);
    for (const [item, translation] of cb.onSuccess.mock.calls) expect(translation).toBe(`译文${item.id}`);
  });

  it('批量格式错乱后整批回退，之后同轮也用单条且不重复已成功条目', async () => {
    const cb = callbacks();
    const single = vi.fn(async (item: TranslationItem) => `单条${item.id}`);
    const batch = vi.fn().mockRejectedValue(new BatchFormatError('ID 不匹配'));
    new TranslationQueue({ ...batchConfig, concurrency: 1 }, [], 'en_us', cb, single, batch).start(entries(45));
    await flush();
    expect(batch).toHaveBeenCalledTimes(1);
    expect(single).toHaveBeenCalledTimes(45);
    expect(cb.onBatchFallback).toHaveBeenCalledTimes(1);
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onSuccess).toHaveBeenCalledTimes(45);
    expect(new Set(cb.onSuccess.mock.calls.map(call => call[0].id)).size).toBe(45);
  });

  it('批量中损坏占位符只报该项，可修正项只单独发一次修正', async () => {
    const cb = callbacks();
    const correction = { translation: 'Sentence 1', issues: ['残留英文'] };
    const single = vi.fn().mockResolvedValue('修正译文');
    const batch = vi.fn(async () => [{ id: '0', error: '占位符缺失' }, { id: '1', correction }, { id: '2', translation: '正确译文' }]);
    new TranslationQueue(batchConfig, [], 'en_us', cb, single, batch).start(entries(3));
    await flush();
    expect(cb.onError).toHaveBeenCalledWith(expect.objectContaining({ id: '0' }), '占位符缺失');
    expect(cb.onSuccess).toHaveBeenCalledTimes(2);
    expect(single).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: '1' }), batchConfig, [], 'en_us', expect.any(AbortSignal), correction, 'zh_cn');
    expect(cb.onState).toHaveBeenLastCalledWith('complete');
  });

  it('批量回复途中人工编辑不覆盖，暂停恢复也跳过修改项', async () => {
    const cb = callbacks();
    let finish!: (value: BatchTranslationResult[]) => void;
    const batch = vi.fn(() => new Promise<BatchTranslationResult[]>(resolve => { finish = resolve; }));
    const single = vi.fn().mockResolvedValue('重试译文');
    const queue = new TranslationQueue(batchConfig, [], 'en_us', cb, single, batch);
    queue.start(entries(2));
    cb.canWrite.mockImplementation(item => item.id !== '0');
    queue.pause(); queue.resume();
    finish(batchResults(entries(2))); await flush();
    expect(single).toHaveBeenCalledTimes(1);
    expect(cb.onSuccess).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: '1' }), '重试译文');
  });

  it('批量429不回退单条，冷却后重新发送原批次', async () => {
    const cb = callbacks();
    const single = vi.fn();
    const batch = vi.fn().mockRejectedValueOnce(new Error('429')).mockImplementation(async (items: readonly TranslationItem[]) => batchResults(items));
    new TranslationQueue({ ...batchConfig, concurrency: 1 }, [], 'en_us', cb, single, batch).start(entries(4));
    await flush();
    expect(batch).toHaveBeenCalledTimes(1);
    expect(cb.onBatchFallback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15000);
    expect(batch).toHaveBeenCalledTimes(2);
    expect(single).not.toHaveBeenCalled();
    expect(cb.onSuccess).toHaveBeenCalledTimes(4);
  });
});
