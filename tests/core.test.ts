import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { entryId, parseLanguage, readArchive } from '../src/core/archives';
import { conflicts, createProject, matchesOriginal, mergePack, resolveValue } from '../src/core/project';
import { defaultMetadata, exportArchive, metadataSupports, validateMetadata } from '../src/core/export';
import { backupProject, restoreProject } from '../src/core/storage';
import { formatCodes, placeholders, validateEntry, validateText } from '../src/core/validation';
import type { Entry } from '../src/core/types';

async function archive(files: Record<string, unknown>, kind: 'mod' | 'pack' = 'mod', name = kind === 'mod' ? 'example.jar' : 'existing.zip') {
  const zip = new JSZip();
  for (const [file, contents] of Object.entries(files)) zip.file(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return readArchive({ name, size: bytes.length, arrayBuffer: async () => bytes.buffer as ArrayBuffer }, kind);
}
const sourcePath = 'assets/example/lang/en_us.json';
const chinesePath = 'assets/example/lang/zh_cn.json';
const source = { 'item.example.iron': 'Iron Ingot', 'tooltip.example.count': 'Stored: %s / %s' };
const files = { [sourcePath]: source, 'fabric.mod.json': { name: 'Example', version: '1.0', depends: { minecraft: '>=1.21' } } };

it('仅扫描标准语言路径，多个命名空间同名键互不覆盖', async () => {
  const mod = await archive({ ...files, 'assets/second/lang/en_us.json': { 'item.example.iron': 'Gold Ingot' }, 'config/other.json': { unexpected: 'ignored' } });
  const project = createProject(mod, 'en_us');
  expect(mod.namespaces).toEqual(['example', 'second']);
  expect(project.entries).toHaveLength(3);
  expect(new Set(project.entries.map(item => item.id)).size).toBe(3);
  expect(mod.info).toEqual({ name: 'Example', version: '1.0', minecraft: '>=1.21', loader: 'Fabric' });
});

it('无英文时不猜测源语言，所选语言缺失的命名空间有提示', async () => {
  const mod = await archive({ 'assets/example/lang/ru_ru.json': { a: 'Привет' }, 'assets/second/lang/en_us.json': { a: 'Hello' } });
  expect(() => createProject(mod, 'de_de')).toThrow('没有这个源语言');
  const project = createProject(mod, 'ru_ru');
  expect(project.entries).toHaveLength(1);
  expect(project.issues[0].path).toBe('assets/second/lang/ru_ru.json');
  expect(() => createProject(mod, 'zh_cn')).toThrow('源语言与目标语言不能相同');
});

it('解析错误、重复键和非字符串值不会静默当作正常语言', async () => {
  expect(() => parseLanguage('{"a":"one","a":"two"}', sourcePath)).toThrow('重复');
  expect(() => parseLanguage('{"a":2}', sourcePath)).toThrow('不是字符串');
  expect(() => parseLanguage('{"a":}', sourcePath)).toThrow('JSON');
  expect(parseLanguage('\uFEFF{"a":"a \\"quoted\\" value"}', sourcePath)).toEqual({ a: 'a "quoted" value' });
  const mod = await archive({ ...files, 'assets/broken/lang/zh_cn.json': '{bad' });
  expect(mod.issues).toHaveLength(1);
  expect(mod.languages.broken).toBeUndefined();
});

it('人工 > 资源包 > 模组 > 机器，合并立即参与补缺并提供来源冲突', async () => {
  const mod = await archive({ ...files, [chinesePath]: { 'item.example.iron': '旧铁锭' } });
  const pack = await archive({ 'pack.mcmeta': defaultMetadata(), [chinesePath]: { 'item.example.iron': '铁锭', 'tooltip.example.count': '已储存：%s / %s' } }, 'pack');
  const original = createProject(mod, 'en_us');
  expect(resolveValue(original.entries[1]).origin).toBe('missing');
  const project = mergePack(original, pack);
  expect(project.entries.every(item => resolveValue(item).origin === 'pack')).toBe(true);
  expect(conflicts(project.entries[0])).toHaveLength(2);
  const entry = { ...project.entries[0], manual: '精制铁锭', machine: '机翻' };
  expect(resolveValue(entry)).toEqual({ value: '精制铁锭', origin: 'manual' });
  expect(resolveValue({ ...entry, manual: undefined, preferred: 'machine' })).toEqual({ value: '机翻', origin: 'machine' });
});

it('版本更新沿用中文、标记原文变化、新增缺项并保留旧键', async () => {
  const oldMod = await archive(files);
  const previous = createProject(oldMod, 'en_us');
  previous.entries[0].manual = '铁锭';
  previous.entries[1].manual = '已储存：%s / %s';
  const newer = await archive({ [sourcePath]: { 'item.example.iron': 'Pure Iron Ingot', added: 'New item' } }, 'mod', 'new.jar');
  const updated = createProject(newer, 'en_us', previous);
  expect(updated.entries.find(item => item.key === 'item.example.iron')).toMatchObject({ manual: '铁锭', sourceChanged: true, previousSource: 'Iron Ingot' });
  expect(updated.entries.find(item => item.key === 'added')?.status).toBe('pending');
  expect(updated.entries.find(item => item.key === 'tooltip.example.count')).toMatchObject({ orphan: true, selected: false });
  expect(validateEntry(updated.entries[0])).toContain('原文已变化，请复核沿用的中文');
  expect(matchesOriginal(previous, oldMod)).toBe(true);
  expect(matchesOriginal(previous, newer)).toBe(false);
});

it('占位符数量、位置写法、格式码顺序和空译文都要检查', () => {
  expect(placeholders('%1$s %02d %%')).toEqual(['%1$s', '%02d', '%%']);
  expect(validateText('Stored: %s / %s', '已储存：%s')).not.toHaveLength(0);
  expect(validateText('%1$s', '%s')).not.toHaveLength(0);
  expect(validateText('§aIron§r', '§b铁§r')).not.toHaveLength(0);
  expect(validateText('§aIron§r', '§b铁§r', true)).toEqual([]);
  expect(validateText('Iron', '')).toEqual(['译文为空']);
  expect(formatCodes('§aIron§r')).toEqual(['§a', '§r']);
});

it('备份只保留任务字段，不包含认证信息，恢复运行状态为待处理', async () => {
  const project = createProject(await archive(files), 'en_us');
  project.entries[0].status = 'running';
  const mixed = { ...project, apiKey: 'must-not-export', settings: { authorization: 'hidden' }, entries: project.entries.map(item => ({ ...item, apiKey: 'entry-secret' })) };
  const json = backupProject(mixed);
  expect(json).not.toContain('must-not-export');
  expect(json).not.toContain('entry-secret');
  expect(json).not.toContain('authorization');
  expect(restoreProject(json).entries[0].status).toBe('pending');
  expect(() => restoreProject('{"schemaVersion":1}')).toThrow('备份');
});

describe('三种导出', () => {
  it('新资源包输出命名空间、已选中文和版本元数据', async () => {
    const mod = await archive(files);
    const project = createProject(mod, 'en_us');
    project.entries[0].manual = '铁锭';
    project.entries[1].selected = false;
    const zip = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: defaultMetadata('测试说明', 22) }, {}));
    expect(JSON.parse(await zip.file(chinesePath)!.async('string'))).toEqual({ 'item.example.iron': '铁锭' });
    expect(JSON.parse(await zip.file('pack.mcmeta')!.async('string')).pack.pack_format).toBe(22);
    expect(zip.file('fabric.mod.json')).toBeNull();
  });

  it('合并仅改选中中文并逐个保留其他文件内容，原包不变', async () => {
    const metadata = { pack: { pack_format: 34, description: { text: '原包' } }, custom: { keep: true } };
    const pack = await archive({
      'pack.mcmeta': metadata,
      [chinesePath]: { 'item.example.iron': '旧译文', unrelated: '保留旧键' },
      'assets/other/lang/zh_cn.json': { same: '另一模组' },
      'assets/example/lang/de_de.json': { same: 'Hallo' },
      'assets/other/textures/test.bin': 'BINARY CONTENT', 'pack.png': 'PNG content',
    }, 'pack');
    const project = mergePack(createProject(await archive(files), 'en_us'), pack);
    project.entries[0].manual = '新铁锭';
    project.entries[1].selected = false;
    const output = await JSZip.loadAsync(await exportArchive(project, { mode: 'merge', metadata }, { pack }));
    expect(JSON.parse(await output.file(chinesePath)!.async('string'))).toEqual({ 'item.example.iron': '新铁锭', unrelated: '保留旧键' });
    for (const [name, file] of Object.entries(pack.zip.files)) {
      if (file.dir || name === chinesePath) continue;
      expect(await output.file(name)!.async('uint8array'), name).toEqual(await file.async('uint8array'));
    }
    expect(JSON.parse(await pack.zip.file(chinesePath)!.async('string'))['item.example.iron']).toBe('旧译文');
  });

  it('JAR 保留代码及无关资源，签名包和损坏的目标文件禁止改包', async () => {
    const mod = await archive({ ...files, 'Example.class': 'CLASS DATA' });
    const project = createProject(mod, 'en_us');
    project.entries[0].manual = '铁锭'; project.entries[1].selected = false;
    const zip = await JSZip.loadAsync(await exportArchive(project, { mode: 'jar', metadata: {} }, { mod }));
    expect(await zip.file('Example.class')!.async('string')).toBe('CLASS DATA');
    const signed = await archive({ ...files, 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nName: data\nSHA-256-Digest: signature\n' });
    expect(signed.jarRestriction).toContain('签名摘要');
    await expect(exportArchive(project, { mode: 'jar', metadata: {} }, { mod: signed })).rejects.toThrow('签名');
    const broken = await archive({ ...files, [chinesePath]: '{broken' });
    await expect(exportArchive(project, { mode: 'jar', metadata: {} }, { mod: broken })).rejects.toThrow('JSON');
  });

  it('选中的问题译文不可直接交付', async () => {
    const project = createProject(await archive(files), 'en_us');
    project.entries[0].manual = '铁锭'; project.entries[1].manual = '丢了变量';
    await expect(exportArchive(project, { mode: 'new', metadata: defaultMetadata() }, {})).rejects.toThrow('需要处理');
  });
});

