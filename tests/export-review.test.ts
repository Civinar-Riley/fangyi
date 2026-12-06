import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { readArchive } from '../src/core/archives';
import { createProject, mergePack } from '../src/core/project';
import { defaultMetadata } from '../src/core/versions';
import { exportArchive } from '../src/core/export';
import { buildReport, reportRows, reportTotals, type ReportInput } from '../src/core/exportReport';
import { CFPA_VERSIONS, cfpaSlugFor, cfpaVersionFor, exportCfpa } from '../src/core/cfpa';
import type { Archive } from '../src/core/types';

async function archive(files: Record<string, unknown>, kind: 'mod' | 'pack' = 'mod', name = kind === 'mod' ? 'example.jar' : 'existing.zip'): Promise<Archive> {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return readArchive({ name, size: bytes.length, arrayBuffer: async () => bytes.buffer as ArrayBuffer }, kind);
}
const sourcePath = 'assets/example/lang/en_us.json';
const chinesePath = 'assets/example/lang/zh_cn.json';
const input = (project: ReportInput['project'], mode: ReportInput['mode'], base?: Archive): ReportInput => ({ project, mode, base, fileName: 'out.zip', settings: [], confirmations: [] });
const files = (zip: JSZip) => Object.entries(zip.files).filter(([, entry]) => !entry.dir).map(([path]) => path).sort();
const json = async (zip: JSZip, path: string) => JSON.parse(await zip.file(path)!.async('string'));
const chapterPath = 'config/ftbquests/quests/chapters/getting_started.snbt';
const chapter = '{\n  id: "CHAPTER01"\n  title: "Getting started"\n}\n';
const entryPath = 'assets/example/patchouli_books/guide/en_us/entries/intro.json';

it('报告按导出规则列出写入、沿用、缺项、有问题和未选中的条目，写入内容与归档一致', async () => {
  const old = await archive({ [sourcePath]: { a: 'Iron Ingot', old: 'Old key', b: 'Stored: %s', c: 'Gold Ingot', d: 'Diamond', e: 'Coal' } }, 'mod', 'old.jar');
  const previous = createProject(old, 'en_us');
  previous.entries.find(entry => entry.key === 'old')!.manual = '旧键';
  const mod = await archive({ [sourcePath]: { a: 'Iron Ingot', b: 'Stored: %s', c: 'Gold Ingot', d: 'Diamond', e: 'Coal' }, [chinesePath]: { c: '金锭' } }, 'mod', 'new.jar');
  const project = createProject(mod, 'en_us', previous);
  const byKey = (key: string) => project.entries.find(entry => entry.key === key)!;
  byKey('a').manual = '铁锭';
  byKey('b').machine = '已储存：';
  byKey('b').selected = false;
  byKey('c').selected = false;
  byKey('e').manual = '煤炭';
  const rows = reportRows(input(project, 'new'));
  expect(Object.fromEntries(rows.map(row => [row.entry.key, row.outcome]))).toEqual({ a: 'written', b: 'problem', c: 'unselected', d: 'missing', e: 'written', old: 'carried' });
  expect(rows.find(row => row.entry.key === 'b')!.blocking).toContain('变量占位符与原文不一致，请保留 %s、%1$s 等完整写法');
  expect(reportTotals(rows)).toMatchObject({ total: 6, written: 2, carried: 1, added: 2, missing: 1, problem: 1, unselected: 1, skipped: 0, origins: [['人工修改', 2]] });
  const zip = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: defaultMetadata() }, {}));
  expect(await json(zip, chinesePath)).toEqual({ a: '铁锭', e: '煤炭', old: '旧键' });
  // 合并与改包不沿用旧条目：它们留在原包里，本次不改写。
  expect(reportRows(input(project, 'merge'))).toContainEqual(expect.objectContaining({ outcome: 'skipped', entry: expect.objectContaining({ key: 'old' }) }));
});

