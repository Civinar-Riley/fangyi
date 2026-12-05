import JSZip from 'jszip';
import type { Archive, ArchiveIssue, ModInfo } from './types';
import { legacyLangPath, parseLang } from './langLegacy';
import { duplicateLanguageKeys, parseLanguageTolerant } from './tolerantJson';
import { patchouliPath, readPatchouli } from './patchouli';
import { extractFtbQuestStrings, ftbQuestPath, type FtbQuestFiles } from './ftbQuests';
import { TARGET_LOCALES } from './locales';

const languagePath = /^assets\/([a-z0-9_.-]+)\/lang\/([a-z0-9_-]+)\.json$/;
const kubeJsLangPath = /^kubejs\/assets\/([a-z0-9_.-]+)\/lang\/([a-z0-9_-]+)\.json$/;
const cleanText = (text: string) => text.replace(/^\uFEFF/, '');
const plainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseLanguage(text: string, path: string): Record<string, string> {
  const input = cleanText(text);
  let parsed: unknown;
  try { parsed = JSON.parse(input); }
  catch (error) { throw new Error(`${path}：JSON 格式有误，${(error as Error).message}`); }
  if (!plainObject(parsed)) throw new Error(`${path}：语言文件必须是“翻译键 → 字符串”的对象。`);
  for (const key of duplicateLanguageKeys(input)) {
    throw new Error(`${path}：翻译键“${key}”重复，请修正后重新导入，避免静默丢失译文。`);
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') throw new Error(`${path}：翻译键“${key}”的值不是字符串。`);
  }
  return parsed as Record<string, string>;
}

async function modInformation(zip: JSZip, fileName: string, issues: ArchiveIssue[]): Promise<ModInfo> {
  const info: ModInfo = { name: fileName.replace(/\.(jar|zip|snbt)$/i, ''), version: '未识别', minecraft: '未识别，请选择目标版本', loader: '未识别' };
  const fabric = zip.file('fabric.mod.json');
  if (fabric) {
    try {
      const data = JSON.parse(cleanText(await fabric.async('string')));
      info.name = typeof data.name === 'string' ? data.name : data.id || info.name;
      info.version = String(data.version || info.version);
      info.minecraft = Array.isArray(data.depends?.minecraft) ? data.depends.minecraft.join(' 或 ') : String(data.depends?.minecraft || info.minecraft);
      info.loader = 'Fabric';
    } catch { issues.push({ path: 'fabric.mod.json', message: '模组信息无法解析，请自行核对模组和游戏版本。' }); }
  }
  for (const path of ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml']) {
    const file = zip.file(path);
    if (!file) continue;
    const text = await file.async('string');
    const main = text.split(/\[\[mods\]\]/)[1]?.split(/\n\s*\[/)[0] || text;
    const field = (block: string, name: string) => block.match(new RegExp(`^\\s*${name}\\s*=\\s*["']([^"']*)["']`, 'm'))?.[1];
    info.name = field(main, 'displayName') || field(main, 'modId') || info.name;
    const version = field(main, 'version');
    if (version && !version.includes('${')) info.version = version;
    info.loader = path.includes('neoforge') ? 'NeoForge' : 'Forge';
    const dependencies = text.split(/\[\[dependencies\.[^\]]+\]\]/).slice(1);
    for (const dependency of dependencies) {
      if (field(dependency, 'modId') === 'minecraft') info.minecraft = field(dependency, 'versionRange') || info.minecraft;
    }
    if (version?.includes('${')) {
      const manifest = await zip.file('META-INF/MANIFEST.MF')?.async('string');
      info.version = manifest?.match(/^Implementation-Version:\s*(.+)$/m)?.[1]?.trim() || info.version;
    }
    break;
  }
  return info;
}

