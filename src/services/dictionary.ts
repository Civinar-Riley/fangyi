export interface Dictionary {
  name: string;
  sourceLocale?: string;
  targetLocale?: string;
  byKey: Record<string, string>;
  bySource: Record<string, string>;
}

export interface Dictionaries {
  personal?: Dictionary;
  community?: Dictionary;
}

const STORAGE_KEY = 'fangyi.dictionaries.v1';
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function stringMap(value: unknown, label: string): Record<string, string> {
  if (!object(value)) throw new Error(`${label}必须是译文字符串组成的对象。`);
  const result: Record<string, string> = Object.create(null);
  for (const [key, target] of Object.entries(value)) {
    if (typeof target !== 'string') throw new Error(`${label}中的“${key}”不是字符串。`);
    result[key] = target;
  }
  return result;
}

function dictionaryLocales(value: Record<string, unknown>): Pick<Dictionary, 'sourceLocale' | 'targetLocale'> {
  const result: Pick<Dictionary, 'sourceLocale' | 'targetLocale'> = {};
  for (const field of ['sourceLocale', 'targetLocale'] as const) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== 'string' || !value[field].trim()) throw new Error('词典的源语言或目标语言不正确。');
    result[field] = value[field];
  }
  return result;
}

export function parseDictionaryJson(text: string, name: string): Dictionary {
  let parsed: unknown;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('词典不是有效的 JSON 文件。'); }
  if (!object(parsed)) throw new Error('词典 JSON 必须是对象。');
  if (['by_key', 'byKey', 'by_source', 'bySource'].some(key => Object.hasOwn(parsed, key))) {
    return {
      name,
      ...dictionaryLocales(parsed),
      byKey: stringMap(parsed.by_key ?? parsed.byKey ?? {}, '按键词典'),
      bySource: stringMap(parsed.by_source ?? parsed.bySource ?? {}, '按原文词典'),
    };
  }
  return { name, byKey: stringMap(parsed, '词典'), bySource: Object.create(null) };
}

