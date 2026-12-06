import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { readArchive } from '../src/core/archives';
import { createProject, ORIGIN_LABELS } from '../src/core/project';
import { backupProject, restoreProject } from '../src/core/storage';
import { parseProofreadCsv, proofreadCsv } from '../src/core/proofreadCsv';
import type { Project } from '../src/core/types';

async function projectWith(files: Record<string, unknown>, name = 'example.jar'): Promise<Project> {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return createProject(await readArchive({ name, size: bytes.length, arrayBuffer: async () => bytes.buffer as ArrayBuffer }, 'mod'), 'en_us');
}
const chapterPath = 'config/ftbquests/quests/chapters/getting_started.snbt';
const entryPath = 'assets/example/patchouli_books/guide/en_us/entries/intro.json';

it('往返保留引号、逗号、换行、占位符和多命名空间，来源列标明译文来源', async () => {
  const project = await projectWith({
    'assets/example/lang/en_us.json': { quote: 'Say "hi", now', lines: 'Line one\nLine two', count: 'Count: %s / %1$s', plain: 'Iron Ingot' },
    'assets/second/lang/en_us.json': { quote: 'Other namespace', count: 'Count: %s' },
    'assets/second/lang/zh_cn.json': { quote: '第二个命名空间' },
  });
  const entry = (namespace: string, key: string) => project.entries.find(item => item.namespace === namespace && item.key === key)!;
  entry('example', 'quote').manual = '说"你好", 现在';
  entry('example', 'lines').machine = '第一行\n第二行';
  entry('example', 'count').machine = '数量：%s / %1$s';
  const csv = proofreadCsv(project.entries, ORIGIN_LABELS);
  expect(csv).toBe([
    '\uFEFFnamespace,type,key,source,translation,origin',
    'example,lang,quote,"Say ""hi"", now","说""你好"", 现在",人工修改',
    'example,lang,lines,"Line one\nLine two","第一行\n第二行",机器翻译',
    'example,lang,count,Count: %s / %1$s,数量：%s / %1$s,机器翻译',
    'example,lang,plain,Iron Ingot,,待补译',
    'second,lang,quote,Other namespace,第二个命名空间,模组自带',
    'second,lang,count,Count: %s,,待补译',
  ].join('\r\n') + '\r\n');
  // 原样导回不改任何条目；只改一格时，只有那一格对应的条目被更新。
  expect(parseProofreadCsv(csv, project.entries)).toMatchObject({ updates: [], changedSource: [], unchanged: 4, empty: 2, skipped: [] });
  const parsed = parseProofreadCsv(csv.replace('"说""你好"", 现在"', '"改好的\n译文"'), project.entries);
  expect(parsed).toMatchObject({ unchanged: 3, empty: 2, skipped: [], changedSource: [] });
  expect(parsed.updates).toMatchObject([{ entry: { id: entry('example', 'quote').id }, translation: '改好的\n译文', current: '说"你好", 现在', source: 'Say "hi", now', sourceMatches: true }]);
});

it('类型列区分手册和任务书条目；缺少类型列时只按语言条目匹配', async () => {
  const project = await projectWith({ 'assets/example/lang/en_us.json': { a: 'Iron Ingot' }, [entryPath]: { name: 'Getting started', pages: ['Use $(br2) to split this page.'] }, [chapterPath]: '{\n  id: "CHAPTER01"\n  title: "Getting started"\n}\n' }, 'mixed.zip');
  const key = (prefix: string) => project.entries.find(entry => entry.key.startsWith(prefix))!.key;
  const [handbook, page, quest] = [key('patchouli_books'), key('patchouli_books/guide/entries/intro.json#/pages'), key('chapters/')];
  const csv = proofreadCsv(project.entries, ORIGIN_LABELS);
  expect(csv.split('\r\n').slice(1, -1).map(line => line.split(',')[1])).toEqual(['lang', 'patchouli', 'patchouli', 'ftbquest']);
  const parsed = parseProofreadCsv([
    'namespace,key,source,translation,type',
    `example,${handbook},Getting started,手册标题,patchouli`,
    `example,${page},Use $(br2) to split this page.,手册页面,patchouli`,
    `ftbquests,${quest},Getting started,任务标题,ftbquest`,
    'example,a,Iron Ingot,铁锭,lang',
    'example,a,Iron Ingot,类型写错的语言键,patchouli',
    'example,a,Iron Ingot,类型留空的语言键,',
  ].join('\r\n'), project.entries);
  expect(parsed.updates.map(row => [row.entry.namespace, row.entry.key, row.translation])).toEqual([
    ['example', handbook, '手册标题'], ['example', page, '手册页面'], ['ftbquests', quest, '任务标题'], ['example', 'a', '铁锭'],
  ]);
  expect(parsed.skipped).toEqual([{ line: 6, message: '找不到条目 example / a' }, { line: 7, message: '缺少命名空间、翻译键，或类型无法识别' }]);
  const untyped = parseProofreadCsv(`namespace,key,source,translation\r\nexample,${handbook},Getting started,手册标题`, project.entries);
  expect(untyped).toMatchObject({ updates: [], skipped: [{ line: 2, message: `找不到条目 example / ${handbook}` }] });
});

