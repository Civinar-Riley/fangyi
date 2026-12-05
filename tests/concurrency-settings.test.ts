import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceConfig } from '../src/core/types';
import { INDEX_DEFAULT, PROVIDER_PRESETS, createProviderConfig } from '../src/services/providers';
import { loadConfig, saveConfig } from '../src/services/settings';

let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

function storedOptions(): [string, Record<string, unknown>] {
  for (const [key, value] of values) {
    const saved = JSON.parse(value);
    if (saved && 'preset' in saved) return [key, saved];
  }
  throw new Error('没有保存服务设置');
}

function patchSaved(patch: Record<string, unknown>) {
  const [key, saved] = storedOptions();
  values.set(key, JSON.stringify({ ...saved, ...patch }));
}

const compatible = (): ServiceConfig => createProviderConfig('openai');

describe('并发和批量设置的默认值与恢复', () => {
  it('没有设置时默认同时请求 3 个，批量关闭', () => {
    expect(INDEX_DEFAULT).toMatchObject({ concurrency: 3, batchSize: 1 });
    expect(loadConfig()).toEqual(INDEX_DEFAULT);
  });

  it.each(PROVIDER_PRESETS.map(preset => preset.id))('切换到 %s 重置并发、关闭批量并清空密钥及中转标记', preset => {
    const previous = createProviderConfig(preset);
    Object.assign(previous, { concurrency: 8, batchSize: 50, apiKey: 'private-key', rememberKey: true, relay: true, relayOwnsKey: true });
    const next = createProviderConfig(preset);
    expect(next).toMatchObject({ concurrency: 3, batchSize: 1, apiKey: '', rememberKey: false, relay: false, relayOwnsKey: false });
    expect(INDEX_DEFAULT).toMatchObject({ concurrency: 3, batchSize: 1, apiKey: '' });
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('同时请求数 %s 保存后恢复', concurrency => {
    saveConfig({ ...compatible(), concurrency });
    expect(storedOptions()[1].concurrency).toBe(concurrency);
    expect(loadConfig().concurrency).toBe(concurrency);
  });

  it.each([1, 20, 35, 50])('批量条数 %s 保存后恢复，1 表示关闭', batchSize => {
    saveConfig({ ...compatible(), batchSize });
    expect(storedOptions()[1].batchSize).toBe(batchSize);
    expect(loadConfig().batchSize).toBe(batchSize);
  });

  it('恢复缺少新字段的旧设置时不擅自开启批量', () => {
    saveConfig({ ...compatible(), concurrency: 8, batchSize: 50 });
    patchSaved({ concurrency: undefined, batchSize: undefined });
    expect(loadConfig()).toEqual(compatible());
  });

  it('重新关闭批量后保存 1，刷新不恢复上次批量值', () => {
    saveConfig({ ...compatible(), concurrency: 6, batchSize: 40 });
    saveConfig({ ...loadConfig(), batchSize: 1 });
    expect(loadConfig()).toMatchObject({ concurrency: 6, batchSize: 1 });
  });

  it('损坏的设置恢复为默认值', () => {
    saveConfig(compatible());
    const [key] = storedOptions();
    values.set(key, '{');
    expect(loadConfig()).toEqual(INDEX_DEFAULT);
  });
});

describe('无效设置校正', () => {
  const invalidConcurrency = [undefined, null, '4', '', true, {}, [], 0, -1, 9, 2.5, NaN, Infinity, -Infinity];
  const invalidBatchSize = [undefined, null, '20', '', true, {}, [], 0, -1, 2, 19, 51, 20.5, NaN, Infinity, -Infinity];

  it.each(invalidConcurrency)('保存和加载无效并发值 %j 都回到 3', value => {
    saveConfig({ ...compatible(), concurrency: value as number, batchSize: 30 });
    expect(storedOptions()[1]).toMatchObject({ concurrency: 3, batchSize: 30 });
    patchSaved({ concurrency: value });
    expect(loadConfig()).toMatchObject({ concurrency: 3, batchSize: 30 });
  });

  it.each(invalidBatchSize)('保存和加载无效批量值 %j 都关闭批量', value => {
    saveConfig({ ...compatible(), concurrency: 7, batchSize: value as number });
    expect(storedOptions()[1]).toMatchObject({ concurrency: 7, batchSize: 1 });
    patchSaved({ batchSize: value });
    expect(loadConfig()).toMatchObject({ concurrency: 7, batchSize: 1 });
  });

  it.each([1, 20, 50])('Index 无论保存或读入批量值 %s 都强制单条，并保留并发', batchSize => {
    saveConfig({ ...INDEX_DEFAULT, concurrency: 8, batchSize });
    expect(storedOptions()[1]).toMatchObject({ concurrency: 8, batchSize: 1 });
    patchSaved({ batchSize });
    expect(loadConfig()).toMatchObject({ concurrency: 8, batchSize: 1 });
  });

  it('未知预设回到 Index 时也不会沿用批量', () => {
    saveConfig({ ...compatible(), concurrency: 4, batchSize: 50 });
    patchSaved({ preset: 'unknown' });
    expect(loadConfig()).toMatchObject({ preset: 'index', concurrency: 4, batchSize: 1 });
  });

  it('保存时校正副本，不改写当前配置', () => {
    const config = Object.freeze({ ...compatible(), concurrency: 10, batchSize: 5 });
    saveConfig(config);
    expect(config).toMatchObject({ concurrency: 10, batchSize: 5 });
    expect(loadConfig()).toMatchObject({ concurrency: 3, batchSize: 1 });
  });
});

describe('非密钥选项独立保存', () => {
  it('保存并发和批量不需要记住密钥，也不会把密钥写入设置', () => {
    saveConfig({ ...compatible(), apiKey: 'private-key', concurrency: 6, batchSize: 25 });
    expect(storedOptions()[1]).toMatchObject({ concurrency: 6, batchSize: 25 });
    expect(storedOptions()[1]).not.toHaveProperty('apiKey');
    expect(storedOptions()[1]).not.toHaveProperty('rememberKey');
    expect([...values.values()].join('')).not.toContain('private-key');
    expect(loadConfig()).toMatchObject({ apiKey: '', rememberKey: false, concurrency: 6, batchSize: 25 });
  });

  it('记住密钥后修改并发和批量仍可恢复同一服务的密钥，改地址则不恢复', () => {
    const config = { ...compatible(), apiKey: 'private-key', rememberKey: true, concurrency: 8, batchSize: 50 };
    saveConfig(config);
    expect(loadConfig()).toEqual(config);
    saveConfig({ ...loadConfig(), concurrency: 2, batchSize: 20 });
    expect(loadConfig()).toMatchObject({ apiKey: 'private-key', rememberKey: true, concurrency: 2, batchSize: 20 });
    patchSaved({ baseUrl: 'https://other.example/v1' });
    expect(loadConfig()).toMatchObject({ apiKey: '', rememberKey: false, concurrency: 2, batchSize: 20 });
  });

  it('中转保管密钥时并发和批量照常保存，清除已保存的上游密钥', () => {
    saveConfig({ ...compatible(), apiKey: 'private-key', rememberKey: true });
    saveConfig({ ...loadConfig(), relay: true, relayOwnsKey: true, concurrency: 5, batchSize: 30 });
    expect([...values.values()].join('')).not.toContain('private-key');
    expect(loadConfig()).toMatchObject({ apiKey: '', rememberKey: false, relayOwnsKey: true, concurrency: 5, batchSize: 30 });
  });
});
