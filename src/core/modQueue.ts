import JSZip from 'jszip';
import type { Entry, Project } from './types';
import { resolveValue } from './project';
import { exportArchive } from './export';
import { targetLocaleOf } from './locales';
import { applyPatchouliTranslations, patchouliTargetPath } from './patchouli';
import { applyFtbQuestTranslations } from './ftbQuests';
import { parseLang, serializeLang } from './langLegacy';

export interface ModQueueItem {
  id: string;
  name: string;
  path: string;
  status: 'pending' | 'reading' | 'ready' | 'error' | 'cancelled';
  project?: Project;
  error?: string;
  selected: boolean;
}
export interface QueueInput { name: string; path: string; read(): Promise<File> }
export interface QueueConflict {
  id: string;
  path: string;
  description: string;
  choices: { itemId: string; name: string }[];
}

const modPath = /(?:^|\/)mods\/(?:[^/]+\/)*[^/]+\.jar$/i;
const contentPath = /(?:^|\/)(kubejs\/assets\/[a-z0-9_.-]+\/lang\/[a-z0-9_]+\.json|config\/ftbquests\/quests\/chapters\/[^/]+\.snbt)$/i;

function rawInput(file: File, path = file.name): QueueInput {
  return { name: file.name, path, read: async () => file };
}
function contentInput(name: string, path: string, files: { path: string; read(): Promise<Uint8Array> }[]): QueueInput {
  return { name, path, read: async () => {
    const zip = new JSZip();
    for (const file of files) zip.file(file.path, await file.read());
    const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    return new File([bytes], name, { type: 'application/zip' });
  } };
}

export async function discoverQueueInputs(files: File[]): Promise<QueueInput[]> {
  const inputs: QueueInput[] = [];
  const directoryContent = new Map<string, { path: string; read(): Promise<Uint8Array> }[]>();
  for (const file of files) {
    const relative = file.webkitRelativePath?.replaceAll('\\', '/');
    if (relative) {
      if (modPath.test(relative)) inputs.push(rawInput(file, relative));
      const match = contentPath.exec(relative);
      if (match) {
        const root = relative.slice(0, match.index + (relative[match.index] === '/' ? 1 : 0));
        if (!directoryContent.has(root)) directoryContent.set(root, []);
        directoryContent.get(root)!.push({ path: match[1], read: async () => new Uint8Array(await file.arrayBuffer()) });
      }
      continue;
    }
    if (!/\.zip$/i.test(file.name)) {
      if (/\.(jar|snbt)$/i.test(file.name)) inputs.push(rawInput(file));
      continue;
    }
    try {
      const zip = await JSZip.loadAsync(await file.arrayBuffer());
      const entries = Object.values(zip.files).filter(entry => !entry.dir);
      const jars = entries.filter(entry => modPath.test(entry.name) || /^[^/]+\.jar$/i.test(entry.name));
      const content = new Map<string, { path: string; read(): Promise<Uint8Array> }[]>();
      for (const entry of entries) {
        const match = contentPath.exec(entry.name);
        if (!match) continue;
        const root = entry.name.slice(0, match.index + (entry.name[match.index] === '/' ? 1 : 0));
        if (!content.has(root)) content.set(root, []);
        content.get(root)!.push({ path: match[1], read: () => entry.async('uint8array') });
      }
      for (const jar of jars) inputs.push({ name: jar.name.split('/').pop()!, path: `${file.name}/${jar.name}`, read: async () => new File([await jar.async('arraybuffer')], jar.name.split('/').pop()!, { type: 'application/java-archive' }) });
      for (const [root, documents] of content) inputs.push(contentInput(file.name.replace(/\.zip$/i, '') + '-文本.zip', file.name + '/' + root + '实例文本', documents));
      if (!jars.length && !content.size) inputs.push(rawInput(file));
    } catch {
      // Let the serial reader report this file while keeping the other inputs.
      inputs.push(rawInput(file));
    }
  }
  for (const [root, content] of directoryContent) inputs.push(contentInput((root.split('/').filter(Boolean).pop() || '实例') + '-文本.zip', root + '实例文本', content));
  return inputs;
}

function selectedEntries(project: Project) {
  return project.entries.filter(entry => entry.selected && resolveValue(entry).origin !== 'missing');
}
function languageId(project: Project, namespace: string, key: string) {
  return JSON.stringify(['language', targetLocaleOf(project), namespace, key]);
}
function fileId(path: string) { return JSON.stringify(['file', path]); }
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
function languageEntries(project: Project) {
  const selected = selectedEntries(project).filter(entry => !entry.patchouli && !entry.ftbQuest);
  const namespaces = new Set(selected.map(entry => entry.namespace));
  const identities = new Set(selected.map(entry => JSON.stringify([entry.namespace, entry.key])));
  return [...selected, ...project.entries.filter(entry => entry.orphan && !entry.patchouli && !entry.ftbQuest && namespaces.has(entry.namespace)
    && !identities.has(JSON.stringify([entry.namespace, entry.key])) && resolveValue(entry).origin !== 'missing')];
}

