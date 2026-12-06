import JSZip from 'jszip';
import type { Archive, Entry, ExportMode, ExportOptions, Project } from './types';
import { resolveValue } from './project';
import { parseLanguage } from './archives';
import { validateEntry } from './validation';
import { legacyLangPath, parseLang, serializeLang } from './langLegacy';
import { parseLanguageTolerant } from './tolerantJson';
import { targetLocaleOf } from './locales';
import { applyFtbQuestTranslations } from './ftbQuests';
import { applyPatchouliTranslations, archiveEntryValue, patchouliTargetPath } from './patchouli';

import { legacyMetadata, validateMetadata } from './versions';
export { TARGETS, defaultMetadata, validateMetadata, metadataSupports } from './versions';

export const EXPORT_MODE_NAMES: Record<ExportMode, string> = { new: '新建资源包', merge: '合入已有资源包', jar: '导出汉化 JAR', quests: '任务书配置 ZIP', cfpa: 'CFPA 社区布局' };
export type ExportAction = '新增' | '覆盖' | '保留';

/** 写入归档的条目：已勾选、有译文，且属于当前导出类型。 */
export function exportEntries(project: Project, mode: ExportOptions['mode']): Entry[] {
  return project.entries.filter(entry => entry.selected && resolveValue(entry).origin !== 'missing' && (mode === 'quests' ? !!entry.ftbQuest : !entry.ftbQuest));
}

/** 与原包中同一条目的目标语言比较，原包没有这个键时记为新增；任务书没有目标语言文件，改为与原文比较。 */
export function exportAction(entry: Entry, base: Archive | undefined, locale: string): ExportAction {
  const previous = entry.ftbQuest ? entry.source : base && archiveEntryValue(base, entry, locale);
  return previous === undefined ? '新增' : previous === resolveValue(entry).value ? '保留' : '覆盖';
}

export function exportSummary(project: Project, base?: Archive) {
  const locale = targetLocaleOf(project);
  return project.entries.filter(entry => entry.selected && resolveValue(entry).origin !== 'missing').map(entry => ({
    namespace: entry.namespace, key: entry.key, value: resolveValue(entry).value, action: exportAction(entry, base, locale),
  }));
}

/** 新建资源包时一并写入的旧版本条目：所在命名空间本次有写入、同一键没有被选中条目占用，且仍有译文。 */
export function carriedEntries(project: Project): Entry[] {
  const written = exportEntries(project, 'new').filter(entry => !entry.patchouli && !entry.ftbQuest);
  const namespaces = new Set(written.map(entry => entry.namespace));
  const keys = new Set(written.map(entry => JSON.stringify([entry.namespace, entry.key])));
  return project.entries.filter(entry => entry.orphan && !entry.patchouli && !entry.ftbQuest && namespaces.has(entry.namespace)
    && !keys.has(JSON.stringify([entry.namespace, entry.key])) && resolveValue(entry).origin !== 'missing');
}

