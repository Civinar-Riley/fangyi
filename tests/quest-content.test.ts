import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { readArchive, sourceLocales } from '../src/core/archives';
import { createProject, matchesOriginal, mergePack } from '../src/core/project';
import { backupProject, restoreProject } from '../src/core/storage';
import { defaultMetadata, exportArchive } from '../src/core/export';
import { extractFtbQuestStrings } from '../src/core/ftbQuests';
import { batchRequestBody, partitionTranslationEntries, requestBody } from '../src/services/translation';
import { INDEX_DEFAULT } from '../src/services/providers';
import type { Archive, ServiceConfig } from '../src/core/types';

const chapterPath = 'config/ftbquests/quests/chapters/getting_started.snbt';
const chapter = String.raw`# title: "This comment is not a quest"
{
  id: "CHAPTER01"
  title: "Getting started"
  quests: [
    {
      id: "QUEST001"
      title: "Collect stone"
      subtitle: "Use %s &aCarefully&r"
      description: ["First step", "", "Read the guide"]
      dependencies: ["PREVIOUS"]
      x: 1.5d
      tasks: [{ id: "TASK0001", type: "item", item: "minecraft:stone", count: 64L }]
      rewards: [{ id: "REWARD01", type: "command", command: "say title: Do not translate", count: 1b }]
    }
  ]
}
`.replace(/\n/g, '\r\n');

async function archive(files: Record<string, unknown>, name = 'content.zip', kind: 'mod' | 'pack' = 'mod'): Promise<Archive> {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return readArchive({ name, size: bytes.length, arrayBuffer: async () => bytes.buffer as ArrayBuffer }, kind);
}

it('独立识别 KubeJS 的源与目标语言，同名键按命名空间区分且不执行脚本', async () => {
  const mod = await archive({
    'kubejs/assets/first/lang/en_us.json': { same: 'First source' },
    'kubejs/assets/first/lang/zh_cn.json': { same: '第一份译文' },
    'kubejs/assets/second/lang/en_us.json': { same: 'Second source' },
    'kubejs/server_scripts/example.js': 'throw new Error("Never execute this script");',
    'other/kubejs/assets/ignored/lang/en_us.json': { ignored: 'Ignore this' },
  });
  const project = createProject(mod, 'en_us');
  expect(project.entries).toHaveLength(2);
  expect(new Set(project.entries.map(item => item.id)).size).toBe(2);
  expect(project.entries.every(item => item.kubejs)).toBe(true);
  expect(project.entries.find(item => item.namespace === 'first')?.mod).toBe('第一份译文');
  project.entries.find(item => item.namespace === 'second')!.manual = '第二份译文';
  const restored = restoreProject(backupProject(project));
  expect(restored.entries.every(item => item.kubejs)).toBe(true);
  const zip = await JSZip.loadAsync(await exportArchive(restored, { mode: 'new', metadata: defaultMetadata() }, {}));
  expect(JSON.parse(await zip.file('assets/first/lang/zh_cn.json')!.async('string'))).toEqual({ same: '第一份译文' });
  expect(JSON.parse(await zip.file('assets/second/lang/zh_cn.json')!.async('string'))).toEqual({ same: '第二份译文' });
  expect(Object.keys(zip.files).some(path => path.startsWith('kubejs/'))).toBe(false);
  expect(mod.jarRestriction).toContain('不是模组 JAR');
});

it('KubeJS 和普通资源同一命名空间的不同条目可合并，冲突原文必须明确报错', async () => {
  const files = {
    'assets/example/lang/en_us.json': { ordinary: 'Ordinary source' },
    'kubejs/assets/example/lang/en_us.json': { custom: 'Custom source' },
  };
  const mod = await archive(files);
  const project = createProject(mod, 'en_us');
  expect(project.entries.find(item => item.key === 'ordinary')?.kubejs).toBeUndefined();
  expect(project.entries.find(item => item.key === 'custom')?.kubejs).toBe(true);
  await expect(archive({ ...files, 'kubejs/assets/example/lang/en_us.json': { ordinary: 'Conflicting source' } })).rejects.toThrow(/ordinary.*冲突/);
});

it('KubeJS 译文可由普通资源包补缺，合并输出保留原包其他内容', async () => {
  const mod = await archive({ 'kubejs/assets/example/lang/en_us.json': { one: 'Hello' } });
  const pack = await archive({
    'pack.mcmeta': defaultMetadata('Keep this configuration'),
    'assets/example/lang/zh_cn.json': { one: '已有译文', unrelated: '保留' },
    'assets/example/textures/keep.txt': 'unchanged',
  }, 'existing.zip', 'pack');
  const project = mergePack(createProject(mod, 'en_us'), pack);
  expect(project.entries.find(item => item.key === 'one')?.pack).toBe('已有译文');
  const zip = await JSZip.loadAsync(await exportArchive(project, { mode: 'merge', metadata: pack.metadata! }, { pack }));
  expect(JSON.parse(await zip.file('assets/example/lang/zh_cn.json')!.async('string'))).toEqual({ one: '已有译文', unrelated: '保留' });
  expect(await zip.file('assets/example/textures/keep.txt')!.async('string')).toBe('unchanged');
});

