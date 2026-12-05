import JSZip from 'jszip';
import type { Archive, ArchiveIssue, ModInfo } from './types';
import { legacyLangPath, parseLang } from './langLegacy';
import { duplicateLanguageKeys, parseLanguageTolerant } from './tolerantJson';
import { patchouliPath, readPatchouli } from './patchouli';

const languagePath = /^assets\/([a-z0-9_.-]+)\/lang\/([a-z0-9_-]+)\.json$/;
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
  const info: ModInfo = { name: fileName.replace(/\.jar$/i, ''), version: '未识别', minecraft: '未识别，请选择目标版本', loader: '未识别' };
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
  if (!file.name.toLowerCase().endsWith(kind === 'mod' ? '.jar' : '.zip')) {
    throw new Error(kind === 'mod' ? '请选择 Java 版模组 JAR 文件。' : '已有资源包只接收 ZIP 文件。');
  }
  let zip: JSZip;
  let data: ArrayBuffer;
  try { data = await file.arrayBuffer(); zip = await JSZip.loadAsync(data); }
  catch { throw new Error('这个文件无法作为 ZIP/JAR 读取，请检查文件是否完整、是否加密。'); }
  const languages: Archive['languages'] = Object.create(null);
  const issues: ArchiveIssue[] = [];
  const languageFiles = Object.entries(zip.files).filter(([path, entry]) => !entry.dir && (languagePath.test(path) || legacyLangPath.test(path)));
  // Prefer modern JSON when both generations ship a locale; do not depend on ZIP order.
  languageFiles.sort(([a], [b]) => Number(languagePath.test(a)) - Number(languagePath.test(b)) || (a < b ? -1 : a > b ? 1 : 0));
  const loadedPaths = new Map<string, string>();
  for (const [path, entry] of languageFiles) {
    const legacy = legacyLangPath.exec(path);
    const [, namespace, rawLocale] = legacy || languagePath.exec(path)!;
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
      if (previous) issues.push({ path, message: `同一语言存在多个文件，已采用 ${path}，未采用 ${previous}；原包文件仍保留。` });
      loadedPaths.set(id, path);
      languages[namespace] ||= Object.create(null);
      languages[namespace][locale] = values;
    } catch (error) { issues.push({ path, message: (error as Error).message }); }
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
  let jarRestriction: string | undefined;
  if (Object.keys(zip.files).some(path => /^META-INF\/.*\.(SF|RSA|DSA|EC)$/i.test(path) || /^META-INF\/SIG-/i.test(path))) {
    jarRestriction = '该 JAR 包含签名，修改语言文件会使签名失效。请导出独立资源包。';
  }
  const manifest = await zip.file('META-INF/MANIFEST.MF')?.async('string');
  if (manifest && /(?:^|\n)[\w-]*Digest(?:-[\w-]+)?:/i.test(manifest)) jarRestriction = 'JAR 清单包含签名摘要，不能可靠改包。请导出独立资源包。';
  if (Object.keys(zip.files).some(path => /^META-INF\/versions\/.*\/assets\//i.test(path))) jarRestriction = '该 JAR 包含多版本语言资源，首版不能可靠改包。请导出独立资源包。';
  const patchouli = await readPatchouli(zip, issues);
  const handbookPaths = Object.keys(patchouli).map(path => patchouliPath.exec(path)!);
  const namespaces = [...new Set([...Object.keys(languages), ...handbookPaths.map(match => match[1])])].sort();
  return {
    zip, data, fileName: file.name, size: file.size, languages, patchouli, namespaces, issues, info, metadata, jarRestriction,
    locales: [...new Set([...Object.values(languages).flatMap(locales => Object.keys(locales)), ...handbookPaths.map(match => match[3])])].sort(),
  };
}

export const readMod = (file: File) => readArchive(file, 'mod');
export const readPack = (file: File) => readArchive(file, 'pack');
export const entryId = (namespace: string, key: string) => JSON.stringify([namespace, key]);
