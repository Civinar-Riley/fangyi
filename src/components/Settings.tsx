import { useEffect, useRef, useState } from 'react';
import { ExternalLink, KeyRound, LoaderCircle, Server, ShieldCheck } from 'lucide-react';
import type { GlossaryTerm, ServiceConfig } from '../core/types';
import { endpoint } from '../services/translation';
import { BUILTIN_TERMS, exportTerms, importTerms, parseTerms } from '../services/glossary';
import { clearKey, normalizeBatchSize, normalizeConcurrency } from '../services/settings';
import { createProviderConfig, localProviderHint, probeProvider, PROVIDER_PRESETS } from '../services/providers';
import { isChineseTarget, languageName } from '../core/locales';
import { downloadFile, Modal } from './Modal';

export function ServiceSettings({ config, onSave, onClose }: { config: ServiceConfig; onSave(config: ServiceConfig): void; onClose(): void }) {
  const [draft, setDraft] = useState({ ...config, concurrency: normalizeConcurrency(config.concurrency), batchSize: normalizeBatchSize(config.batchSize, config.preset) });
  const [batchEnabled, setBatchEnabled] = useState(normalizeBatchSize(config.batchSize, config.preset) > 1);
  const [error, setError] = useState('');
  const [show, setShow] = useState(false);
  const [testing, setTesting] = useState(false);
  const [probeResult, setProbeResult] = useState('');
  const probe = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => probe.current?.abort(), []);
  const resetProbe = () => { probe.current?.abort(); probe.current = undefined; setTesting(false); setProbeResult(''); setError(''); };
  const field = <K extends keyof ServiceConfig>(key: K, value: ServiceConfig[K]) => { resetProbe(); setDraft(current => ({ ...current, [key]: value })); };
  const hint = localProviderHint(draft);
  const testService = async () => {
    resetProbe();
    const abort = new AbortController(); probe.current = abort; setTesting(true);
    try { const result = await probeProvider(draft, abort.signal); if (probe.current === abort && !abort.signal.aborted) setProbeResult(result); }
    catch (e) { if (probe.current === abort && !abort.signal.aborted) setError((e as Error).message); }
    finally { if (probe.current === abort) { probe.current = undefined; setTesting(false); } }
  };
  return <Modal title="翻译服务" onClose={onClose}>
    <form className="modal-body stack" onSubmit={event => {
      event.preventDefault();
      try {
        endpoint(draft);
        if (!draft.model.trim()) throw new Error('请填写模型名称。');
        if (!Number.isInteger(draft.concurrency) || draft.concurrency < 1 || draft.concurrency > 8) throw new Error('同时请求数须为 1–8 的整数。');
        if (draft.preset !== 'index' && batchEnabled && (!Number.isInteger(draft.batchSize) || draft.batchSize < 20 || draft.batchSize > 50)) throw new Error('每批短句条数须为 20–50 的整数，或关闭批量翻译。');
        onSave({ ...draft, batchSize: batchEnabled ? normalizeBatchSize(draft.batchSize, draft.preset) : 1 });
      } catch (e) { setError((e as Error).message); }
    }}>
      <p className="muted">只把待翻译文字发给你选定的服务。模组和资源包留在浏览器中。</p>
      <div className="preset-grid service-presets">
        {PROVIDER_PRESETS.map(preset => <button key={preset.id} type="button" className={`preset ${draft.preset === preset.id ? 'chosen' : ''}`} aria-pressed={draft.preset === preset.id} onClick={() => { resetProbe(); setBatchEnabled(false); setDraft(createProviderConfig(preset.id)); }}><span className="preset-icon">{preset.id === 'custom' ? <KeyRound size={20}/> : <Server size={20}/>}</span><strong>{preset.name}</strong><span>{preset.description}</span></button>)}
      </div>
      {draft.preset === 'index' && <div className="note"><ShieldCheck size={18}/><div>官方公共接口不要求填写密钥。免费服务可能限流，实际可用性以服务方为准。网页若无法直接访问，可明确配置自己的中转。<br/><a href="https://github.com/bilibili/Index-Translate/blob/main/README_zh.md" target="_blank" rel="noreferrer">查看官方说明 <ExternalLink size={12}/></a></div></div>}
      {hint && <div className="warning-box small">{hint}</div>}
      <label className="field">接口地址<input required type="url" placeholder="https://你的服务/v1" value={draft.baseUrl} onChange={event => { resetProbe(); setDraft(current => ({ ...current, baseUrl: event.target.value, apiKey: '', rememberKey: false })); }}/><small>填写 Base URL 或完整的 /chat/completions 地址。改变地址会清空当前密钥，避免发给另一家服务。</small></label>
      <div className="form-row"><label className="field">模型名称<input required value={draft.model} onChange={event => field('model', event.target.value)}/></label>{draft.preset !== 'index' && <label className="field narrow">温度<input type="number" min="0" max="2" step="0.1" value={draft.temperature} onChange={event => field('temperature', Number(event.target.value))}/></label>}</div>
      <div className="form-row"><label className="field">同时请求数<input required type="number" min="1" max="8" step="1" value={draft.concurrency} onChange={event => field('concurrency', Number(event.target.value))}/><small>可设 1–8，默认 3。正式任务遇到 429 限流时，全队等待 15 秒后自动重试；等待中可暂停或取消。</small></label></div>
      <label className="check-line"><input type="checkbox" disabled={draft.preset === 'index'} checked={batchEnabled} onChange={event => { setBatchEnabled(event.target.checked); field('batchSize', event.target.checked ? 20 : 1); }}/>一次请求翻译多条</label>
      {draft.preset === 'index' ? <small className="muted">Index-Translate 使用单条协议，批量选项不可用；同时请求数仍然生效。</small> : <>
        <small className="muted">默认关闭，勾选后才合并请求。长文每批最多 5 条；服务不遵守数组格式或返回的 ID 错乱时，整批自动回退逐条翻译。每条译文仍会单独校验。</small>
        {batchEnabled && <div className="form-row"><label className="field">每批短句条数<input required type="number" min="20" max="50" step="1" value={draft.batchSize} onChange={event => field('batchSize', Number(event.target.value))}/><small>可设 20–50，开启时默认 20。</small></label></div>}
      </>}
      <label className="check-line"><input type="checkbox" checked={draft.relay} onChange={event => { resetProbe(); setDraft(current => ({ ...current, relay: event.target.checked, relayOwnsKey: event.target.checked && current.relayOwnsKey })); }}/>这是我自行部署的中转服务</label>
      {draft.relay && <label className="check-line"><input type="checkbox" checked={draft.relayOwnsKey} onChange={event => field('relayOwnsKey', event.target.checked)}/>上游密钥由我的中转保管，网页不发送上游密钥</label>}
      {!draft.relayOwnsKey && <>
        <label className="field">API 密钥 <span className="muted">{['index', 'ollama', 'llamacpp'].includes(draft.preset) ? '（可留空）' : '（由服务要求决定）'}</span><div className="input-action"><input type={show ? 'text' : 'password'} autoComplete="off" value={draft.apiKey} onChange={event => field('apiKey', event.target.value)}/><button type="button" onClick={() => setShow(!show)}>{show ? '隐藏' : '显示'}</button></div></label>
        <label className="check-line"><input type="checkbox" checked={draft.rememberKey} onChange={event => field('rememberKey', event.target.checked)}/>记住密钥，仅保存在当前浏览器</label>
        <small className="muted">默认仅本次使用，刷新后不保留。浏览器保存不等于绝对保密；任务备份不包含密钥。</small>
      </>}
      <section className="provider-probe" aria-label="接口测试"><div className="trial-heading"><strong>先检查接口是否能用</strong><button type="button" className="button small" disabled={testing} onClick={() => void testService()}>{testing && <LoaderCircle className="spin" size={15}/>} {testing ? '正在测试…' : '测试接口'}</button>{testing && <button type="button" className="text-button" onClick={resetProbe}>取消测试</button>}</div><p className="muted small">点击后仅发送一条固定短句，不含模组文本，可能产生少量用量。测试结果只说明这次短请求是否成功。</p>{probeResult && <div className="success-box" role="status">{probeResult}</div>}</section>
      {error && <div className="error-box" role="alert">{error}</div>}
      <footer className="modal-actions"><button type="button" className="button ghost" onClick={() => { try { resetProbe(); clearKey(); setDraft(current => ({ ...current, apiKey: '', rememberKey: false })); setError(''); } catch { setError('无法清除浏览器密钥，请检查站点存储权限。'); } }}>清除保存的密钥</button><button className="button primary" type="submit">保存服务设置</button></footer>
    </form>
  </Modal>;
}