it('任务书不伪造已发现语言，单个章节也可导入并由用户确认源语言', async () => {
  const bytes = new TextEncoder().encode(chapter);
  const mod = await readArchive({ name: 'getting_started.snbt', size: bytes.length, arrayBuffer: async () => bytes.buffer as ArrayBuffer }, 'mod');
  expect(mod.locales).toEqual([]);
  expect(sourceLocales(mod)).toContain('en_us');
  expect(sourceLocales(mod)).toContain('de_de');
  const project = createProject(mod, 'en_us');
  expect(project.entries).toHaveLength(5);
  expect(project.entries.every(item => !!item.ftbQuest)).toBe(true);
  expect(project.ftbQuests?.[chapterPath]).toBe(chapter);
  expect(project.entries.some(item => item.source.includes('say title'))).toBe(false);
});

it('章节译文备份恢复后独立导出，任务编号、依赖、奖励、命令、注释和换行逐字保留', async () => {
  const mod = await archive({ [chapterPath]: chapter });
  const project = createProject(mod, 'en_us');
  project.entries.find(item => item.source === 'Collect stone')!.manual = '收集石头';
  project.entries.forEach(item => { item.selected = item.source === 'Collect stone'; });
  project.exportSettings = { mode: 'quests', fileName: 'quests.zip', target: '', metadataText: '' };
  const restored = restoreProject(backupProject(project));
  expect(restored.exportSettings?.mode).toBe('quests');
  expect(matchesOriginal(restored, mod)).toBe(true);
  const zip = await JSZip.loadAsync(await exportArchive(restored, { mode: 'quests', metadata: {} }, {}));
  const output = await zip.file(chapterPath)!.async('string');
  expect(output).toBe(chapter.replace('"Collect stone"', '"收集石头"'));
  expect(extractFtbQuestStrings(output).find(item => item.pointer === '/quests/0/title')?.text).toBe('收集石头');
  expect(Object.keys(zip.files).filter(path => !zip.files[path].dir)).toEqual([chapterPath]);
  expect(zip.file('pack.mcmeta')).toBeNull();
  expect(mod.ftbQuests?.[chapterPath]).toBe(chapter);
});

it('混合任务按所选导出类型分开写入，不把任务书字段塞进语言 JSON', async () => {
  const mod = await archive({ [chapterPath]: chapter, 'kubejs/assets/example/lang/en_us.json': { hello: 'Hello' } });
  const project = createProject(mod, 'en_us');
  for (const entry of project.entries) entry.selected = false;
  const language = project.entries.find(item => !item.ftbQuest)!;
  language.manual = '你好'; language.selected = true;
  const quest = project.entries.find(item => item.source === 'Collect stone')!;
  quest.manual = '收集石头'; quest.selected = true;
  const pack = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: defaultMetadata() }, {}));
  expect(JSON.parse(await pack.file('assets/example/lang/zh_cn.json')!.async('string'))).toEqual({ hello: '你好' });
  expect(Object.keys(pack.files).some(path => path.includes('ftbquests'))).toBe(false);
  const quests = await JSZip.loadAsync(await exportArchive(project, { mode: 'quests', metadata: {} }, {}));
  expect(await quests.file(chapterPath)!.async('string')).toContain('收集石头');
  expect(Object.keys(quests.files).some(path => path.startsWith('assets/'))).toBe(false);
});

it('坏章节列出具体路径，不妨碍同包内有效语言资源的识别', async () => {
  const mod = await archive({
    [chapterPath]: '{ title: "unterminated }',
    'kubejs/assets/example/lang/en_us.json': { hello: 'Hello' },
    'kubejs/server_scripts/ignore.snbt': chapter,
  });
  expect(mod.ftbQuests).toBeUndefined();
  expect(mod.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: chapterPath, message: expect.stringContaining('任务书无法读取') })]));
  expect(createProject(mod, 'en_us').entries).toHaveLength(1);
});