it('导入只更新译文有变化的条目：空译文不覆盖，找不到的条目和同条目不同译文不导入，原文不同需确认', async () => {
  const project = await projectWith({
    'assets/example/lang/en_us.json': { a: 'Iron Ingot', b: 'Stored: %s', e: 'Coal', f: 'Extra' },
    'assets/example/lang/zh_cn.json': { b: '已储存：%s' },
  });
  project.entries.find(entry => entry.key === 'a')!.manual = '铁锭';
  const parsed = parseProofreadCsv([
    'translation,备注,key,source,namespace',
    '精制铁锭,,a,Iron Ingot,example',
    ',,b,Stored: %s,example',
    '什么,,zzz,Nope,example',
    '煤,,"e",Coal,example',
    '煤炭,,e,Coal,example',
    '煤,,f,Coal,example',
    '随便,,,Coal,example',
  ].join('\r\n'), project.entries);
  expect(parsed.updates.map(row => [row.entry.key, row.translation, row.current])).toEqual([['a', '精制铁锭', '铁锭']]);
  expect(parsed.changedSource.map(row => [row.entry.key, row.source, row.entry.source, row.sourceMatches])).toEqual([['f', 'Coal', 'Extra', false]]);
  expect(parsed.empty).toBe(1);
  expect(parsed.skipped).toEqual([
    { line: 4, message: '找不到条目 example / zzz' },
    { line: 6, message: '同一条目出现不同译文：example / e' },
    { line: 8, message: '缺少命名空间、翻译键，或类型无法识别' },
  ]);
});

it.each([
  ['铁锭', '精制铁锭'],
  ['精制铁锭', '铁锭'],
])('同条目译文冲突不受行顺序影响：%s → %s', async (first, second) => {
  const project = await projectWith({ 'assets/example/lang/en_us.json': { a: 'Iron Ingot' } });
  project.entries[0].manual = '铁锭';
  const parsed = parseProofreadCsv([
    'namespace,key,source,translation',
    `example,a,Iron Ingot,${first}`,
    `example,a,Iron Ingot,${second}`,
  ].join('\r\n'), project.entries);
  expect(parsed).toEqual({
    updates: [], changedSource: [], unchanged: 0, empty: 0,
    skipped: [{ line: 3, message: '同一条目出现不同译文：example / a' }],
  });
});

it('非 UTF-8、缺少列或引号残缺的文件给出明确原因', async () => {
  const project = await projectWith({ 'assets/example/lang/en_us.json': { a: 'Iron Ingot' } });
  expect(() => parseProofreadCsv(new TextDecoder().decode(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])), project.entries)).toThrow('CSV 不是 UTF-8 编码');
  expect(() => parseProofreadCsv('', project.entries)).toThrow('不是方译校对表：缺少 namespace、key、source、translation 列');
  expect(() => parseProofreadCsv('namespace,key,source\n', project.entries)).toThrow('不是方译校对表：缺少 translation 列');
  expect(() => parseProofreadCsv('namespace,key,source,translation\nexample,a,Iron,"铁锭,example\n', project.entries)).toThrow('CSV 引号');
});

it('导出设置保存 CFPA 项目名称和版本，旧备份与未知导出方式按默认值恢复', async () => {
  const project = await projectWith({ 'assets/example/lang/en_us.json': { a: 'Iron Ingot' } });
  project.exportSettings = { mode: 'cfpa', fileName: 'example-cfpa.zip', target: '', metadataText: '', cfpaSlug: 'some-mod', cfpaVersion: '1.20-fabric' };
  expect(restoreProject(backupProject(project)).exportSettings).toEqual({ mode: 'cfpa', fileName: 'example-cfpa.zip', target: '', metadataText: '', icon: undefined, cfpaSlug: 'some-mod', cfpaVersion: '1.20-fabric' });
  const legacy = JSON.parse(backupProject(project)) as { exportSettings: Record<string, unknown> };
  legacy.exportSettings = { mode: 'jar', fileName: 'a.jar', target: '1.21.1', metadataText: '{}' };
  expect(restoreProject(JSON.stringify(legacy)).exportSettings).toEqual({ mode: 'jar', fileName: 'a.jar', target: '1.21.1', metadataText: '{}', icon: undefined, cfpaSlug: '', cfpaVersion: '' });
  expect(restoreProject(JSON.stringify({ ...legacy, exportSettings: { mode: 'unknown' } })).exportSettings?.mode).toBe('new');
});
