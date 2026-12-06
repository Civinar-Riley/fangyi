import JSZip from 'jszip';
import type { Archive, ModInfo, Project } from './types';
import { defaultMetadata, exportArchive } from './export';
import { legacyLangPath } from './langLegacy';
import { parseLanguageTolerant } from './tolerantJson';
import { patchouliPath, patchouliTargetPath } from './patchouli';

/** CFPA 仓库 main 分支 projects/assets/<项目名称>/ 下现行的版本目录，2026-12-06 核对。 */
export const CFPA_VERSIONS = ['1.12.2', '1.16', '1.16-fabric', '1.18', '1.18-fabric', '1.19', '1.20', '1.20-fabric', '1.21', '1.21-fabric', '26.1', '26.1-fabric'] as const;

export const validCfpaSlug = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);

/** 社区仓库用模组在 CurseForge 或 Modrinth 的项目名称作文件夹名，这里只能按命名空间预填，须由用户改成实际名称。 */
export function cfpaSlugFor(project: Pick<Project, 'namespaces'>): string {
  return project.namespaces.find(namespace => namespace !== 'ftbquests')?.toLowerCase() || '1UNKNOWN';
}

/** 社区仓库维护的版本目录：[Forge / NeoForge 目录, Fabric 目录]；1.12.2 不区分加载器，1.19 没有维护 Fabric 目录。 */
const VERSIONS: Record<number, readonly [string, string?]> = { 12: ['1.12.2', '1.12.2'], 16: ['1.16', '1.16-fabric'], 18: ['1.18', '1.18-fabric'], 19: ['1.19'], 20: ['1.20', '1.20-fabric'], 21: ['1.21', '1.21-fabric'] };

/** 按模组声明的 Minecraft 版本和加载器预选版本目录；声明无法识别或社区没有对应目录时留空。 */
export function cfpaVersionFor(mod: Pick<ModInfo, 'minecraft' | 'loader'>): string {
  const match = /(\d+)\.(\d+)/.exec(mod.minecraft);
  if (!match) return '';
  const folders = Number(match[1]) >= 26 ? [`${match[1]}.1`, `${match[1]}.1-fabric`] as const : VERSIONS[Number(match[2])];
  if (!folders) return '';
  // Fabric only has its own directory where the repository maintains one.
  return mod.loader === 'Fabric' ? folders[1] || '' : folders[0];
}

/** 普通资源和 KubeJS 可共同提供同一语言；单个来源原样复制，多来源按导入时的规则合并。 */
async function sourceLanguageFile(mod: Archive, namespace: string, locale: string): Promise<{ bytes: Uint8Array; extension: string } | undefined> {
  const files = Object.entries(mod.zip.files).filter(([, entry]) => !entry.dir);
  const modern = [`assets/${namespace}/lang/${locale}.json`, `kubejs/assets/${namespace}/lang/${locale}.json`]
    .flatMap(path => { const file = mod.zip.file(path); return file ? [file] : []; });
  if (modern.length === 1) return { bytes: await modern[0].async('uint8array'), extension: 'json' };
  if (modern.length > 1) {
    const values: Record<string, string> = Object.create(null);
    for (const file of modern) {
      const parsed = parseLanguageTolerant(await file.async('string'), file.name);
      if (parsed.skippedKeys.length) throw new Error(`${file.name}：存在非字符串值，无法完整合并源语言文件，请先修正。`);
      for (const [key, value] of Object.entries(parsed.values)) {
        if (Object.hasOwn(values, key) && values[key] !== value) throw new Error(`${file.name}：源语言键 ${key} 内容冲突，请先统一原文。`);
        values[key] = value;
      }
    }
    return { bytes: new TextEncoder().encode(JSON.stringify(values, null, 2) + '\n'), extension: 'json' };
  }
  const legacy = files.filter(([path]) => {
    const match = legacyLangPath.exec(path);
    return !!match && match[1] === namespace && match[2].toLowerCase() === locale;
  });
  if (legacy.length > 1) throw new Error(`assets/${namespace}/lang/：存在多个大小写不同的 ${locale} .lang 文件，请先合并为一个文件再导出。`);
  return legacy.length ? { bytes: await legacy[0][1].async('uint8array'), extension: 'lang' } : undefined;
}

export interface CfpaOptions { slug: string; version: string }

/** CFPA 社区仓库 main 分支的目录：projects/assets/<项目名称>/<Minecraft 版本>/<命名空间>/…，并附上原模组的源语言文件；不含 pack.mcmeta。 */
export async function exportCfpa(project: Project, options: CfpaOptions, mod: Archive): Promise<Uint8Array> {
  if (!validCfpaSlug(options.slug)) throw new Error('CFPA 项目名称只能使用字母、数字、点、下划线和连字符，并以字母或数字开头。');
  const metadata = project.legacyLanguage ? { pack: { pack_format: 3, description: '' } } : defaultMetadata();
  // Keys left over from earlier mod versions do not belong in a community submission.
  const current = { ...project, entries: project.entries.filter(entry => !entry.orphan) };
  const pack = await JSZip.loadAsync(await exportArchive(current, { mode: 'new', metadata }, {}));
  const zip = new JSZip();
  const root = `projects/assets/${options.slug}/${options.version}/`;
  const namespaces = new Set<string>();
  const languageNamespaces = new Set<string>();
  const source = project.sourceLocale;
  const locales = source === 'en_us' ? [source] : [source, 'en_us'];
  for (const [path, file] of Object.entries(pack.files)) {
    if (file.dir || path === 'pack.mcmeta') continue;
    const namespace = /^assets\/([a-z0-9_.-]+)\//.exec(path)?.[1];
    if (namespace) namespaces.add(namespace);
    if (/^assets\/[^/]+\/lang\//.test(path) && namespace) languageNamespaces.add(namespace);
    zip.file(root + path.slice('assets/'.length), await file.async('uint8array'));
    // 手册本身也是源语言材料；纯手册模组不要求另有 lang 文件。
    if (patchouliPath.test(path)) {
      for (const locale of locales) {
        const sourcePath = patchouliTargetPath(path, locale);
        const original = mod.zip.file(sourcePath);
        if (!original && locale === source) throw new Error(`${sourcePath}：原模组中没有对应的源语言手册，请重新选择原模组并核对。`);
        if (original) zip.file(root + sourcePath.slice('assets/'.length), await original.async('uint8array'));
      }
    }
  }
  for (const namespace of namespaces) {
    for (const locale of locales) {
      const original = await sourceLanguageFile(mod, namespace, locale);
      if (!original && locale === source && languageNamespaces.has(namespace)) throw new Error(`${namespace}：原模组中没有 ${source} 语言文件，无法附上 CFPA 要求的原语言文件。请重新选择原模组并核对。`);
      if (original) zip.file(`${root}${namespace}/lang/${locale.toLowerCase()}.${original.extension}`, original.bytes);
    }
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
