import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { discoverQueueInputs, exportQueue, inspectQueueConflicts, type ModQueueItem, type QueueInput } from '../src/core/modQueue';
import { ModImportQueue } from '../src/services/modImportQueue';
import { readMod } from '../src/core/archives';
import { createProject } from '../src/core/project';
import { defaultMetadata } from '../src/core/versions';

async function file(files: Record<string, unknown>, name = 'example.jar') {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value));
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], name);
}
async function mod(namespace: string, source = 'Source', translation = '译文', name = namespace + '.jar') {
  return file({ [`assets/${namespace}/lang/en_us.json`]: { same: source }, ...(translation ? { [`assets/${namespace}/lang/zh_cn.json`]: { same: translation } } : {}) }, name);
}
async function item(input: File): Promise<ModQueueItem> {
  return { id: crypto.randomUUID(), name: input.name, path: input.name, status: 'ready', selected: true, project: createProject(await readMod(input), 'en_us') };
}
const options = { sourceLocale: 'en_us', targetLocale: 'zh_cn', onItem: () => {}, onState: () => {} };
function input(value: File): QueueInput { return { name: value.name, path: value.name, read: async () => value }; }
const metadata = defaultMetadata();

it('三个模组串行读取，坏包失败不影响另外两个项目和命名空间', async () => {
  const inputs = await discoverQueueInputs([await mod('first'), new File(['broken'], 'broken.jar'), await mod('second')]);
  const queue = new ModImportQueue(inputs, options);
  await queue.start();
  expect(queue.items.map(item => item.status)).toEqual(['ready', 'error', 'ready']);
  expect(queue.items[1].error).toContain('broken.jar');
  const zip = await JSZip.loadAsync(await exportQueue(queue.items, { mode: 'combined', metadata }));
  expect(JSON.parse(await zip.file('assets/first/lang/zh_cn.json')!.async('string'))).toEqual({ same: '译文' });
  expect(JSON.parse(await zip.file('assets/second/lang/zh_cn.json')!.async('string'))).toEqual({ same: '译文' });
});

it('暂停后不读取下一个包，继续后才启动下一项', async () => {
  const first = await mod('first');
  const second = await mod('second');
  let release!: (value: File) => void;
  let secondReads = 0;
  const queue = new ModImportQueue([
    { name: first.name, path: first.name, read: () => new Promise(resolve => { release = resolve; }) },
    { name: second.name, path: second.name, read: async () => { secondReads++; return second; } },
  ], options);
  const running = queue.start();
  queue.pause(); release(first); await running;
  expect(queue.items[0].status).toBe('ready');
  expect(secondReads).toBe(0);
  queue.resume();
  await expect.poll(() => queue.items[1].status).toBe('ready');
  expect(secondReads).toBe(1);
});

it('取消读取后丢弃晚到结果，未启动文件不会被读取', async () => {
  const value = await mod('first');
  let release!: (value: File) => void;
  let reads = 0;
  const queue = new ModImportQueue([
    { name: value.name, path: value.name, read: () => new Promise(resolve => { release = resolve; }) },
    { name: 'second.jar', path: 'second.jar', read: async () => { reads++; return value; } },
  ], options);
  const running = queue.start(); queue.cancel(); release(value); await running;
  expect(queue.items.map(item => item.status)).toEqual(['cancelled', 'cancelled']);
  expect(queue.items.every(item => !item.project)).toBe(true);
  expect(reads).toBe(0);
});

it('仅重试失败项，已成功模组不会重新读取或失去修改', async () => {
  const good = await mod('first');
  let failed = true;
  let goodReads = 0;
  const queue = new ModImportQueue([
    { name: 'first.jar', path: 'first.jar', read: async () => { goodReads++; return good; } },
    { name: 'retry.jar', path: 'retry.jar', read: async () => { if (failed) throw new Error('暂时无法读取'); return good; } },
  ], options);
  await queue.start();
  queue.items[0].project!.entries[0].manual = '人工校对';
  failed = false; await queue.retry(queue.items[1].id);
  expect(queue.items.map(item => item.status)).toEqual(['ready', 'ready']);
  expect(queue.items[0].project!.entries[0].manual).toBe('人工校对');
  expect(goodReads).toBe(1);
});