it('任务重排沿用相同 ID 的译文，删除的旧条目可备份但不能写入新结构', async () => {
  const initial = await archive({ [chapterPath]: '{ title: "Chapter", quests: [{id:"A",title:"Alpha"},{id:"B",title:"Beta"}] }' });
  const first = createProject(initial, 'en_us');
  first.entries.find(item => item.source === 'Alpha')!.manual = '甲任务';
  first.entries.find(item => item.source === 'Beta')!.manual = '乙任务';
  const reordered = await archive({ [chapterPath]: '{ title: "Chapter", quests: [{id:"B",title:"Beta"},{id:"A",title:"Alpha"}] }' });
  const second = createProject(reordered, 'en_us', first);
  expect(second.entries.find(item => item.source === 'Alpha')).toMatchObject({ manual: '甲任务', ftbQuest: { pointer: '/quests/1/title' } });
  expect(second.entries.find(item => item.source === 'Beta')).toMatchObject({ manual: '乙任务', ftbQuest: { pointer: '/quests/0/title' } });
  const updated = await archive({ [chapterPath]: '{ title: "Chapter", quests: [{id:"A",title:"Alpha changed"}] }' });
  const third = createProject(updated, 'en_us', second);
  expect(third.entries.find(item => item.source === 'Alpha changed')).toMatchObject({ manual: '甲任务', sourceChanged: true, previousSource: 'Alpha' });
  const restored = restoreProject(backupProject(third));
  const orphan = restored.entries.find(item => item.source === 'Beta')!;
  expect(orphan).toMatchObject({ orphan: true, selected: false, manual: '乙任务' });
  restored.entries.forEach(item => { item.selected = item.id === orphan.id; });
  orphan.selected = true;
  await expect(exportArchive(restored, { mode: 'quests', metadata: {} }, {})).rejects.toThrow(/旧版本任务书/);
});

it('源文件结构变化不能冒充原文件，缺失结构和非法回填字段明确失败', async () => {
  const mod = await archive({ [chapterPath]: chapter });
  const project = createProject(mod, 'en_us');
  expect(matchesOriginal(project, { ...mod, ftbQuests: { [chapterPath]: chapter.replace('64L', '65L') } })).toBe(false);
  const quest = project.entries.find(item => item.source === 'Collect stone')!;
  project.entries.forEach(item => { item.selected = item.id === quest.id; });
  quest.manual = '收集石头';
  const bad = structuredClone(project);
  bad.entries.find(item => item.id === quest.id)!.ftbQuest!.pointer = '/quests/0/rewards/0/command';
  expect(() => restoreProject(JSON.stringify(bad))).toThrow(/任务书/);
  await expect(exportArchive(bad, { mode: 'quests', metadata: {} }, {})).rejects.toThrow();
  await expect(exportArchive({ ...project, ftbQuests: undefined }, { mode: 'quests', metadata: {} }, {})).rejects.toThrow(/缺少原始章节/);
});

it('切换目标语言不沿用旧目标的任务书人工修改', async () => {
  const mod = await archive({ [chapterPath]: chapter });
  const first = createProject(mod, 'en_us');
  first.entries.find(item => item.source === 'Collect stone')!.manual = '收集石头';
  const german = createProject(mod, 'en_us', first, 'de_de');
  expect(german.entries.find(item => item.source === 'Collect stone')?.manual).toBeUndefined();
});

it('任务书请求单独分组并保留专用要求，只发送待译文本', async () => {
  const mod = await archive({ [chapterPath]: chapter, 'kubejs/assets/example/lang/en_us.json': { hello: 'Hello' } });
  const project = createProject(mod, 'en_us');
  const config: ServiceConfig = { ...INDEX_DEFAULT, preset: 'custom', model: 'test', apiKey: '', rememberKey: false, relay: false, relayOwnsKey: false, temperature: 0.2, concurrency: 1, batchSize: 20 };
  const batches = partitionTranslationEntries(project.entries, config);
  expect(batches).toHaveLength(2);
  expect(batches[0].every(item => !item.ftbQuest)).toBe(true);
  expect(batches[1].every(item => !!item.ftbQuest)).toBe(true);
  expect(batches[1].length).toBeLessThanOrEqual(5);
  const quest = project.entries.find(item => item.source === 'Collect stone')!;
  const singleBody = requestBody(quest, config, [], 'en_us');
  const single = JSON.stringify(singleBody);
  const batch = JSON.stringify(batchRequestBody([quest], config, [], 'en_us'));
  const context = JSON.parse(singleBody.messages[1].content);
  expect(context).toMatchObject({ key: quest.key, source: quest.source });
  expect(context).not.toHaveProperty('taskId');
  const index = requestBody(quest, { ...config, preset: 'index' }, [], 'en_us');
  expect(index.messages[0].content).toContain(quest.key);
  expect(index.messages[0].content).toContain('任务书条目（仅作上下文，不翻译）');
  expect(single).toContain('FTB Quests');
  expect(batch).toContain('FTB Quests');
  expect(single).not.toContain('say title: Do not translate');
  expect(batch).not.toContain('REWARD01');
});