export function GlossarySettings({ terms, onSave, onClose, targetLocale = 'zh_cn' }: { terms: GlossaryTerm[]; onSave(terms: GlossaryTerm[]): void; onClose(): void; targetLocale?: string }) {
  const [text, setText] = useState(terms.map(term => `${term.source} = ${term.target}`).join('\n'));
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  return <Modal title="术语表" onClose={onClose}>
    <form className="modal-body stack" onSubmit={event => { event.preventDefault(); try { onSave(parseTerms(text)); } catch (e) { setError((e as Error).message); } }}>
      <p className="muted">当前词条用于目标语言：{languageName(targetLocale)}。让同一个词在翻译中保持一致。你添加的同名词条优先于内置词条；未满足要求的机器译文会进入待处理状态。{!isChineseTarget(targetLocale) && '此目标语言使用你单独维护的术语，不会套用简体中文内置词条。'}</p>
      <div className="reference-actions"><button type="button" className="button small" onClick={() => input.current?.click()}>导入术语</button><button type="button" className="button small" onClick={() => { try { downloadFile(exportTerms(parseTerms(text)), '我的模组术语.json', 'application/json'); setError(''); } catch (e) { setError((e as Error).message); } }}>导出我的术语</button></div>
      <input ref={input} type="file" className="sr-only" accept=".json,.txt" aria-label="上传术语文件" onChange={async event => {
        const file = event.target.files?.[0]; if (!file) return;
        try {
          const imported = importTerms(await file.text());
          const merged = new Map(parseTerms(text).map(term => [term.source.toLowerCase(), term]));
          for (const term of imported) merged.set(term.source.toLowerCase(), term);
          setText([...merged.values()].map(term => `${term.source} = ${term.target}`).join('\n')); setError('');
        } catch (e) { setError((e as Error).message); }
        finally { event.target.value = ''; }
      }}/>
      <label className="field">我的模组术语<textarea rows={7} className="mono" value={text} onChange={event => setText(event.target.value)} placeholder={'Steel = 钢\nReinforced Plate = 强化板'}/><small>每行一条，写成“原词 = 译名”。支持 JSON 或文本导入；导入会合并到此处，点击保存后生效。只会发送当前原文中出现的词条。</small></label>
      {isChineseTarget(targetLocale)
        ? <details><summary>内置 Minecraft 常用译名 · {BUILTIN_TERMS.length} 条</summary><div className="term-grid">{BUILTIN_TERMS.map(term => <div key={term.source}><span>{term.source}</span><strong>{term.target}</strong></div>)}</div><p className="muted small">内置词条用于英文源语言。其他源语言请补充对应原词。</p></details>
        : <p className="muted small">简体中文内置术语表不适用于{languageName(targetLocale)}；请在此维护该目标语言专用的译名。</p>}
      {error && <div role="alert" className="error-box">{error}</div>}
      <footer className="modal-actions"><span className="muted small">仅对之后的翻译生效，不改写已有译文。</span><button className="button primary" type="submit">保存术语表</button></footer>
    </form>
  </Modal>;
}
