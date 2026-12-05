import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { readArchive } from '../src/core/archives';
import { createProject, mergePack, resolveValue } from '../src/core/project';
import { backupProject, restoreProject } from '../src/core/storage';
import { defaultMetadata, exportArchive, exportSummary } from '../src/core/export';

async function archive(files: Record<string, unknown>, kind: 'mod' | 'pack' = 'mod') {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  const data = await zip.generateAsync({ type: 'uint8array' });
  return readArchive({ name: kind === 'mod' ? 'example.jar' : 'example.zip', size: data.length, arrayBuffer: async () => data.buffer as ArrayBuffer }, kind);
}
const sourcePath = 'assets/example/lang/en_us.json';
const targetPath = 'assets/example/lang/de_de.json';
const chinesePath = 'assets/example/lang/zh_cn.json';

it('目标语言决定已有译文识别与合并，其他语言不参与补缺', async () => {
  const mod = await archive({ [sourcePath]: { a: 'First', b: 'Second' }, [chinesePath]: { a: '中文甲', b: '中文乙' }, [targetPath]: { a: 'Erste' } });
  const project = createProject(mod, 'en_us', undefined, 'de_de');
  expect(project.targetLocale).toBe('de_de');
  expect(resolveValue(project.entries[0]).value).toBe('Erste');
  expect(resolveValue(project.entries[1]).origin).toBe('missing');
  const pack = await archive({ 'pack.mcmeta': defaultMetadata(), [targetPath]: { b: 'Zweite' }, [chinesePath]: { a: '不采用' } }, 'pack');
  const merged = mergePack(project, pack);
  expect(merged.entries[0].pack).toBeUndefined();
  expect(resolveValue(merged.entries[1]).value).toBe('Zweite');
});

it('切换目标不沿用旧人工、机翻、来源选择或旧键；同目标更新继续沿用', async () => {
  const mod = await archive({ [sourcePath]: { a: 'First' }, [chinesePath]: { old: '旧中文' }, [targetPath]: { a: 'Erste' } });
  const previous = createProject(mod, 'en_us');
  Object.assign(previous.entries[0], { manual: '人工中文', machine: '机器中文', pack: '资源包中文', preferred: 'machine', 'personal-dict': '词典中文', memory: '记忆中文' });
  const next = createProject(mod, 'en_us', previous, 'de_de');
  expect(next.entries).toHaveLength(1);
  expect(next.entries[0]).toMatchObject({ mod: 'Erste' });
  for (const field of ['manual', 'machine', 'pack', 'preferred', 'personal-dict', 'memory'] as const) expect(next.entries[0][field]).toBeUndefined();
  const same = createProject(mod, 'en_us', previous);
  expect(same.entries[0].manual).toBe('人工中文');
  expect(same.entries.some(entry => entry.key === 'old')).toBe(true);
});

it('中文可作为其他目标的源语言，同源同目标不能创建任务', async () => {
  const mod = await archive({ [chinesePath]: { a: '你好' }, [sourcePath]: { a: 'Hello' } });
  expect(createProject(mod, 'zh_cn', undefined, 'en_us').entries[0]).toMatchObject({ source: '你好', mod: 'Hello' });
  expect(() => createProject(mod, 'en_us', undefined, 'en_us')).toThrow('不能相同');
});

it('备份保存目标，旧备份缺省简体中文，非法路径语言代码拒绝恢复', async () => {
  const project = createProject(await archive({ [sourcePath]: { a: 'First' } }), 'en_us', undefined, 'de_de');
  expect(restoreProject(backupProject(project)).targetLocale).toBe('de_de');
  const { targetLocale: omitted, ...legacy } = project;
  expect(omitted).toBe('de_de');
  expect(restoreProject(JSON.stringify(legacy)).targetLocale).toBe('zh_cn');
  expect(() => restoreProject(JSON.stringify({ ...project, targetLocale: '../bad' }))).toThrow('目标语言');
});

it('非中文目标独立包、合并包及 JAR 都写正确路径，保留其他语言原文', async () => {
  const mod = await archive({ [sourcePath]: { a: 'First %s' }, [chinesePath]: { a: '第一 %s' }, 'Example.class': 'CODE' });
  const project = createProject(mod, 'en_us', undefined, 'de_de');
  project.entries[0].manual = 'Erste %s';
  const metadata = defaultMetadata();
  const fresh = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata }, {}));
  expect(JSON.parse(await fresh.file(targetPath)!.async('string'))).toEqual({ a: 'Erste %s' });
  expect(fresh.file(chinesePath)).toBeNull();
  const pack = await archive({ 'pack.mcmeta': metadata, [targetPath]: { a: 'Alt %s', old: 'Bleibt' }, [chinesePath]: { a: '中文保留' }, 'extra.txt': 'KEEP' }, 'pack');
  expect(exportSummary(project, pack)[0].action).toBe('覆盖');
  for (const [mode, base] of [['merge', pack], ['jar', mod]] as const) {
    const output = await JSZip.loadAsync(await exportArchive(project, { mode, metadata }, { pack, mod }));
    expect(JSON.parse(await output.file(targetPath)!.async('string')).a).toBe('Erste %s');
    for (const [path, file] of Object.entries(base.zip.files)) {
      if (!file.dir && path !== targetPath) expect(await output.file(path)!.async('uint8array')).toEqual(await file.async('uint8array'));
    }
    if (mode === 'merge') expect(JSON.parse(await output.file(targetPath)!.async('string')).old).toBe('Bleibt');
  }
});

it('自定义语言代码沿用归档规则，不强制包含地区后缀', async () => {
  const mod = await archive({ [sourcePath]: { a: 'First' } });
  const project = createProject(mod, 'en_us', undefined, 'tok');
  project.entries[0].manual = 'nanpa wan';
  const restored = restoreProject(backupProject(project));
  const zip = await JSZip.loadAsync(await exportArchive(restored, { mode: 'new', metadata: defaultMetadata() }, {}));
  expect(JSON.parse(await zip.file('assets/example/lang/tok.json')!.async('string'))).toEqual({ a: 'nanpa wan' });
});

it('旧式非中文目标沿用区域大小写并保护其他语言', async () => {
  const mod = await archive({ 'assets/example/lang/en_US.lang': 'a=First\n', 'assets/example/lang/zh_CN.lang': 'a=保留\n' });
  const project = createProject(mod, 'en_us', undefined, 'de_de');
  project.entries[0].manual = 'Erste';
  const jar = await JSZip.loadAsync(await exportArchive(project, { mode: 'jar', metadata: {} }, { mod }));
  expect(await jar.file('assets/example/lang/de_DE.lang')!.async('string')).toContain('a=Erste');
  expect(await jar.file('assets/example/lang/zh_CN.lang')!.async('string')).toBe('a=保留\n');
  const pack = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: defaultMetadata('Alt', 3) }, {}));
  expect(await pack.file('assets/example/lang/de_de.lang')!.async('string')).toContain('a=Erste');
});