it('缺少确认的源语言时独立报错，不静默改用其他语言', async () => {
  const queue = new ModImportQueue([input(await file({ 'assets/example/lang/de_de.json': { key: 'Quelle' } }))], options);
  await queue.start();
  expect(queue.items[0].status).toBe('error');
  expect(queue.items[0].error).toContain('en_us');
});

it('整合包只发现 mods、根级 JAR 和支持的实例文本，不读取库或执行脚本', async () => {
  const jar = new Uint8Array(await (await mod('first')).arrayBuffer());
  const pack = await file({ 'overrides/mods/first.jar': jar, 'libraries/ignored.jar': jar, 'overrides/kubejs/assets/example/lang/en_us.json': { key: 'Widget' }, 'overrides/kubejs/server_scripts/ignored.js': 'throw new Error("never execute")', 'manifest.json': { files: [{ projectID: 1 }] } }, 'pack.zip');
  const inputs = await discoverQueueInputs([pack]);
  expect(inputs).toHaveLength(2);
  expect(inputs[0].path).toBe('pack.zip/overrides/mods/first.jar');
  const queue = new ModImportQueue(inputs, options); await queue.start();
  expect(queue.items.every(item => item.status === 'ready')).toBe(true);
  expect(queue.items[1].project!.entries[0].kubejs).toBe(true);
});

it('所选目录只发现 mods JAR，并将同实例的任务书和 KubeJS 聚合', async () => {
  const jar = await mod('directory');
  Object.defineProperty(jar, 'webkitRelativePath', { value: 'game/versions/one/mods/example.jar' });
  const ignored = await mod('ignored');
  Object.defineProperty(ignored, 'webkitRelativePath', { value: 'game/libraries/ignored.jar' });
  const language = new File([JSON.stringify({ key: 'Widget' })], 'en_us.json');
  Object.defineProperty(language, 'webkitRelativePath', { value: 'game/versions/one/kubejs/assets/example/lang/en_us.json' });
  const chapter = new File(['{id:"CHAPTER",title:"Chapter",quests:[]}'], 'start.snbt');
  Object.defineProperty(chapter, 'webkitRelativePath', { value: 'game/versions/one/config/ftbquests/quests/chapters/start.snbt' });
  const inputs = await discoverQueueInputs([jar, ignored, language, chapter]);
  expect(inputs).toHaveLength(2);
  const queue = new ModImportQueue(inputs, options); await queue.start();
  expect(queue.items.every(item => item.status === 'ready')).toBe(true);
  expect(queue.items[1].project!.entries).toHaveLength(2);
});

it('不同命名空间的同名键合并保留，完全相同的重复条目不报冲突', async () => {
  const first = await item(await mod('first'));
  const second = await item(await mod('second'));
  const duplicate = await item(await mod('first'));
  expect(inspectQueueConflicts([first, second, duplicate])).toEqual([]);
  const zip = await JSZip.loadAsync(await exportQueue([first, second, duplicate], { mode: 'combined', metadata }));
  expect(zip.file('assets/first/lang/zh_cn.json')).not.toBeNull();
  expect(zip.file('assets/second/lang/zh_cn.json')).not.toBeNull();
});

it('同命名空间的不同原文或译文必须先选来源，再按键合并其他条目', async () => {
  const first = await item(await mod('example', 'First source', '第一份译文', 'first.jar'));
  const second = await item(await file({ 'assets/example/lang/en_us.json': { same: 'Second source', extra: 'Extra' }, 'assets/example/lang/zh_cn.json': { same: '第二份译文', extra: '新增条目' } }, 'second.jar'));
  const conflicts = inspectQueueConflicts([first, second]);
  expect(conflicts).toHaveLength(1);
  await expect(exportQueue([first, second], { mode: 'combined', metadata })).rejects.toThrow('冲突');
  const zip = await JSZip.loadAsync(await exportQueue([first, second], { mode: 'combined', metadata, choices: { [conflicts[0].id]: first.id } }));
  expect(JSON.parse(await zip.file('assets/example/lang/zh_cn.json')!.async('string'))).toEqual({ same: '第一份译文', extra: '新增条目' });
});