export function inspectQueueConflicts(items: ModQueueItem[]): QueueConflict[] {
  const groups = new Map<string, { path: string; description: string; variants: { itemId: string; name: string; value: string }[] }>();
  const add = (id: string, path: string, description: string, item: ModQueueItem, value: string) => {
    if (!groups.has(id)) groups.set(id, { path, description, variants: [] });
    groups.get(id)!.variants.push({ itemId: item.id, name: item.name, value });
  };
  for (const item of items.filter(item => item.selected && item.project)) {
    const project = item.project!;
    for (const entry of languageEntries(project)) add(languageId(project, entry.namespace, entry.key), `assets/${entry.namespace}/lang/${targetLocaleOf(project)} · ${entry.key}`, '同一命名空间和翻译键的原文或译文不同，选择本次采用的模组。', item, stable([entry.source, resolveValue(entry).value]));
    const handbooks = new Map<string, Record<string, string>>();
    const chapters = new Map<string, Record<string, string>>();
    for (const entry of selectedEntries(project)) {
      const location = entry.patchouli || entry.ftbQuest;
      if (!location) continue;
      const group = entry.patchouli ? handbooks : chapters;
      if (!group.has(location.path)) group.set(location.path, Object.create(null));
      group.get(location.path)![location.pointer] = resolveValue(entry).value;
    }
    for (const [sourcePath, translations] of handbooks) {
      const path = patchouliTargetPath(sourcePath, targetLocaleOf(project));
      const document = project.patchouliPack?.[path] ?? project.patchouli?.[path] ?? project.patchouli?.[sourcePath];
      const rendered = document ? applyPatchouliTranslations(document, translations) : { missing: sourcePath };
      add(fileId(path), path, '手册输出文件的正文或结构不同；选择来源会采用该模组的整份文件。需要保留两边修改时请先逐包校对。', item, stable(rendered));
    }
    for (const [path, translations] of chapters) {
      const source = project.ftbQuests?.[path];
      add(fileId(path), path, '同一路径的任务书章节不同，请选择完整章节的来源。', item, source === undefined ? '' : applyFtbQuestTranslations(source, translations));
    }
  }
  return [...groups].filter(([, group]) => new Set(group.variants.map(item => item.value)).size > 1)
    .map(([id, group]) => ({ id, path: group.path, description: group.description, choices: group.variants.map(({ itemId, name }) => ({ itemId, name })) }));
}

function hasOutput(project: Project, quests: boolean) {
  return selectedEntries(project).some(entry => quests ? !!entry.ftbQuest : !entry.ftbQuest);
}

export async function exportQueue(items: ModQueueItem[], options: { mode: 'combined' | 'separate'; metadata: Record<string, unknown>; choices?: Record<string, string> }): Promise<Uint8Array> {
  const selected = items.filter(item => item.selected && item.project);
  if (!selected.length) throw new Error('请先选择已经读取成功的模组。');
  const zip = new JSZip();
  let outputs = 0;
  if (options.mode === 'separate') {
    for (const [index, item] of selected.entries()) {
      const project = item.project!;
      const prefix = `${index + 1}-${item.name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')}`;
      if (hasOutput(project, false)) {
        zip.file(prefix + '-资源包.zip', await exportArchive(project, { mode: 'new', metadata: options.metadata }, {}));
        outputs++;
      }
      if (hasOutput(project, true)) {
        zip.file(prefix + '-任务书配置.zip', await exportArchive(project, { mode: 'quests', metadata: {} }, {}));
        outputs++;
      }
    }
  } else {
    if (new Set(selected.map(item => targetLocaleOf(item.project!))).size !== 1) throw new Error('合并资源包需要相同的目标语言，请分别选择后导出。');
    const resourceItems = selected.map(item => ({ ...item, project: { ...item.project!, entries: item.project!.entries.map(entry => ({ ...entry, selected: entry.selected && !entry.ftbQuest })) } }));
    const conflicts = inspectQueueConflicts(resourceItems);
    for (const conflict of conflicts) if (!conflict.choices.some(choice => choice.itemId === options.choices?.[conflict.id])) throw new Error(`输出冲突尚未选择来源：${conflict.path}`);
    const conflictIds = new Set(conflicts.map(conflict => conflict.id));
    const languages = new Map<string, Record<string, string>>();
    for (const item of resourceItems) {
      const project = item.project!;
      if (!hasOutput(project, false)) continue;
      const archive = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: options.metadata }, {}));
      outputs++;
      for (const entry of Object.values(archive.files).filter(entry => !entry.dir && entry.name !== 'pack.mcmeta')) {
        const match = /^assets\/([^/]+)\/lang\/([^/]+)\.(json|lang)$/.exec(entry.name);
        if (match) {
          const text = await entry.async('string');
          const values: Record<string, string> = match[3] === 'lang' ? parseLang(text).values : JSON.parse(text);
          if (!languages.has(entry.name)) languages.set(entry.name, Object.create(null));
          const merged = languages.get(entry.name)!;
          for (const [key, value] of Object.entries(values)) {
            const id = languageId(project, match[1], key);
            if (!conflictIds.has(id) || options.choices?.[id] === item.id) merged[key] = value;
          }
        } else {
          const id = fileId(entry.name);
          if (!conflictIds.has(id) || options.choices?.[id] === item.id) zip.file(entry.name, await entry.async('uint8array'));
        }
      }
    }
    for (const [path, entries] of languages) zip.file(path, path.endsWith('.lang') ? serializeLang(entries) : JSON.stringify(entries, null, 2) + '\n');
    zip.file('pack.mcmeta', JSON.stringify(options.metadata, null, 2) + '\n');
  }
  if (!outputs) throw new Error(options.mode === 'combined' ? '当前没有可导出的语言或手册译文；任务书请使用分包导出。' : '当前所选模组没有可导出的译文。');
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
