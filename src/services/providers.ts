import type { ServiceConfig } from '../core/types';

// Official API example, reviewed 2026-12-04:
// https://github.com/bilibili/Index-Translate/blob/main/README_zh.md
export const INDEX_DEFAULT: ServiceConfig = {
  preset: 'index', baseUrl: 'https://index-translate.bilibili.com/v1',
  model: 'Index-Translate-35B-A3B', apiKey: '', rememberKey: false,
  relay: false, relayOwnsKey: false, temperature: 0.2, concurrency: 3, batchSize: 1,
};

export interface ProviderPreset {
  id: ServiceConfig['preset'];
  name: string;
  description: string;
  baseUrl: string;
  model: string;
  local: boolean;
  keyRequired: boolean;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: 'index', name: 'Index-Translate', description: '官方免费公共翻译接口', baseUrl: INDEX_DEFAULT.baseUrl, model: INDEX_DEFAULT.model, local: false, keyRequired: false },
  { id: 'custom', name: '自定义兼容接口', description: '自有 API 或自建中转', baseUrl: '', model: '', local: false, keyRequired: false },
  { id: 'deepseek', name: 'DeepSeek', description: 'DeepSeek 官方接口', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', local: false, keyRequired: true },
  { id: 'openai', name: 'OpenAI', description: 'OpenAI 官方接口', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', local: false, keyRequired: true },
  { id: 'gemini', name: 'Gemini', description: 'Gemini 的 OpenAI 兼容接口', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', local: false, keyRequired: true },
  { id: 'ollama', name: 'Ollama', description: '本地运行；请填写已安装的模型名称', baseUrl: 'http://localhost:11434/v1', model: '', local: true, keyRequired: false },
  { id: 'llamacpp', name: 'llama.cpp', description: '本地运行；请按本机服务配置填写模型名称', baseUrl: 'http://localhost:8080/v1', model: '', local: true, keyRequired: false },
];

export function createProviderConfig(id: ServiceConfig['preset']): ServiceConfig {
  const preset = PROVIDER_PRESETS.find(preset => preset.id === id);
  if (!preset) throw new Error('不支持的服务预设，请重新选择。');
  return { ...INDEX_DEFAULT, preset: preset.id, baseUrl: preset.baseUrl, model: preset.model, apiKey: '', rememberKey: false, relay: false, relayOwnsKey: false };
}

export function providerName(config: ServiceConfig): string {
  return PROVIDER_PRESETS.find(preset => preset.id === config.preset)?.name ?? '自定义兼容接口';
}

export function localProviderHint(config: ServiceConfig): string | undefined {
  let url: URL;
  try { url = new URL(config.baseUrl); } catch { return undefined; }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())) return undefined;
  return '请确认本地服务已启动、端口和模型正确。Ollama 需设置 OLLAMA_ORIGINS 允许当前网页来源；其他服务需允许 CORS（浏览器跨域访问）。浏览器可能拦截 HTTPS 网页访问 HTTP 本地接口，可在本地运行本工具或使用自己的 HTTPS 中转。';
}

export function endpoint(config: ServiceConfig): string {
  let url: URL;
  try { url = new URL(config.baseUrl); } catch { throw new Error('接口地址不正确，请填写完整的 http:// 或 https:// 地址。'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('接口地址应为不含认证信息、查询参数或锚点的 HTTP 地址。');
  const base = url.href.replace(/\/+$/, '');
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
}

/** 仅发送固定的极短测试文字，不发送条目、术语或其他模组内容。 */
export async function probeProvider(config: ServiceConfig, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new DOMException('连接测试已取消', 'AbortError');
  if (!config.model.trim()) throw new Error('请先填写模型名称；本地服务请填写已安装或配置的模型。');
  const url = endpoint(config);
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 20000);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey.trim() && !config.relayOwnsKey) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    const response = await fetch(url, {
      method: 'POST', headers, signal: controller.signal,
      body: JSON.stringify({
        model: config.model, stream: false,
        messages: [{ role: 'user', content: config.preset === 'index' ? '请将 Hello 翻译为简体中文。' : '请只回复：好' }],
      }),
    });
    if (!response.ok) {
      if ([401, 403].includes(response.status)) throw new Error(`认证或访问被拒绝（${response.status}）：请核对当前服务的密钥与权限。`);
      if (response.status === 404) throw new Error('接口或模型不存在（404）：请核对接口地址和模型名称。');
      if (response.status === 429) throw new Error('服务限流或额度不足（429）：请稍后重试或核对额度。');
      if (response.status >= 500) throw new Error(`服务暂时不可用（${response.status}），请稍后重试。`);
      throw new Error(`请求被服务拒绝（${response.status}），请核对服务配置。`);
    }
    let data;
    try { data = await response.json(); } catch { throw new Error('接口响应不是 JSON，请检查接口地址或自建中转。'); }
    controller.signal.throwIfAborted();
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === 'length') throw new Error('连接测试的回复被截断，请调整服务限制后重试。');
    const content: unknown = choice?.message?.content;
    if (typeof content !== 'string' || !content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()) throw new Error('接口没有返回有效文字，请检查 choices[0].message.content 和模型配置。');
    if (/<think>/i.test(content) && !/<\/think>/i.test(content)) throw new Error('服务只返回了未完成的思考内容，请重试。');
    return `${providerName(config)} 连接成功，已收到模型回复。`;
  } catch (error) {
    if (signal.aborted) throw new DOMException('连接测试已取消', 'AbortError');
    if (timedOut) throw new Error('连接测试等待超过 20 秒，请检查服务是否启动或稍后重试。');
    if (error instanceof TypeError) throw new Error(localProviderHint(config) ?? '网页无法访问接口：请检查网络、跨域许可及 HTTPS；也可配置自己的中转。');
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