it('合并模式的动作与原包比较，报告转义原文和译文并保留确认事项', async () => {
  const mod = await archive({ [sourcePath]: { a: 'Iron <b> & "Ingot"', e: 'Coal' }, 'fabric.mod.json': { name: 'Example', version: '1.0' } });
  const pack = await archive({ 'pack.mcmeta': defaultMetadata(), [chinesePath]: { a: '旧铁锭', e: '煤炭' } }, 'pack');
  const project = mergePack(createProject(mod, 'en_us'), pack);
  project.entries.find(entry => entry.key === 'a')!.manual = '<script>alert("铁锭")</script>';
  const rows = reportRows(input(project, 'merge', pack));
  expect(rows.map(row => [row.entry.key, row.action])).toEqual([['a', '覆盖'], ['e', '保留']]);
  const html = buildReport({ ...input(project, 'merge', pack), fileName: 'merged.zip', settings: ['目标游戏版本 1.21'], confirmations: ['已确认仍有 1 条缺项'] });
  expect(html).toContain('<title>Example 汉化审核报告</title>');
  expect(html).toContain('Iron &lt;b&gt; &amp; &quot;Ingot&quot;');
  expect(html).toContain('&lt;script&gt;alert(&quot;铁锭&quot;)&lt;/script&gt;');
  expect(html).not.toContain('<script>');
  for (const text of ['目标游戏版本 1.21', '已确认仍有 1 条缺项', '写入的译文（2）', '资源包 1', '<span class="tag ok">覆盖</span>']) expect(html).toContain(text);
});

it('任务书和语言条目各按所属导出类型进入报告', async () => {
  const project = createProject(await archive({ [sourcePath]: { a: 'Iron Ingot' }, [chapterPath]: chapter }, 'mod', 'content.zip'), 'en_us');
  const language = project.entries.find(entry => !entry.ftbQuest)!;
  language.manual = '铁锭';
  const quest = project.entries.find(entry => entry.ftbQuest)!;
  quest.manual = '开始';
  expect(reportRows(input(project, 'new')).map(row => row.entry.key)).toEqual(['a']);
  expect(reportRows(input(project, 'quests'))).toEqual([expect.objectContaining({ entry: quest, outcome: 'written', action: '覆盖' })]);
});

it('CFPA 布局按社区仓库目录输出，原语言文件逐字节保留，不含 pack.mcmeta', async () => {
  const english = '{\r\n  "a": "Iron Ingot", // trailing comment\n  "b": "Gold Ingot",\r\n}\r\n';
  const mod = await archive({ [sourcePath]: english, 'assets/second/lang/en_us.json': { same: 'Shared' } });
  const project = createProject(mod, 'en_us');
  const entry = (namespace: string, key: string) => project.entries.find(item => item.namespace === namespace && item.key === key)!;
  entry('example', 'a').manual = '铁锭';
  entry('second', 'same').manual = '共享';
  const zip = await JSZip.loadAsync(await exportCfpa(project, { slug: 'tinkers-construct', version: '1.21' }, mod));
  const root = 'projects/assets/tinkers-construct/1.21/';
  expect(files(zip)).toEqual([root + 'example/lang/en_us.json', root + 'example/lang/zh_cn.json', root + 'second/lang/en_us.json', root + 'second/lang/zh_cn.json']);
  expect(await zip.file(root + 'example/lang/en_us.json')!.async('uint8array')).toEqual(new TextEncoder().encode(english));
  expect(await json(zip, root + 'example/lang/zh_cn.json')).toEqual({ a: '铁锭' });
  expect(await json(zip, root + 'second/lang/zh_cn.json')).toEqual({ same: '共享' });
});

