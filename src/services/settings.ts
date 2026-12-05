import type { GlossaryTerm, ServiceConfig } from '../core/types';
import { INDEX_DEFAULT, PROVIDER_PRESETS, createProviderConfig, endpoint } from './providers';

const CONFIG_KEY = 'fangyi.service.v1';
const KEY_KEY = '{{SECRET_vk5zm7hw}}';
const TERMS_KEY = 'fangyi.terms.v1';

export function normalizeConcurrency(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8 ? value : INDEX_DEFAULT.concurrency;
}

export function normalizeBatchSize(value: unknown, preset: ServiceConfig['preset']): number {
  if (preset === 'index') return 1;
  return typeof value === 'number' && Number.isInteger(value) && (value === 1 || (value >= 20 && value <= 50)) ? value : INDEX_DEFAULT.batchSize;
}

export function loadConfig(): ServiceConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null');
    const secret = JSON.parse(localStorage.getItem(KEY_KEY) || 'null');
    const preset = PROVIDER_PRESETS.find(preset => preset.id === saved?.preset)?.id ?? 'index';
    const defaults = createProviderConfig(preset);
    const config: ServiceConfig = {
      ...defaults,
      ...(saved ? {
        baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl : defaults.baseUrl,
        model: typeof saved.model === 'string' ? saved.model : defaults.model,
        relay: saved.relay === true, relayOwnsKey: saved.relayOwnsKey === true,
        temperature: typeof saved.temperature === 'number' ? saved.temperature : 0.2,
        concurrency: normalizeConcurrency(saved.concurrency),
        batchSize: normalizeBatchSize(saved.batchSize, preset),
      } : {}),
    };
    if (!config.relayOwnsKey && typeof secret?.key === 'string' && secret.endpoint === endpoint(config)) {
      config.apiKey = secret.key;
      config.rememberKey = true;
    }
    return config;
  } catch { return { ...INDEX_DEFAULT }; }
}

export function saveConfig(config: ServiceConfig) {
  const { preset, baseUrl, model, temperature, relay, relayOwnsKey } = config;
  const concurrency = normalizeConcurrency(config.concurrency);
  const batchSize = normalizeBatchSize(config.batchSize, preset);
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ preset, baseUrl, model, temperature, relay, relayOwnsKey, concurrency, batchSize }));
    if (config.rememberKey && config.apiKey && !config.relayOwnsKey) localStorage.setItem(KEY_KEY, JSON.stringify({ endpoint: endpoint(config), key: config.apiKey }));
    else localStorage.removeItem(KEY_KEY);
  } catch { throw new Error('浏览器无法保存服务设置或密钥。设置在当前页面仍然有效，关闭页面后可能丢失。'); }
}

const termsKey = (targetLocale: string) => targetLocale === 'zh_cn' ? TERMS_KEY : `${TERMS_KEY}:${targetLocale}`;

export function clearKey() { localStorage.removeItem(KEY_KEY); }
export function loadTerms(targetLocale = 'zh_cn'): GlossaryTerm[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(termsKey(targetLocale)) || '[]');
    return Array.isArray(value) ? value.filter((item): item is GlossaryTerm => typeof item?.source === 'string' && typeof item?.target === 'string') : [];
  } catch { return []; }
}
export function saveTerms(terms: GlossaryTerm[], targetLocale = 'zh_cn') {
  try { localStorage.setItem(termsKey(targetLocale), JSON.stringify(terms)); }
  catch { throw new Error('术语表在当前页面可用，但浏览器无法长期保存。请复制词条留存。'); }
}