export async function readArchive(file: File | { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }, kind: 'mod' | 'pack'): Promise<Archive> {
  if (kind === 'mod' ? !/\.(jar|zip|snbt)$/i.test(file.name) : !/\.zip$/i.test(file.name)) {
    throw new Error(kind === 'mod' ? '请选择模组 JAR、包含任务书或 KubeJS 语言资源的 ZIP，或单个章节 SNBT 文件。' : '已有资源包只接收 ZIP 文件。');
  }
  let zip: JSZip;
  let data: ArrayBuffer;
  try {
    data = await file.arrayBuffer();
    if (kind === 'mod' && /\.snbt$/i.test(file.name)) {
      zip = new JSZip();
      zip.file('config/ftbquests/quests/chapters/' + file.name.replace(/\.snbt$/i, '.snbt'), data);
      data = await zip.generateAsync({ type: 'arraybuffer' });
    } else zip = await JSZip.loadAsync(data);
  } catch { throw new Error('这个文件无法读取，请检查文件是否完整，ZIP/JAR 是否加密。'); }
  const languages: Archive['languages'] = Object.create(null);
  const kubejs: NonNullable<Archive['kubejs']> = Object.create(null);
  const issues: ArchiveIssue[] = [];
  const modernLanguagePath = (path: string) => languagePath.test(path) || kind === 'mod' && kubeJsLangPath.test(path);
  const languageFiles = Object.entries(zip.files).filter(([path, entry]) => !entry.dir && (modernLanguagePath(path) || legacyLangPath.test(path)));
  // Prefer modern JSON when both generations ship a locale; do not depend on ZIP order.
  languageFiles.sort(([a], [b]) => Number(modernLanguagePath(a)) - Number(modernLanguagePath(b)) || (a < b ? -1 : a > b ? 1 : 0));
  const loadedPaths = new Map<string, string>();
  let languageConflict = '';
  for (const [path, entry] of languageFiles) {
    const legacy = legacyLangPath.exec(path);
    const kubeJs = kubeJsLangPath.exec(path);
    const [, namespace, rawLocale] = legacy || kubeJs || languagePath.exec(path)!;
    const locale = legacy ? rawLocale.toLowerCase() : rawLocale;
    try {
      const text = await entry.async('string');
      let values: Record<string, string>;
      if (legacy) {
        const result = parseLang(text);
        values = result.values;
        for (const issue of result.issues) issues.push({ path, message: `第 ${issue.line} 行：${issue.message}` });
      } else {
        try { values = parseLanguage(text, path); }
        catch {
          const result = parseLanguageTolerant(text, path);
          values = result.values;
          for (const message of result.repairs) issues.push({ path, message });
        }
      }
      const id = entryId(namespace, locale);
      const previous = loadedPaths.get(id);
      const existing = languages[namespace]?.[locale];
      const kubeJsKeys = Object.keys(values);
      const mixed = previous && (kubeJs || kubejs[namespace]?.[locale]);
      if (mixed && existing) {
        const key = Object.keys(values).find(key => Object.hasOwn(existing, key) && existing[key] !== values[key]);
        if (key !== undefined) {
          languageConflict = `${path}：KubeJS 与普通语言资源的 ${namespace} / ${locale} / ${key} 内容冲突，请分别导入或先统一原文，不能静默覆盖。`;
          continue;
        }
        values = Object.assign(Object.create(null), existing, values);
      } else if (previous) issues.push({ path, message: `同一语言存在多个文件，已采用 ${path}，未采用 ${previous}；原包文件仍保留。` });
      if (kubeJs) {
        kubejs[namespace] ||= Object.create(null);
        kubejs[namespace][locale] = kubeJsKeys;
      }
      loadedPaths.set(id, path);
      languages[namespace] ||= Object.create(null);
      languages[namespace][locale] = values;
    } catch (error) { issues.push({ path, message: (error as Error).message }); }
  }
  if (languageConflict) throw new Error(languageConflict);
  const ftbQuests: FtbQuestFiles = Object.create(null);
  if (kind === 'mod') for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || !ftbQuestPath.test(path)) continue;
    try {
      const text = await file.async('string');
      if (extractFtbQuestStrings(text).length) ftbQuests[path] = text;
      else issues.push({ path, message: '任务书没有受支持的标题、简述或描述文本；语言引用应通过对应语言文件处理。' });
    } catch (error) { issues.push({ path, message: `任务书无法读取：${(error as Error).message}` }); }
  }
  let metadata: Record<string, unknown> | undefined;
  if (zip.file('pack.mcmeta')) {
    try {
      const value: unknown = JSON.parse(cleanText(await zip.file('pack.mcmeta')!.async('string')));
      if (!plainObject(value)) throw new Error();
      metadata = value;
    } catch { issues.push({ path: 'pack.mcmeta', message: '资源包配置无法解析，请在导出前修正高级配置。' }); }
  } else if (kind === 'pack') throw new Error('ZIP 根目录没有 pack.mcmeta。请选择完整资源包，而不是外层文件夹压缩包。');
  const info = await modInformation(zip, file.name, issues);
  let jarRestriction: string | undefined = /\.jar$/i.test(file.name) ? undefined : '当前输入不是模组 JAR，请按内容类型导出资源包或任务书配置 ZIP。';
  if (Object.keys(zip.files).some(path => /^META-INF\/.*\.(SF|RSA|DSA|EC)$/i.test(path) || /^META-INF\/SIG-/i.test(path))) {
    jarRestriction = '该 JAR 包含签名，修改语言文件会使签名失效。请导出独立资源包。';
  }
  const manifest = await zip.file('META-INF/MANIFEST.MF')?.async('string');
  if (manifest && /(?:^|\n)[\w-]*Digest(?:-[\w-]+)?:/i.test(manifest)) jarRestriction = 'JAR 清单包含签名摘要，不能可靠改包。请导出独立资源包。';
  if (Object.keys(zip.files).some(path => /^META-INF\/versions\/.*\/assets\//i.test(path))) jarRestriction = '该 JAR 包含多版本语言资源，首版不能可靠改包。请导出独立资源包。';
  const patchouli = await readPatchouli(zip, issues);
  const handbookPaths = Object.keys(patchouli).map(path => patchouliPath.exec(path)!);
  const namespaces = [...new Set([...Object.keys(languages), ...handbookPaths.map(match => match[1]), ...(Object.keys(ftbQuests).length ? ['ftbquests'] : [])])].sort();
  return {
    zip, data, fileName: file.name, size: file.size, languages, kubejs, patchouli, ftbQuests: Object.keys(ftbQuests).length ? ftbQuests : undefined, namespaces, issues, info, metadata, jarRestriction,
    locales: [...new Set([...Object.values(languages).flatMap(locales => Object.keys(locales)), ...handbookPaths.map(match => match[3])])].sort(),
  };
}

export function sourceLocales(archive: Archive): string[] {
  return [...new Set([...archive.locales, ...(Object.keys(archive.ftbQuests || {}).length ? TARGET_LOCALES.map(item => item.value) : [])])].sort();
}

export const readMod = (file: File) => readArchive(file, 'mod');
export const readPack = (file: File) => readArchive(file, 'pack');
export const entryId = (namespace: string, key: string) => JSON.stringify([namespace, key]);