it('旧式 .lang 模组输出 .lang，源语言文件名使用小写', async () => {
  const english = 'a=Iron Ingot\r\nb=Coal\r\n';
  const mod = await archive({ 'assets/example/lang/en_US.lang': english }, 'mod', 'legacy.jar');
  const project = createProject(mod, 'en_us');
  expect(project.legacyLanguage).toBe(true);
  project.entries.find(entry => entry.key === 'a')!.manual = '铁锭';
  const zip = await JSZip.loadAsync(await exportCfpa(project, { slug: '1UNKNOWN', version: '1.12.2' }, mod));
  const root = 'projects/assets/1UNKNOWN/1.12.2/example/lang/';
  expect(files(zip)).toEqual([root + 'en_us.lang', root + 'zh_cn.lang']);
  expect(await zip.file(root + 'en_us.lang')!.async('string')).toBe(english);
  expect(await zip.file(root + 'zh_cn.lang')!.async('string')).toBe('a=铁锭\n');
});

it('CFPA 布局不写旧版本条目和任务书，手册译文放在命名空间目录下，报告同样不含旧条目', async () => {
  const previous = createProject(await archive({ [sourcePath]: { a: 'Iron Ingot', gone: 'Removed key' } }, 'mod', 'old.jar'), 'en_us');
  previous.entries.find(entry => entry.key === 'gone')!.manual = '已删除的键';
  const mod = await archive({ [sourcePath]: { a: 'Iron Ingot' }, [entryPath]: { name: 'Getting started', pages: ['Use $(br2) to split this page.'] }, [chapterPath]: chapter }, 'mod', 'mixed.jar');
  const project = createProject(mod, 'en_us', previous);
  for (const entry of project.entries) {
    if (entry.orphan) entry.selected = true;
    else entry.manual = entry.ftbQuest ? '开始' : entry.patchouli ? `手册：${entry.source}` : '铁锭';
  }
  const zip = await JSZip.loadAsync(await exportCfpa(project, { slug: 'example', version: '1.21' }, mod));
  const root = 'projects/assets/example/1.21/';
  expect(files(zip)).toEqual([root + 'example/lang/en_us.json', root + 'example/lang/zh_cn.json', root + 'example/patchouli_books/guide/en_us/entries/intro.json', root + 'example/patchouli_books/guide/zh_cn/entries/intro.json']);
  expect(await json(zip, root + 'example/lang/zh_cn.json')).toEqual({ a: '铁锭' });
  expect(await json(zip, root + 'example/patchouli_books/guide/zh_cn/entries/intro.json')).toMatchObject({ name: '手册：Getting started', pages: ['手册：Use $(br2) to split this page.'] });
  expect(reportRows(input(project, 'cfpa')).map(row => [row.entry.key.split('#')[0], row.outcome])).toEqual([['a', 'written'], ['patchouli_books/guide/entries/intro.json', 'written'], ['patchouli_books/guide/entries/intro.json', 'written']]);
});

it('项目名称不合法或原模组缺少源语言文件时拒绝导出', async () => {
  const mod = await archive({ [sourcePath]: { a: 'Iron Ingot' } });
  const project = createProject(mod, 'en_us');
  project.entries[0].manual = '铁锭';
  await expect(exportCfpa(project, { slug: '../example', version: '1.21' }, mod)).rejects.toThrow('CFPA 项目名称');
  const other = await archive({ 'assets/other/lang/en_us.json': { a: 'Iron Ingot' } });
  await expect(exportCfpa(project, { slug: 'example', version: '1.21' }, other)).rejects.toThrow('example：原模组中没有 en_us 语言文件');
});

