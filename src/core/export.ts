import JSZip from 'jszip';
import type { Archive, ExportOptions, Project } from './types';
import { resolveValue } from './project';
import { parseLanguage } from './archives';
import { validateEntry } from './validation';
import { legacyLangPath, parseLang, serializeLang } from './langLegacy';
import { parseLanguageTolerant } from './tolerantJson';

// Minecraft release metadata: https://github.com/misode/mcmeta/tree/summary
export const TARGETS = [
  { label: '1.21 – 1.21.1', value: '1.21.1', format: 34 },
  { label: '1.20.3 – 1.20.4', value: '1.20.4', format: 22 },
  { label: '1.11 – 1.12.2', value: '1.12.2', format: 3 },
] as const;

export function defaultMetadata(description = '模组简体中文汉化', format = 34): Record<string, unknown> {
  return { pack: { pack_format: format, description } };
}

export function validateMetadata(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['pack.mcmeta 必须是 JSON 对象。'];
  const pack = (value as Record<string, unknown>).pack;
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return ['pack.mcmeta 缺少 pack 对象。'];
  const config = pack as Record<string, unknown>;
  const issues = [];
  if (!Number.isInteger(config.pack_format) || (config.pack_format as number) < 1) issues.push('pack.pack_format 必须是正整数。');
  if (typeof config.description !== 'string' && (!config.description || typeof config.description !== 'object')) issues.push('pack.description 应为说明文字或文本组件。');
  const supported = config.supported_formats;
  if (supported !== undefined) {
    const integer = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0;
    const valid = integer(supported)
      || (Array.isArray(supported) && supported.length === 2 && supported.every(integer) && supported[0] <= supported[1])
      || (!!supported && typeof supported === 'object' && !Array.isArray(supported)
        && integer((supported as Record<string, unknown>).min_inclusive)
        && integer((supported as Record<string, unknown>).max_inclusive)
        && Number((supported as Record<string, unknown>).min_inclusive) <= Number((supported as Record<string, unknown>).max_inclusive));
    if (!valid) issues.push('pack.supported_formats 应为格式号、两项递增数组或含 min_inclusive / max_inclusive 的范围。');
  }
  return issues;
}

export function metadataSupports(value: Record<string, unknown>, format: number): boolean {
  const pack = value.pack as Record<string, unknown> | undefined;
  if (!pack) return false;
  const supported = pack.supported_formats;
  if (typeof supported === 'number') return supported === format;
  if (Array.isArray(supported)) return supported.length === 2 && supported[0] <= format && supported[1] >= format;
  if (supported && typeof supported === 'object') {
    const range = supported as Record<string, number>;
    return range.min_inclusive <= format && range.max_inclusive >= format;
  }
  return pack.pack_format === format;
}

export function exportSummary(project: Project, base?: Archive) {
  return project.entries.filter(entry => entry.selected && resolveValue(entry).origin !== 'missing').map(entry => {
    const value = resolveValue(entry).value;
    const previous = base?.languages[entry.namespace]?.zh_cn?.[entry.key];
    return { namespace: entry.namespace, key: entry.key, value, action: previous === undefined ? '新增' : previous === value ? '保留' : '覆盖' };
  });
}

function languageOutputPath(namespace: string, project: Project, options: ExportOptions, base?: Archive): string {
  const prefix = `assets/${namespace}/lang/`;
  // JARs follow their actual source files, independently of resource-pack metadata.
  const legacy = options.mode === 'jar'
    ? !base?.zip.file(`${prefix}${project.sourceLocale}.json`) && Object.keys(base?.zip.files || {}).some(path => {
      const match = legacyLangPath.exec(path);
      return match?.[1] === namespace && match[2].toLowerCase() === project.sourceLocale;
    })
    : Number((options.metadata.pack as Record<string, unknown>)?.pack_format) <= 3;
  if (!legacy) return `${prefix}zh_cn.json`;
  const paths = Object.entries(base?.zip.files || {}).filter(([path, file]) => {
    const match = legacyLangPath.exec(path);
    return !file.dir && match?.[1] === namespace && match[2].toLowerCase() === 'zh_cn';
  }).map(([path]) => path).sort();
  if (paths.length > 1) throw new Error(`${prefix}：存在多个大小写不同的中文 .lang 文件，请先合并为一个文件再导出，避免游戏加载结果不确定。`);
  if (paths.length) return paths[0];
  // Before 1.11 language filenames used region capitals; 1.11+ uses lowercase.
  const oldCase = options.mode === 'jar'
    ? !!base?.zip.file(`${prefix}${project.sourceLocale.replace(/_([a-z]+)$/, (_, region: string) => '_' + region.toUpperCase())}.lang`)
    : Number((options.metadata.pack as Record<string, unknown>)?.pack_format) < 3;
  return `${prefix}${oldCase ? 'zh_CN' : 'zh_cn'}.lang`;
}

