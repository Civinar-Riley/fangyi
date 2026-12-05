import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { readArchive } from '../src/core/archives';
import { createProject, matchesOriginal, mergePack } from '../src/core/project';
import { backupProject, restoreProject } from '../src/core/storage';
import { defaultMetadata, exportArchive } from '../src/core/export';
import { applyPatchouliTranslations, extractPatchouliStrings, patchouliTargetPath } from '../src/core/patchouli';

async function archive(files: Record<string, unknown>, kind: 'mod' | 'pack' = 'mod') {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  const data = await zip.generateAsync({ type: 'uint8array' });
  return readArchive({ name: kind === 'mod' ? 'guide.jar' : 'guide.zip', size: data.length, arrayBuffer: async () => data.buffer as ArrayBuffer }, kind);
}

const root = 'assets/example/patchouli_books/guide';
const sourceCategory = `${root}/en_us/categories/basics.json`;
const sourceEntry = `${root}/en_us/entries/intro.json`;
const targetCategory = `${root}/zh_cn/categories/basics.json`;
const targetEntry = `${root}/zh_cn/entries/intro.json`;
const category = { name: 'Basics', description: 'A short guide.', parent: 'guide:root', icon: 'minecraft:book', sortnum: 1 };
const entry = {
  name: 'Getting started', icon: 'minecraft:compass', category: 'guide:basics',
  extra_recipe_mappings: { 'minecraft:stone': 0 },
  pages: [
    'Use $(br2) to split this page.',
    { type: 'text', title: 'Important', text: 'Click $(l:guide:next)next$(/l) to continue.', border: true },
    { type: 'crafting', recipe: 'example:tool', images: ['example:textures/page.png'], flag: 'feature:on' },
    { type: 'text', components: [{ type: 'text', text: 'Nested component.' }, { type: 'item', item: 'minecraft:book', text: 'item.example.book.name' }] },
  ],
};

it('读取分类、条目、页面和组件文本，跳过语言键与非文本字段', async () => {
  const mod = await archive({
    'assets/example/lang/en_us.json': { greeting: 'Hello' },
    [sourceCategory]: category,
    [sourceEntry]: entry,
  });
  const project = createProject(mod, 'en_us');
  const texts = project.entries.filter(item => item.patchouli).map(item => item.source);
  expect(texts).toEqual([
    'Basics', 'A short guide.', 'Getting started', 'Use $(br2) to split this page.',
    'Important', 'Click $(l:guide:next)next$(/l) to continue.', 'Nested component.',
  ]);
  expect(project.entries.some(item => item.source === 'minecraft:book')).toBe(false);
  expect(project.entries.some(item => item.source === 'item.example.book.name')).toBe(false);
  expect(project.entries.find(item => item.source === 'Basics')?.patchouli?.pointer).toBe('/name');
  expect(matchesOriginal(project, mod)).toBe(true);
});

it('i18n 手册跳过内容提取，仍按普通语言文件处理', async () => {
  const mod = await archive({
    'data/example/patchouli_books/guide/book.json': { name: 'guide', i18n: true },
    [sourceCategory]: category,
    'assets/example/lang/en_us.json': { 'book.guide.category.basics': 'Basics' },
  });
  const project = createProject(mod, 'en_us');
  expect(mod.patchouli).toEqual({});
  expect(project.entries.map(item => item.key)).toEqual(['book.guide.category.basics']);
});

it('备份恢复保留手册结构；新包、合并包和 JAR 只改译文文本', async () => {
  const mod = await archive({
    [sourceCategory]: category,
    [sourceEntry]: entry,
    'assets/example/lang/en_us.json': { greeting: 'Hello' },
    'data/example/patchouli_books/guide/book.json': { name: 'guide', i18n: false },
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n',
  });
  const project = createProject(mod, 'en_us');
  for (const item of project.entries) {
    if (!item.patchouli) item.manual = '你好';
    else if (item.source === 'Basics') item.manual = '基础';
    else if (item.source === 'A short guide.') item.manual = '简短指南。';
    else if (item.source === 'Getting started') item.manual = '开始使用';
    else if (item.source === 'Use $(br2) to split this page.') item.manual = '使用 $(br2) 分开这一页。';
    else if (item.source === 'Important') item.manual = '重要';
    else if (item.source.includes('$(l:guide:next)')) item.manual = '点击 $(l:guide:next)下一页$(/l) 继续。';
    else if (item.source === 'Nested component.') item.manual = '嵌套组件。';
  }
  const restored = restoreProject(backupProject(project));
  expect(restored.patchouli).toEqual(project.patchouli);
  expect(matchesOriginal(restored, mod)).toBe(true);

  const fresh = await JSZip.loadAsync(await exportArchive(restored, { mode: 'new', metadata: defaultMetadata() }, {}));
  const categoryOutput = JSON.parse(await fresh.file(targetCategory)!.async('string'));
  const entryOutput = JSON.parse(await fresh.file(targetEntry)!.async('string'));
  expect(categoryOutput).toEqual({ ...category, name: '基础', description: '简短指南。' });
  expect(entryOutput).toMatchObject({ name: '开始使用', icon: entry.icon, category: entry.category, extra_recipe_mappings: entry.extra_recipe_mappings });
  expect(entryOutput.pages).toEqual([
    '使用 $(br2) 分开这一页。',
    { type: 'text', title: '重要', text: '点击 $(l:guide:next)下一页$(/l) 继续。', border: true },
    { type: 'crafting', recipe: 'example:tool', images: ['example:textures/page.png'], flag: 'feature:on' },
    { type: 'text', components: [{ type: 'text', text: '嵌套组件。' }, { type: 'item', item: 'minecraft:book', text: 'item.example.book.name' }] },
  ]);

  const pack = await archive({
    'pack.mcmeta': defaultMetadata('Handbook', 34),
    [targetCategory]: { ...category, name: '旧分类', custom: '保留' },
    [targetEntry]: { ...entry, name: '旧条目', pack_only: true },
  }, 'pack');
  const merged = mergePack(restored, pack);
  const mergedZip = await JSZip.loadAsync(await exportArchive(merged, { mode: 'merge', metadata: pack.metadata! }, { pack }));
  expect(JSON.parse(await mergedZip.file(targetCategory)!.async('string'))).toMatchObject({ name: '基础', custom: '保留' });
  expect(JSON.parse(await mergedZip.file(targetEntry)!.async('string'))).toMatchObject({ name: '开始使用', pack_only: true });

  const jar = await JSZip.loadAsync(await exportArchive(restored, { mode: 'jar', metadata: {} }, { mod }));
  expect(JSON.parse(await jar.file(targetEntry)!.async('string')).pages[1].text).toBe('点击 $(l:guide:next)下一页$(/l) 继续。');
  expect(JSON.parse(await jar.file('data/example/patchouli_books/guide/book.json')!.async('string'))).toEqual({ name: 'guide', i18n: false });
  expect(await jar.file('META-INF/MANIFEST.MF')!.async('string')).toContain('Manifest-Version');
});

it('JSON 指针正确处理含斜杠或波浪号的字段名', () => {
  const source = { pages: [{ text: 'First' }], 'a/b': { 'x~y': 'Second' } };
  expect(extractPatchouliStrings(source)).toEqual([{ pointer: '/pages/0/text', text: 'First' }]);
  expect(applyPatchouliTranslations(source, { '/a~1b/x~0y': '修改' })['a/b']).toEqual({ 'x~y': '修改' });
  expect(patchouliTargetPath(sourceEntry, 'it_it')).toBe(`${root}/it_it/entries/intro.json`);
});