it('源语言不是英语时同时附上 en_us；KubeJS 语言文件的原文取自 kubejs 目录', async () => {
  const russian = await archive({ 'assets/example/lang/ru_ru.json': { a: 'Железный слиток' }, [sourcePath]: { a: 'Iron Ingot' } });
  const project = createProject(russian, 'ru_ru');
  project.entries[0].manual = '铁锭';
  const zip = await JSZip.loadAsync(await exportCfpa(project, { slug: 'example', version: '1.21' }, russian));
  expect(files(zip)).toEqual(['en_us', 'ru_ru', 'zh_cn'].map(locale => `projects/assets/example/1.21/example/lang/${locale}.json`));
  const kubejsEnglish = '{\r\n  "one": "Hello"\r\n}\r\n';
  const kubejs = await archive({ 'kubejs/assets/example/lang/en_us.json': kubejsEnglish }, 'mod', 'kubejs.zip');
  const script = createProject(kubejs, 'en_us');
  script.entries[0].manual = '你好';
  const pack = await JSZip.loadAsync(await exportCfpa(script, { slug: 'example', version: '1.21' }, kubejs));
  expect(files(pack)).toEqual(['en_us', 'zh_cn'].map(locale => `projects/assets/example/1.21/example/lang/${locale}.json`));
  expect(await json(pack, 'projects/assets/example/1.21/example/lang/zh_cn.json')).toEqual({ one: '你好' });
  expect(await pack.file('projects/assets/example/1.21/example/lang/en_us.json')!.async('uint8array')).toEqual(new TextEncoder().encode(kubejsEnglish));
});

it('普通资源与 KubeJS 的同语言源文件合并保留全部键，也保留非英语源语言和英语的完整内容', async () => {
  const mod = await archive({
    [sourcePath]: '{\r\n "a": "Iron Ingot", "same": "Shared", // comment\n}\r\n',
    'kubejs/assets/example/lang/en_us.json': { b: 'Gold Ingot', same: 'Shared' },
    'assets/example/lang/ru_ru.json': { a: 'Железный слиток', same: 'Общее' },
    'kubejs/assets/example/lang/ru_ru.json': { b: 'Золотой слиток', same: 'Общее' },
  }, 'mod', 'mixed.zip');
  for (const locale of ['en_us', 'ru_ru']) {
    const project = createProject(mod, locale);
    for (const entry of project.entries) entry.manual = entry.key === 'a' ? '铁锭' : entry.key === 'b' ? '金锭' : '共享';
    const zip = await JSZip.loadAsync(await exportCfpa(project, { slug: 'example', version: '1.21' }, mod));
    const root = 'projects/assets/example/1.21/example/lang/';
    expect(files(zip)).toEqual((locale === 'en_us' ? ['en_us', 'zh_cn'] : ['en_us', 'ru_ru', 'zh_cn']).map(name => root + name + '.json'));
    expect(await json(zip, root + 'zh_cn.json')).toEqual({ a: '铁锭', same: '共享', b: '金锭' });
    expect(await json(zip, root + 'en_us.json')).toEqual({ a: 'Iron Ingot', same: 'Shared', b: 'Gold Ingot' });
    if (locale === 'ru_ru') expect(await json(zip, root + 'ru_ru.json')).toEqual({ a: 'Железный слиток', same: 'Общее', b: 'Золотой слиток' });
  }
});

it('仅导出手册也附上已有的源语言文件和原文手册，不写未选中的语言译文', async () => {
  const english = '\uFEFF{\r\n  "a": "Iron Ingot"\r\n}\r\n';
  const handbook = '{\r\n  "name": "Getting started", "pages": ["First page"]\r\n}\r\n';
  const mod = await archive({ [sourcePath]: english, [entryPath]: handbook });
  const project = createProject(mod, 'en_us');
  for (const entry of project.entries) {
    entry.selected = !!entry.patchouli;
    entry.manual = entry.patchouli ? `手册：${entry.source}` : '铁锭';
  }
  const zip = await JSZip.loadAsync(await exportCfpa(project, { slug: 'example', version: '1.21' }, mod));
  const root = 'projects/assets/example/1.21/';
  expect(files(zip)).toEqual([root + 'example/lang/en_us.json', root + entryPath.slice('assets/'.length), root + entryPath.slice('assets/'.length).replace('/en_us/', '/zh_cn/')]);
  expect(await zip.file(root + 'example/lang/en_us.json')!.async('uint8array')).toEqual(new TextEncoder().encode(english));
  expect(await zip.file(root + entryPath.slice('assets/'.length))!.async('uint8array')).toEqual(new TextEncoder().encode(handbook));
  expect(await json(zip, root + entryPath.slice('assets/'.length).replace('/en_us/', '/zh_cn/'))).toEqual({ name: '手册：Getting started', pages: ['手册：First page'] });
});