it('同一手册输出路径的结构差异需选择整份文件，不静默覆盖配方', async () => {
  const path = 'assets/example/patchouli_books/guide/en_us/entries/start.json';
  const make = async (recipe: string) => {
    const current = await item(await file({ [path]: { name: 'Guide', pages: [{ type: 'patchouli:crafting', recipe }] } }));
    current.project!.entries.forEach(entry => { entry.manual = '指南'; });
    return current;
  };
  const first = await make('example:first'); const second = await make('example:second');
  const [conflict] = inspectQueueConflicts([first, second]);
  expect(conflict.path).toContain('zh_cn/entries/start.json');
  const zip = await JSZip.loadAsync(await exportQueue([first, second], { mode: 'combined', metadata, choices: { [conflict.id]: second.id } }));
  const document = JSON.parse(await zip.file(conflict.path)!.async('string'));
  expect(document.pages[0].recipe).toBe('example:second');
});

it('分包导出用不同文件名隔离同名模组，任务书只输出配置 ZIP', async () => {
  const first = await item(await mod('first', 'First', '第一份', 'same.jar'));
  const second = await item(await mod('second', 'Second', '第二份', 'same.jar'));
  const chapterPath = 'config/ftbquests/quests/chapters/start.snbt';
  const quest = await item(await file({ [chapterPath]: '{id:"CHAPTER",title:"Chapter",quests:[]}' }, 'quest.zip'));
  quest.project!.entries[0].manual = '章节';
  const zip = await JSZip.loadAsync(await exportQueue([first, second, quest], { mode: 'separate', metadata }));
  const names = Object.keys(zip.files).filter(path => !zip.files[path].dir);
  expect(names).toHaveLength(3);
  expect(names.filter(path => path.endsWith('-资源包.zip'))).toHaveLength(2);
  const questZip = await JSZip.loadAsync(await zip.file(names.find(path => path.endsWith('-任务书配置.zip'))!)!.async('uint8array'));
  expect(questZip.file('pack.mcmeta')).toBeNull();
  expect(await questZip.file(chapterPath)!.async('string')).toContain('章节');
});

it('合并前检查目标语言和格式保护，不把错误译文导出', async () => {
  const first = await item(await mod('first', 'Hello %s', '缺少占位符'));
  await expect(exportQueue([first], { mode: 'combined', metadata })).rejects.toThrow('需要处理');
  first.project!.entries[0].manual = '你好 %s';
  const second = await item(await mod('second'));
  second.project!.targetLocale = 'de_de';
  await expect(exportQueue([first, second], { mode: 'combined', metadata })).rejects.toThrow('相同的目标语言');
});

it('整合包内多个实例的同路径文本保持独立，合并时明确报告冲突', async () => {
  const pack = await file({
    'first/kubejs/assets/example/lang/en_us.json': { key: 'First widget' },
    'first/kubejs/assets/example/lang/zh_cn.json': { key: '第一器件' },
    'second/kubejs/assets/example/lang/en_us.json': { key: 'Second widget' },
    'second/kubejs/assets/example/lang/zh_cn.json': { key: '第二器件' },
  }, 'instances.zip');
  const inputs = await discoverQueueInputs([pack]);
  expect(inputs).toHaveLength(2);
  const queue = new ModImportQueue(inputs, options); await queue.start();
  expect(queue.items.map(item => item.project!.entries[0].source)).toEqual(['First widget', 'Second widget']);
  expect(inspectQueueConflicts(queue.items)).toHaveLength(1);
});

it('取消当前读取后立即重试，会等旧读取结束并重新读取一次', async () => {
  const good = await mod('first');
  let reads = 0;
  let release!: (value: File) => void;
  const queue = new ModImportQueue([{ name: good.name, path: good.name, read: async () => {
    reads++;
    return reads === 1 ? new Promise<File>(resolve => { release = resolve; }) : good;
  } }], options);
  const running = queue.start(); queue.cancel();
  const retried = queue.retry(queue.items[0].id);
  release(good); await running; await retried;
  expect(queue.items[0].status).toBe('ready');
  expect(reads).toBe(2);
});

it('旧版合并资源包输出 .lang 并保留各命名空间', async () => {
  const items = [await item(await mod('first')), await item(await mod('second'))];
  const zip = await JSZip.loadAsync(await exportQueue(items, { mode: 'combined', metadata: defaultMetadata('旧版队列', 3) }));
  expect(await zip.file('assets/first/lang/zh_cn.lang')!.async('string')).toContain('same=译文');
  expect(await zip.file('assets/second/lang/zh_cn.lang')!.async('string')).toContain('same=译文');
  expect(zip.file('assets/first/lang/zh_cn.json')).toBeNull();
});