/** 保留单元格原文；引号内允许逗号、换行和双引号转义。 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  const input = text.replace(/^\uFEFF/, '');
  let row: string[] = [];
  let cell = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  const finishRow = () => {
    row.push(cell);
    if (row.some(value => value.trim())) rows.push(row);
    row = []; cell = ''; state = 'plain';
  };
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (state === 'quoted') {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') state = 'closed';
      else cell += ch;
      continue;
    }
    if (ch === ',') { row.push(cell); cell = ''; state = 'plain'; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      finishRow();
    } else if (ch === '"' && state === 'plain' && cell === '') state = 'quoted';
    else {
      if (ch === '"' || state === 'closed') throw new Error('CSV 引号格式不正确：引号应包住整个单元格，并用两个双引号转义。');
      cell += ch;
    }
  }
  if (state === 'quoted') throw new Error('CSV 引号没有闭合。');
  if (cell !== '' || row.length || state === 'closed') finishRow();
  return rows;
}

export function parseDictionaryCsv(text: string, name: string): Dictionary {
  const rows = parseCsvRows(text);
  if (!rows.length) throw new Error('CSV 词典没有条目。');
  const header = rows[0].map(cell => cell.trim().toLowerCase());
  const hasHeader = header.join(',') === 'source,target' || header.join(',') === 'key,source,target';
  if (!hasHeader && header.includes('target') && (header.includes('source') || header.includes('key'))) {
    throw new Error('CSV 表头应为 source,target 或 key,source,target，列顺序必须一致。');
  }
  const width = rows[0].length;
  if (width !== 2 && width !== 3) throw new Error('CSV 必须是 source,target 两列或 key,source,target 三列。');
  const dictionary: Dictionary = { name, byKey: Object.create(null), bySource: Object.create(null) };
  for (let i = hasHeader ? 1 : 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.length !== width) throw new Error(`CSV 第 ${i + 1} 行列数不正确，应为 ${width} 列。`);
    const [key, source, target] = width === 3 ? row : ['', row[0], row[1]];
    if ((!key.trim() && !source.trim()) || !target.trim()) throw new Error(`CSV 第 ${i + 1} 行缺少键、原文或译文。`);
    if (key.trim()) dictionary.byKey[key] = target;
    if (source.trim()) dictionary.bySource[source] = target;
  }
  return dictionary;
}

export function parseDictionary(text: string, name: string): Dictionary {
  const input = text.replace(/^\uFEFF/, '');
  const detected = input.trimStart();
  return detected.startsWith('{') || detected.startsWith('[') ? parseDictionaryJson(input, name) : parseDictionaryCsv(input, name);
}

export function lookupDictionary(dictionary: Dictionary | undefined, namespace: string, key: string, source: string, sourceLocale = 'en_us', targetLocale = 'zh_cn'): string | undefined {
  if (!dictionary || (dictionary.sourceLocale ?? 'en_us') !== sourceLocale || (dictionary.targetLocale ?? 'zh_cn') !== targetLocale) return undefined;
  for (const [map, candidate] of [[dictionary.byKey, `${namespace}/${key}`], [dictionary.byKey, key], [dictionary.bySource, source]] as const) {
    if (Object.hasOwn(map, candidate) && map[candidate].trim()) return map[candidate];
  }
  return undefined;
}

export interface DictionaryHit { source: string; target: string; exact: boolean }

/** 按原文、翻译键或译文包含关键词查找；语言与当前任务不一致时不返回。传入当前翻译键时，整句命中的词条排在前面。 */
export function searchDictionary(dictionary: Dictionary | undefined, query: string, sourceLocale = 'en_us', targetLocale = 'zh_cn', entry?: { namespace: string; key: string }): DictionaryHit[] {
  if (!dictionary || (dictionary.sourceLocale ?? 'en_us') !== sourceLocale || (dictionary.targetLocale ?? 'zh_cn') !== targetLocale) return [];
  const needle = query.trim().toLowerCase();
  const hits: DictionaryHit[] = [];
  const seen = new Set<string>();
  const add = (source: string, target: string, exact: boolean) => {
    if (!target.trim() || !exact && (!needle || ![source, target].some(text => text.toLowerCase().includes(needle)))) return;
    const id = JSON.stringify([source, target]);
    if (seen.has(id)) return;
    seen.add(id);
    hits.push({ source, target, exact });
  };
  if (entry) for (const candidate of [`${entry.namespace}/${entry.key}`, entry.key]) {
    if (Object.hasOwn(dictionary.byKey, candidate)) add(candidate, dictionary.byKey[candidate], true);
  }
  for (const [source, target] of Object.entries(dictionary.bySource)) add(source, target, source.trim().toLowerCase() === needle);
  for (const [key, target] of Object.entries(dictionary.byKey)) add(key, target, false);
  return hits;
}

function storedDictionary(value: unknown): Dictionary {
  if (!object(value) || typeof value.name !== 'string') throw new Error('已保存的词典缺少名称。');
  return { name: value.name, ...dictionaryLocales(value), byKey: stringMap(value.byKey, '按键词典'), bySource: stringMap(value.bySource, '按原文词典') };
}

function storedDictionaries(value: unknown): Dictionaries {
  if (!object(value)) throw new Error('已保存的词典格式不正确。');
  return {
    ...(value.personal !== undefined ? { personal: storedDictionary(value.personal) } : {}),
    ...(value.community !== undefined ? { community: storedDictionary(value.community) } : {}),
  };
}

export function loadDictionaries(): Dictionaries {
  let saved: string | null;
  try { saved = localStorage.getItem(STORAGE_KEY); }
  catch { throw new Error('无法读取本机词典，请检查浏览器存储设置。'); }
  if (saved === null) return {};
  try { return storedDictionaries(JSON.parse(saved)); }
  catch { throw new Error('本机词典数据损坏，请重新导入个人或社区词典。'); }
}

export function saveDictionaries(data: Dictionaries): void {
  const json = JSON.stringify(storedDictionaries(data));
  try { localStorage.setItem(STORAGE_KEY, json); }
  catch { throw new Error('词典保存失败，可能是浏览器空间不足或禁用了存储。当前页面中的词典仍可使用。'); }
}
