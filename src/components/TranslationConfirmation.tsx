import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, ShieldCheck, Sparkles } from 'lucide-react';
import type { Entry, GlossaryTerm, ServiceConfig } from '../core/types';
import { applicableTerms } from '../services/glossary';
import { localProviderHint } from '../services/providers';
import { normalizeBatchSize, normalizeConcurrency } from '../services/settings';
import { endpoint, estimateCost, translateOne } from '../services/translation';
import { Modal } from './Modal';
import { languageName } from '../core/locales';

export interface TrialResult { entry: Entry; translation?: string; error?: string }

export function TranslationConfirmation({ entries, replace, config, terms, sourceLocale, targetLocale = 'zh_cn', onClose, onStart, onApply }: {
  entries: Entry[]; replace: boolean; config: ServiceConfig; terms: GlossaryTerm[]; sourceLocale: string; targetLocale?: string;
  onClose(): void; onStart(entries: Entry[], results: TrialResult[]): void; onApply(results: TrialResult[]): void;
}) {
  const [results, setResults] = useState<TrialResult[]>([]);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const estimate = estimateCost(entries, config, terms, sourceLocale, targetLocale);
  const localHint = localProviderHint(config);
  const concurrency = normalizeConcurrency(config.concurrency);
  const batchSize = normalizeBatchSize(config.batchSize, config.preset);
  const trialEntries = entries.slice(0, 5);
  const successful = results.filter(result => result.translation !== undefined);
  const trial = async () => {
    const abort = new AbortController(); controller.current = abort;
    setResults([]); setRunning(true);
    try {
      for (const entry of trialEntries) {
        if (abort.signal.aborted) break;
        try {
          const translation = await translateOne(entry, config, terms, sourceLocale, abort.signal, undefined, targetLocale);
          if (!abort.signal.aborted) setResults(current => [...current, { entry, translation }]);
        } catch (e) {
          if (!abort.signal.aborted) {
            const message = (e as Error).message;
            setResults(current => [...current, { entry, error: message }]);
            if (/429|认证|访问被拒绝|网页无法访问|接口或模型不存在/.test(message)) break;
          }
        }
      }
    } finally { setRunning(false); }
  };
  const remaining = entries.filter(entry => !successful.some(result => result.entry.id === entry.id));
  return <Modal title="确认翻译内容与接收方" onClose={onClose}>
    <div className="modal-body stack">
      <div className="note"><ShieldCheck size={20}/><div>发送 <strong>{entries.length} 条</strong>原文{config.preset !== 'index' ? '、相关翻译键和命名空间' : ''}、源语言及适用术语给以下服务。不发送完整 JAR、ZIP 或任务备份。</div></div>
      <dl className="confirmation-details"><dt>接收地址</dt><dd className="mono">{endpoint(config)}</dd><dt>翻译方向</dt><dd>{sourceLocale} → {languageName(targetLocale)}（{targetLocale}）</dd><dt>模型</dt><dd>{config.model}</dd><dt>密钥去向</dt><dd>{config.relayOwnsKey ? '由你配置的中转保管；网页不发送上游密钥' : config.apiKey ? '仅随请求发往上述地址' : '不发送密钥'}</dd><dt>适用术语</dt><dd>{new Set(entries.flatMap(entry => applicableTerms(entry.source, terms).map(term => term.source))).size} 条</dd></dl>
      <dl className="confirmation-details"><dt>正式任务</dt><dd>最多同时请求 {concurrency} 个；{batchSize > 1 ? `已开启批量，短句每批最多 ${batchSize} 条，长文每批最多 5 条` : config.preset === 'index' ? 'Index-Translate 保持每次请求 1 条' : '批量已关闭，每次请求 1 条'}。</dd></dl>
      {batchSize > 1 && <small className="muted">服务未按数组格式返回或 ID 错乱时，整批回退逐条翻译；每条译文仍单独检查格式与质量。</small>}
      <small className="muted">正式任务遇到 429 限流时，全队等待 15 秒后自动重试；等待期间可暂停或取消。</small>
      <section className="usage-estimate" aria-label="翻译用量粗估"><strong>本次翻译用量粗估</strong><dl className="confirmation-details"><dt>原文</dt><dd>{estimate.entries} 条 · {estimate.sourceCharacters.toLocaleString()} 字符</dd><dt>输入</dt><dd>约 {estimate.inputTokens.toLocaleString()} token</dd><dt>输出</dt><dd>约 {estimate.outputTokens.toLocaleString()} token</dd></dl><small className="muted">token 是模型计算用量的文字单位。输入含提示词、上下文和术语；实际用量以服务账单为准，自动修正或重试会增加用量。费用需按服务商单价计算。</small></section>
      {localHint && <div className="warning-box small">{localHint}</div>}
      {replace && <div className="warning-box small">这是你主动选择的重译。采用成功且通过检查的机器译文后，会替换当前显示的译文；原有来源仍可在冲突详情中查看。</div>}
      <details><summary>查看将发送的文字 · {entries.length} 条</summary><div className="send-preview">{entries.map(entry => <div key={entry.id}>{config.preset !== 'index' && <code>{entry.namespace} / {entry.key}</code>}<p>{entry.source}</p></div>)}</div></details>
      <section className="trial-section" aria-label="试译预览"><div className="trial-heading"><strong>先看少量译文</strong><button className="button small" disabled={running} onClick={() => void trial()}>{running ? <LoaderCircle className="spin" size={15}/> : <Sparkles size={15}/>}{running ? '正在试译…' : `同意发送并试译 ${trialEntries.length} 条`}</button></div><p className="muted small">仅发送上面范围的前 {trialEntries.length} 条，最多 5 条，按顺序逐条发送，不使用并发或批量设置。遇到限流、认证、连接或模型配置故障时停止，不自动重试。可能产生用量；结果先预览，采用后才写入任务。</p>
        {(running || results.length > 0) && <div className="trial-results" aria-live="polite">{results.map(result => <article key={result.entry.id}><code>{result.entry.namespace} / {result.entry.key}</code><p className="muted">{result.entry.source}</p>{result.error ? <p className="trial-error" role="alert">{result.error}</p> : <p className="trial-translation">{result.translation}</p>}</article>)}{running && <p className="muted small" role="status">已处理 {results.length} / {trialEntries.length} 条<button className="text-button" onClick={() => controller.current?.abort()}>停止试译</button></p>}</div>}
        {!running && results.length > 0 && <p className="muted small">{successful.length} 条通过检查，{results.length - successful.length} 条失败。尚未采用的结果不会写入任务或翻译记忆。{results.length < trialEntries.length && `试译已停止，还有 ${trialEntries.length - results.length} 条未发送。`}</p>}
      </section>
      <small className="muted">免费接口可能限流；其他服务可能计费。失败时不会切换到其他服务。</small>
      <footer className="modal-actions translation-confirm-actions"><button className="button" onClick={onClose}>{results.length ? '放弃试译并关闭' : '取消'}</button>{successful.length > 0 && !running && <button className="button" onClick={() => onApply(successful)}>仅采用试译结果</button>}<button className="button primary" disabled={running} onClick={() => onStart(remaining, successful)}><Sparkles size={16}/>{successful.length ? remaining.length ? `采用并继续翻译 ${remaining.length} 条` : '采用试译结果并完成' : '同意发送并开始翻译'}</button></footer>
    </div>
  </Modal>;
}