it('元数据支持不同已声明版本，原说明组件与范围可保留', () => {
  expect(validateMetadata(defaultMetadata('包说明', 34))).toEqual([]);
  expect(validateMetadata({ pack: { pack_format: 34, description: { text: '说明' }, supported_formats: [22, 34] } })).toEqual([]);
  expect(validateMetadata({ pack: { pack_format: 34, description: '说明', supported_formats: [34, 22] } })).not.toEqual([]);
  expect(metadataSupports(defaultMetadata(), 22)).toBe(false);
  expect(metadataSupports({ pack: { pack_format: 34, supported_formats: { min_inclusive: 22, max_inclusive: 34 } } }, 22)).toBe(true);
});

it.skipIf(!['steelftgs-1.0.3.jar', 'steelftgs-1.0.4.jar', 'Axiombrae自用模组汉化包1.21.1.zip'].every(name => existsSync(path.resolve('测试资料', name))))('真实样本：两版各12条、无中文、英文未变，899条目资源包合并完整保留（需本机测试资料）', async () => {
  const readSample = async (name: string, kind: 'mod' | 'pack') => {
    const bytes = await readFile(path.resolve('测试资料', name));
    return readArchive({ name, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }, kind);
  };
  const old = await readSample('steelftgs-1.0.3.jar', 'mod');
  const mod = await readSample('steelftgs-1.0.4.jar', 'mod');
  expect(mod.info).toMatchObject({ version: '1.0.4', minecraft: '[1.21.1,1.22)', loader: 'NeoForge' });
  const initial = createProject(old, 'en_us');
  expect(initial.entries).toHaveLength(12);
  expect(initial.entries.every(item => resolveValue(item).origin === 'missing')).toBe(true);
  const updated = createProject(mod, 'en_us', initial);
  expect(updated.entries.some(item => item.sourceChanged || item.orphan)).toBe(false);
  const pack = await readSample('Axiombrae自用模组汉化包1.21.1.zip', 'pack');
  expect(pack.namespaces).toHaveLength(214);
  expect(pack.issues).toEqual([]);
  const merged = mergePack(updated, pack);
  expect(merged.entries.every(item => resolveValue(item).origin === 'missing')).toBe(true);
  merged.entries[0].manual = '测试译文';
  merged.entries.slice(1).forEach(item => { item.selected = false; });
  const bytes = await exportArchive(merged, { mode: 'merge', metadata: pack.metadata! }, { pack });
  const output = await JSZip.loadAsync(bytes);
  for (const [name, file] of Object.entries(pack.zip.files)) {
    if (!file.dir) expect(Buffer.compare(Buffer.from(await output.file(name)!.async('uint8array')), Buffer.from(await file.async('uint8array'))), name).toBe(0);
  }
  const newPath = `assets/${merged.entries[0].namespace}/lang/zh_cn.json`;
  expect(JSON.parse(await output.file(newPath)!.async('string'))[merged.entries[0].key]).toBe('测试译文');
}, 30000);