async function previousLanguage(base: Archive | undefined, path: string): Promise<Record<string, string>> {
  const existing = base?.zip.file(path);
  if (!existing) return Object.create(null);
  const text = await existing.async('string');
  if (path.endsWith('.lang')) {
    const result = parseLang(text);
    if (result.skippedLines.length) throw new Error(`${path}：存在无法解析的旧式语言行（${result.skippedLines.join('、')}），请先修正原文件或导出独立资源包，避免合并时丢失内容。`);
    return result.values;
  }
  try { return parseLanguage(text, path); }
  catch {
    const result = parseLanguageTolerant(text, path);
    if (result.skippedKeys.length) throw new Error(`${path}：存在非字符串值，无法在保留原内容的同时合并。请先修正原文件或导出独立资源包。`);
    return result.values;
  }
}

export async function exportArchive(project: Project, options: ExportOptions, files: { mod?: Archive; pack?: Archive }): Promise<Uint8Array> {
  if (options.mode !== 'jar') {
    const errors = validateMetadata(options.metadata);
    if (errors.length) throw new Error(errors.join('\n'));
  }
  const selected = project.entries.filter(entry => entry.selected && resolveValue(entry).origin !== 'missing');
  if (!selected.length) throw new Error('请至少选择一条已有中文的条目。');
  const broken = selected.filter(entry => validateEntry(entry).length);
  if (broken.length) throw new Error(`选中条目有 ${broken.length} 项需要处理，请修正问题或取消选择后导出。首项：${broken[0].key}`);
  const base = options.mode === 'jar' ? files.mod : options.mode === 'merge' ? files.pack : undefined;
  if (options.mode === 'jar' && !base) throw new Error('需要重新选择原模组 JAR 才能改包；独立资源包不需要原包。');
  if (options.mode === 'merge' && !base) throw new Error('需要重新选择原资源包 ZIP 才能合并。');
  if (options.mode === 'jar' && base?.jarRestriction) throw new Error(base.jarRestriction);
  if (base) {
    for (const [path, entry] of Object.entries(base.zip.files)) {
      const original = (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName;
      if (original && original !== path) throw new Error('原包包含被归档库重命名的非标准路径，无法完整保留结构，请导出独立资源包。');
    }
  }
  // Reload independently so unchanged compressed entries can be reused without mutating the input.
  const zip = base ? await JSZip.loadAsync(base.data) : new JSZip();
  const byNamespace = new Map<string, Record<string, string>>();
  const outputPaths = new Map<string, string>();
  for (const entry of selected) {
    if (!byNamespace.has(entry.namespace)) {
      const path = languageOutputPath(entry.namespace, project, options, base);
      outputPaths.set(entry.namespace, path);
      const previous = await previousLanguage(base, path);
      byNamespace.set(entry.namespace, Object.assign(Object.create(null), previous));
    }
    byNamespace.get(entry.namespace)![entry.key] = resolveValue(entry).value;
  }
  // Old Chinese keys remain available even when no longer in the selected source.
  if (options.mode === 'new') {
    for (const entry of project.entries.filter(item => item.orphan)) {
      const map = byNamespace.get(entry.namespace);
      const value = resolveValue(entry);
      if (map && value.origin !== 'missing' && !Object.hasOwn(map, entry.key)) map[entry.key] = value.value;
    }
  }
  for (const [namespace, entries] of byNamespace) {
    const path = outputPaths.get(namespace)!;
    if (path.endsWith('.lang')) {
      try { zip.file(path, serializeLang(entries)); }
      catch (error) { throw new Error(`${path}：${(error as Error).message}`); }
    } else zip.file(path, JSON.stringify(entries, null, 2) + '\n');
  }
  if (options.mode !== 'jar') {
    // Keep original config bytes when the user has not changed the metadata.
    if (!base || JSON.stringify(base.metadata) !== JSON.stringify(options.metadata)) zip.file('pack.mcmeta', JSON.stringify(options.metadata, null, 2) + '\n');
    if (options.icon === null) zip.remove('pack.png');
    else if (options.icon) zip.file('pack.png', options.icon);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 }, comment: (base?.zip as JSZip & { comment?: string } | undefined)?.comment });
}
