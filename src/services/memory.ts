export interface MemoryRecord {
  namespace: string;
  key: string;
  source: string;
  target: string;
  kind: 'manual' | 'machine';
  sourceLocale: string;
  /** 旧调用方和备份可以省略；写入及读取时统一补为 zh_cn。 */
  targetLocale?: string;
  updatedAt: string;
}

type IndexedMemoryRecord = MemoryRecord & { targetLocale: string };
export type RememberRecord = Omit<MemoryRecord, 'updatedAt' | 'sourceLocale'> & { sourceLocale?: string };

export interface MemoryStore {
  load(): unknown;
  save(records: MemoryRecord[]): void;
}

function readRecord(value: unknown): IndexedMemoryRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('翻译记忆条目格式不正确。');
  const record = value as Record<string, unknown>;
  if (['namespace', 'key', 'source', 'target', 'updatedAt'].some(field => typeof record[field] !== 'string')
    || !String(record.source).trim() || !String(record.target).trim()
    || (record.kind !== 'manual' && record.kind !== 'machine')
    || (record.sourceLocale !== undefined && (typeof record.sourceLocale !== 'string' || !record.sourceLocale.trim()))
    || (record.targetLocale !== undefined && (typeof record.targetLocale !== 'string' || !record.targetLocale.trim()))) {
    throw new Error('翻译记忆条目缺少有效的原文、译文、来源、源语言或目标语言。');
  }
  return {
    namespace: record.namespace as string, key: record.key as string,
    source: record.source as string, target: record.target as string,
    kind: record.kind, sourceLocale: record.sourceLocale as string | undefined ?? 'en_us',
    targetLocale: record.targetLocale as string | undefined ?? 'zh_cn',
    updatedAt: record.updatedAt as string,
  };
}

export class LocalStorageMemory implements MemoryStore {
  constructor(private storageKey = 'fangyi.memory.v1') {}

  load(): unknown {
    let saved: string | null;
    try { saved = localStorage.getItem(this.storageKey); }
    catch { throw new Error('无法读取本机翻译记忆，请检查浏览器存储设置。'); }
    if (saved === null) return [];
    try { return JSON.parse(saved); }
    catch { throw new Error('本机翻译记忆损坏，不是有效的 JSON。请保留数据并恢复备份。'); }
  }

  save(records: MemoryRecord[]): void {
    try { localStorage.setItem(this.storageKey, JSON.stringify(records)); }
    catch { throw new Error('翻译记忆保存失败，可能是浏览器空间不足或禁用了存储。当前页面中的记忆仍然保留，请导出备份。'); }
  }
}

/** 索引直接保留原文，JSON 元组只用于分隔各字段，不计算哈希。 */
export class TranslationMemory {
  private byKey = new Map<string, IndexedMemoryRecord>();
  private bySource = new Map<string, IndexedMemoryRecord>();

  constructor(private store: MemoryStore = new LocalStorageMemory()) {
    const records = store.load();
    if (!Array.isArray(records)) throw new Error('本机翻译记忆损坏，记录必须是数组。');
    for (const record of records) this.index(readRecord(record));
  }

  private index(record: IndexedMemoryRecord): void {
    const key = JSON.stringify([record.sourceLocale, record.targetLocale, record.namespace, record.key, record.source]);
    const existing = this.byKey.get(key);
    if (existing?.kind === 'manual' && record.kind === 'machine') return;
    if (existing && existing.kind === record.kind && existing.updatedAt > record.updatedAt) return;
    this.byKey.set(key, record);
    const sourceKey = JSON.stringify([record.sourceLocale, record.targetLocale, record.source]);
    const previous = this.bySource.get(sourceKey);
    if (!previous || record.kind === 'manual' && previous.kind !== 'manual'
      || record.kind === previous.kind && record.updatedAt >= previous.updatedAt) this.bySource.set(sourceKey, record);
  }

  lookup(namespace: string, key: string, source: string, sourceLocale = 'en_us', targetLocale = 'zh_cn'): IndexedMemoryRecord | undefined {
    const exact = this.byKey.get(JSON.stringify([sourceLocale, targetLocale, namespace, key, source]));
    const shared = this.bySource.get(JSON.stringify([sourceLocale, targetLocale, source]));
    const result = exact?.kind === 'manual' ? exact : shared?.kind === 'manual' ? shared : exact ?? shared;
    return result ? { ...result } : undefined;
  }

  remember(record: RememberRecord): void {
    // 人工清空当前条目不应成为其他模组的空译文。
    if (!record.source.trim() || !record.target.trim()) return;
    const full = readRecord({ ...record, sourceLocale: record.sourceLocale ?? 'en_us', updatedAt: new Date().toISOString() });
    this.index(full);
    this.save();
  }

  save(): void { this.store.save([...this.byKey.values()].map(record => ({ ...record }))); }

  get size(): number { return this.byKey.size; }

  export(): string { return JSON.stringify([...this.byKey.values()], null, 2); }

  /** 合并 export() 数组；返回输入记录数（包含重复或未覆盖既有人工译文的记录）。 */
  import(json: string): number {
    let value: unknown;
    try { value = JSON.parse(json.replace(/^\uFEFF/, '')); }
    catch { throw new Error('翻译记忆备份不是有效的 JSON 文件。'); }
    if (!Array.isArray(value)) throw new Error('翻译记忆备份必须是记录数组，请选择“导出翻译记忆”保存的 JSON。');
    const records = value.map(readRecord);
    for (const record of records) this.index(record);
    this.save();
    return records.length;
  }

  clear(): void {
    this.store.save([]);
    this.byKey.clear();
    this.bySource.clear();
  }
}
