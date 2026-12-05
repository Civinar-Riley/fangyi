import { useRef, useState } from 'react';
import { ArrowDownToLine, BookOpen, Trash2, Upload } from 'lucide-react';
import type { Dictionary } from '../services/dictionary';
import { parseDictionary } from '../services/dictionary';
import { languageName, TARGET_LOCALES } from '../core/locales';
import { downloadFile, Modal } from './Modal';

type DictionaryKind = 'personal' | 'community';
interface Props {
  personal?: Dictionary;
  community?: Dictionary;
  sourceLocale?: string;
  targetLocale?: string;
  memorySize: number;
  onDictionary(kind: DictionaryKind, dictionary?: Dictionary): void;
  onExportMemory(): void;
  onImportMemory(text: string): void;
  onClearMemory(): void;
  onClose(): void;
}

export function ReferenceSettings({ personal, community, sourceLocale = 'en_us', targetLocale = 'zh_cn', memorySize, onDictionary, onExportMemory, onImportMemory, onClearMemory, onClose }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const memoryInput = useRef<HTMLInputElement>(null);
  const [pendingMemory, setPendingMemory] = useState<{ text: string; name: string; count: number }>();
  const kind = useRef<DictionaryKind>('personal');
  const [pending, setPending] = useState<{ kind: DictionaryKind; dictionary: Dictionary }>();
  const [removing, setRemoving] = useState<DictionaryKind | 'memory'>();
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const count = (dictionary: Dictionary) => Object.keys(dictionary.byKey).length + Object.keys(dictionary.bySource).length;
  const languageBinding = (source: string, target: string) => `${languageName(source)}（${source}） → ${languageName(target)}（${target}）`;
  const localeOptions = [...new Set<string>([...TARGET_LOCALES.map(locale => locale.value), sourceLocale, targetLocale, pending?.dictionary.sourceLocale ?? 'en_us', pending?.dictionary.targetLocale ?? 'zh_cn'])];
  const run = (action: () => void) => {
    try { action(); setError(''); setRemoving(undefined); }
    catch (e) { setError((e as Error).message); }
  };
  return <Modal title="词典与翻译记忆" onClose={onClose}>
    <div className="modal-body stack">
      <p className="muted">整句词典用来补齐缺项；术语表约束词语的译法。人工修改、明确选定来源、资源包和模组自带译文优先于词典，个人词典优先于社区词典。</p>
      <p className="muted small">当前复用语言：{languageBinding(sourceLocale, targetLocale)}。词典与记忆仅在源语言、目标语言都一致时复用。</p>
      <input ref={input} className="sr-only" type="file" accept=".json,.csv" aria-label="上传翻译词典" onChange={async event => {
        const file = event.target.files?.[0];
        if (!file) return;
        const selectedKind = kind.current;
        setReading(true); setError('');
        try {
          const dictionary = parseDictionary(await file.text(), file.name);
          setPending({ kind: selectedKind, dictionary: { ...dictionary, sourceLocale: dictionary.sourceLocale ?? sourceLocale, targetLocale: dictionary.targetLocale ?? targetLocale } });
          setRemoving(undefined);
        }
        catch (e) { setError((e as Error).message); }
        finally { setReading(false); event.target.value = ''; }
      }}/>
      {([['personal', '个人词典', personal], ['community', '社区词典', community]] as const).map(([value, label, dictionary]) => <section className="reference-card" key={value}>
        <div className="section-heading"><h3><BookOpen size={16}/> {label}</h3><span className="muted small">{dictionary ? `${count(dictionary)} 条` : '尚未导入'}</span></div>
        <p className="muted small">{dictionary?.name || '支持按翻译键、原文匹配的 JSON 或 CSV。'}</p>
        {dictionary && <p className="muted small">语言绑定：{languageBinding(dictionary.sourceLocale ?? 'en_us', dictionary.targetLocale ?? 'zh_cn')}</p>}
        <div className="reference-actions"><button className="button small" disabled={reading} onClick={() => { kind.current = value; input.current?.click(); }}><Upload size={14}/>{dictionary ? '更换词典' : `导入${label}`}</button>{dictionary && <><button className="text-button" onClick={() => downloadFile(JSON.stringify({ sourceLocale: dictionary.sourceLocale ?? 'en_us', targetLocale: dictionary.targetLocale ?? 'zh_cn', by_key: dictionary.byKey, by_source: dictionary.bySource }, null, 2), `${label}.json`, 'application/json')}><ArrowDownToLine size={14}/>导出</button><button className="text-button muted" onClick={() => { setRemoving(value); setPending(undefined); }}><Trash2 size={14}/>移除</button></>}</div>
      </section>)}
      {pending && <div className="note reference-preview">
        <strong>准备导入{pending.kind === 'personal' ? '个人' : '社区'}词典：{pending.dictionary.name}</strong>
        <p>共 {count(pending.dictionary)} 条，确认后替换同类词典，并重新补齐当前任务的缺项。</p>
        <div className="reference-actions">
          {(['sourceLocale', 'targetLocale'] as const).map(field => <label className="source-select" key={field}>{field === 'sourceLocale' ? '词典源语言' : '词典目标语言'}
            <select aria-label={field === 'sourceLocale' ? '词典源语言' : '词典目标语言'} value={pending.dictionary[field]} onChange={event => setPending({ ...pending, dictionary: { ...pending.dictionary, [field]: event.target.value } })}>
              {localeOptions.map(locale => <option key={locale} value={locale}>{languageName(locale)}（{locale}）</option>)}
            </select>
          </label>)}
        </div>
        <p className="muted small">JSON 中已有的语言绑定会保留；未声明语言的 JSON 和 CSV 默认当前任务语言，请按词典内容确认或修改。</p>
        {((pending.dictionary.sourceLocale ?? 'en_us') !== sourceLocale || (pending.dictionary.targetLocale ?? 'zh_cn') !== targetLocale) && <p className="muted small">所选语言与当前任务不同，导入后不会用于当前任务；语言一致的任务仍可复用。</p>}
        <div className="reference-actions"><button className="button small" onClick={() => setPending(undefined)}>取消导入</button><button className="button primary small" onClick={() => run(() => { onDictionary(pending.kind, pending.dictionary); setPending(undefined); })}>确认导入词典</button></div>
      </div>}
      <input ref={memoryInput} className="sr-only" type="file" accept=".json" aria-label="上传翻译记忆备份" onChange={async event => {
        const file = event.target.files?.[0]; if (!file) return;
        try {
          const text = await file.text();
          const parsed: unknown = JSON.parse(text);
          if (!Array.isArray(parsed)) throw new Error('请选择“导出翻译记忆”生成的 JSON 数组备份。');
          setPendingMemory({ text, name: file.name, count: parsed.length }); setError('');
        } catch (e) { setError((e as Error).message); }
        finally { event.target.value = ''; }
      }}/>
      <section className="reference-card"><div className="section-heading"><h3>翻译记忆</h3><span className="count-label">{memorySize} 条</span></div><p className="muted small">人工编辑与成功的机翻会保存在当前浏览器，按相同原文跨任务复用，人工记忆优先。原文、源语言或目标语言改变时，旧记忆不会套用。任务备份与记忆备份分别保存。</p><div className="reference-actions"><button className="button small" onClick={() => memoryInput.current?.click()}><Upload size={14}/>导入翻译记忆</button><button className="button small" disabled={!memorySize} onClick={() => run(onExportMemory)}><ArrowDownToLine size={14}/>导出翻译记忆</button><button className="text-button muted" disabled={!memorySize} onClick={() => { setRemoving('memory'); setPending(undefined); }}><Trash2 size={14}/>清空记忆</button></div></section>
      {pendingMemory && <div className="note reference-preview"><strong>准备恢复记忆：{pendingMemory.name}</strong><p>发现 {pendingMemory.count} 条记录，确认后校验并合并，保留人工优先和原有源语言、目标语言绑定。重复记录按来源及编辑时间选择，不清空已有记忆。</p><div className="reference-actions"><button className="button small" onClick={() => setPendingMemory(undefined)}>取消恢复</button><button className="button primary small" onClick={() => run(() => { onImportMemory(pendingMemory.text); setPendingMemory(undefined); })}>确认合并翻译记忆</button></div></div>}
      {removing && <div className="warning-box small"><p>{removing === 'memory' ? '清空后将移除所有跨任务记忆及自动补齐的记忆译文。已经手动采用的译文会保留。建议先导出备份。' : `移除${removing === 'personal' ? '个人' : '社区'}词典后，其自动补齐的译文会重新按其他来源解析。人工修改会保留。`}</p><div className="reference-actions"><button className="button small" onClick={() => setRemoving(undefined)}>保留</button><button className="button danger small" onClick={() => run(() => removing === 'memory' ? onClearMemory() : onDictionary(removing))}>确认{removing === 'memory' ? '清空记忆' : '移除词典'}</button></div></div>}
      <details><summary>支持的词典格式</summary><p className="muted small">JSON 支持裸键值表，或 by_key / by_source 对象；键可写 namespace/key。CSV 使用 source,target 或 key,source,target 列，可带表头。CFPA 汉化包 ZIP 请从工作台的“导入已有资源包”入口导入。</p></details>
      {error && <div className="error-box" role="alert">{error}</div>}
    </div>
  </Modal>;
}