it('纯手册模组无需 lang 文件，附上所选源语言及已有英语手册；原文手册缺失时明确拒绝', async () => {
  const russianPath = entryPath.replace('/en_us/', '/ru_ru/');
  const russian = '{\r\n  "name": "Начало работы"\r\n}\r\n';
  for (const includeEnglish of [false, true]) {
    const english = '{ "name": "Getting started" }\n';
    const mod = await archive({ [russianPath]: russian, ...(includeEnglish ? { [entryPath]: english } : {}) });
    const project = createProject(mod, 'ru_ru');
    project.entries[0].manual = '开始';
    const zip = await JSZip.loadAsync(await exportCfpa(project, { slug: 'example', version: '1.21' }, mod));
    const root = 'projects/assets/example/1.21/';
    const output = (path: string) => root + path.slice('assets/'.length);
    expect(files(zip)).toEqual([
      ...(includeEnglish ? [output(entryPath)] : []),
      output(russianPath), output(entryPath.replace('/en_us/', '/zh_cn/')),
    ]);
    expect(await zip.file(output(russianPath))!.async('uint8array')).toEqual(new TextEncoder().encode(russian));
    expect(await json(zip, output(entryPath.replace('/en_us/', '/zh_cn/')))).toEqual({ name: '开始' });
    if (includeEnglish) expect(await zip.file(output(entryPath))!.async('uint8array')).toEqual(new TextEncoder().encode(english));
    const other = await archive({ [sourcePath]: { a: 'Iron Ingot' } });
    await expect(exportCfpa(project, { slug: 'example', version: '1.21' }, other)).rejects.toThrow(`${russianPath}：原模组中没有对应的源语言手册`);
  }
});

it('版本目录按模组声明预选，项目名称按命名空间预填', () => {
  expect(cfpaVersionFor({ minecraft: '>=1.21', loader: 'Fabric' })).toBe('1.21-fabric');
  expect(cfpaVersionFor({ minecraft: '[1.20.1,1.20.4)', loader: 'Forge' })).toBe('1.20');
  expect(cfpaVersionFor({ minecraft: '1.16.5', loader: 'NeoForge' })).toBe('1.16');
  expect(cfpaVersionFor({ minecraft: '1.12.2', loader: 'Forge' })).toBe('1.12.2');
  expect(cfpaVersionFor({ minecraft: '1.12.2', loader: 'Fabric' })).toBe('1.12.2');
  expect(cfpaVersionFor({ minecraft: '26.1', loader: 'Fabric' })).toBe('26.1-fabric');
  expect(cfpaVersionFor({ minecraft: '26.1', loader: 'Forge' })).toBe('26.1');
  // 社区没有维护 1.19 的 Fabric 目录，也没有 1.13—1.15，交给用户选择。
  expect(cfpaVersionFor({ minecraft: '1.19.2', loader: 'Fabric' })).toBe('');
  expect(cfpaVersionFor({ minecraft: '1.19.2', loader: 'Forge' })).toBe('1.19');
  expect(cfpaVersionFor({ minecraft: '1.14.4', loader: 'Forge' })).toBe('');
  expect(cfpaVersionFor({ minecraft: '未识别，请选择目标版本', loader: '未识别' })).toBe('');
  for (const minecraft of ['1.12', '1.12.2', '1.16.2', '1.18.2', '1.19.2', '1.20.1', '1.21.1', '26.1']) {
    for (const loader of ['Fabric', 'Forge', 'NeoForge']) {
      const version = cfpaVersionFor({ minecraft, loader });
      expect(version === '' || (CFPA_VERSIONS as readonly string[]).includes(version)).toBe(true);
    }
  }
  expect(cfpaSlugFor({ namespaces: ['Example', 'ftbquests'] })).toBe('example');
  expect(cfpaSlugFor({ namespaces: ['ftbquests'] })).toBe('1UNKNOWN');
});