function languageOutputPath(namespace: string, project: Project, options: ExportOptions, base?: Archive): string {
  const prefix = `assets/${namespace}/lang/`;
  const targetLocale = targetLocaleOf(project);
  // JARs follow their actual source files, independently of resource-pack metadata.
  const legacy = options.mode === 'jar'
    ? !base?.zip.file(`${prefix}${project.sourceLocale}.json`) && Object.keys(base?.zip.files || {}).some(path => {
      const match = legacyLangPath.exec(path);
      return match?.[1] === namespace && match[2].toLowerCase() === project.sourceLocale;
    })
    : legacyMetadata(options.metadata);
  if (!legacy) return `${prefix}${targetLocale}.json`;
  const paths = Object.entries(base?.zip.files || {}).filter(([path, file]) => {
    const match = legacyLangPath.exec(path);
    return !file.dir && match?.[1] === namespace && match[2].toLowerCase() === targetLocale;
  }).map(([path]) => path).sort();
  if (paths.length > 1) throw new Error(`${prefix}：存在多个大小写不同的目标语言 .lang 文件，请先合并为一个文件再导出，避免游戏加载结果不确定。`);
  if (paths.length) return paths[0];
  // Before 1.11 language filenames used region capitals; 1.11+ uses lowercase.
  const oldCase = options.mode === 'jar'
    ? !!base?.zip.file(`${prefix}${project.sourceLocale.replace(/_([a-z]+)$/, (_, region: string) => '_' + region.toUpperCase())}.lang`)
    : Number((options.metadata.pack as Record<string, unknown>)?.pack_format) < 3;
  return `${prefix}${oldCase ? targetLocale.replace(/_([a-z]+)$/, (_, region: string) => '_' + region.toUpperCase()) : targetLocale}.lang`;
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
  if (options.mode === 'new' || options.mode === 'merge') {
    const errors = validateMetadata(options.metadata);
    if (errors.length) throw new Error(errors.join('\n'));
  }
  const selected = exportEntries(project, options.mode);
  if (!selected.length) throw new Error(options.mode === 'quests' ? '请至少选择一条已有译文的任务书条目。' : '请至少选择一条已有译文的语言或手册条目；任务书请使用配置 ZIP 导出。');
  const broken = selected.filter(entry => validateEntry(entry, undefined, targetLocaleOf(project)).length);
  if (broken.length) throw new Error(`选中条目有 ${broken.length} 项需要处理，请修正问题或取消选择后导出。首项：${broken[0].key}`);
  if (options.mode === 'quests') {
    if (selected.some(entry => entry.orphan)) throw new Error('旧版本任务书条目不能回填到当前章节，请取消选择这些条目后导出。');
    const zip = new JSZip();
    const chapters = new Map<string, Record<string, string>>();
    for (const entry of selected) {
      const location = entry.ftbQuest!;
      if (!chapters.has(location.path)) chapters.set(location.path, Object.create(null));
      chapters.get(location.path)![location.pointer] = resolveValue(entry).value;
    }
    for (const [path, translations] of chapters) {
      const original = project.ftbQuests?.[path];
      if (original === undefined) throw new Error(path + '：任务缺少原始章节，请重新导入任务书。');
      try { zip.file(path, applyFtbQuestTranslations(original, translations)); }
      catch (error) { throw new Error(path + '：' + (error as Error).message); }
    }
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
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
  for (const entry of selected.filter(item => !item.patchouli)) {
    if (!byNamespace.has(entry.namespace)) {
      const path = languageOutputPath(entry.namespace, project, options, base);
      outputPaths.set(entry.namespace, path);
      const previous = await previousLanguage(base, path);
      byNamespace.set(entry.namespace, Object.assign(Object.create(null), previous));
    }
    byNamespace.get(entry.namespace)![entry.key] = resolveValue(entry).value;
  }
  // Old target-language keys remain available even when no longer in the selected source.
  if (options.mode === 'new') {
    for (const entry of carriedEntries(project)) byNamespace.get(entry.namespace)![entry.key] = resolveValue(entry).value;
  }
  for (const [namespace, entries] of byNamespace) {
    const path = outputPaths.get(namespace)!;
    if (path.endsWith('.lang')) {
      try { zip.file(path, serializeLang(entries)); }
      catch (error) { throw new Error(`${path}：${(error as Error).message}`); }
    } else zip.file(path, JSON.stringify(entries, null, 2) + '\n');
  }
  const handbooks = new Map<string, Record<string, string>>();
  for (const entry of selected.filter(item => item.patchouli)) {
    const location = entry.patchouli!;
    if (!handbooks.has(location.path)) handbooks.set(location.path, Object.create(null));
    handbooks.get(location.path)![location.pointer] = resolveValue(entry).value;
  }
  for (const [sourcePath, translations] of handbooks) {
    const path = patchouliTargetPath(sourcePath, targetLocaleOf(project));
    let document = (options.mode === 'new' ? project.patchouliPack?.[path] : undefined) ?? project.patchouli?.[path] ?? project.patchouli?.[sourcePath];
    const original = base?.zip.file(path);
    if (original) {
      try {
        const value: unknown = JSON.parse((await original.async('string')).replace(/^\uFEFF/, ''));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        document = value as Record<string, unknown>;
      } catch { throw new Error(`${path}：目标手册不是有效的 JSON 对象，请修正或导出独立资源包。`); }
    }
    if (!document) throw new Error(`${sourcePath}：任务缺少手册结构，请重新导入原模组。`);
    try { zip.file(path, JSON.stringify(applyPatchouliTranslations(document, translations), null, 2) + '\n'); }
    catch (error) { throw new Error(`${path}：${(error as Error).message}`); }
  }
  if (options.mode !== 'jar') {
    // Keep original config bytes when the user has not changed the metadata.
    if (!base || JSON.stringify(base.metadata) !== JSON.stringify(options.metadata)) zip.file('pack.mcmeta', JSON.stringify(options.metadata, null, 2) + '\n');
    if (options.icon === null) zip.remove('pack.png');
    else if (options.icon) zip.file('pack.png', options.icon);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 }, comment: (base?.zip as JSZip & { comment?: string } | undefined)?.comment });
}
