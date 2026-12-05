import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { BUILTIN_TERMS, applicableTerms, effectiveTerms, exportTerms, importTerms, parseTerms } from '../src/services/glossary';
import { PROTECTION_PROMPT, protectedTokens } from '../src/services/protection';
import { qualityReport, residualEnglish } from '../src/core/qualityChecks';
import { entryQualityReport, entryWarnings, validateEntry, validateText } from '../src/core/validation';
import { createProject } from '../src/core/project';
import { readArchive } from '../src/core/archives';
import { defaultMetadata, exportArchive } from '../src/core/export';
import type { Entry } from '../src/core/types';

const entry = (source: string, manual: string): Entry => ({ id: 'one', key: 'item.one', namespace: 'example', source, manual, selected: true, status: 'done' });
const blockers = (source: string, value: string) => qualityReport(source, value).filter(issue => issue.blocking);

describe('术语数据与导入导出', () => {
  it('覆盖附件196条并保留既有词，用户词按大小写无关方式覆盖', () => {
    expect(BUILTIN_TERMS).toHaveLength(198);
    expect(new Set(BUILTIN_TERMS.map(term => term.source.toLowerCase())).size).toBe(198);
    expect(BUILTIN_TERMS).toContainEqual({ source: 'Swift Sneak', target: '迅捷潜行' });
    expect(BUILTIN_TERMS).toContainEqual({ source: 'Netherite', target: '下界合金' });
    expect(applicableTerms('Iron Ingot', effectiveTerms([{ source: ' iron ingot ', target: ' 精铁锭 ' }]))).toEqual([{ source: 'iron ingot', target: '精铁锭' }]);
  });

  it('最长词组优先，每处独立命中，不在ID或单词内部套用术语', () => {
    const terms = effectiveTerms([]);
    expect(applicableTerms('Blast Furnace and Furnace', terms).map(term => term.source)).toEqual(['Furnace', 'Blast Furnace']);
    expect(qualityReport('Blast Furnace', '高炉', terms)).toEqual([]);
    expect(qualityReport('Attack Damage', '攻击伤害', terms)).toEqual([]);
    expect(qualityReport('Blaze Rod', '烈焰棒', terms)).toEqual([]);
    expect(applicableTerms('minecraft:diamond item.minecraft.diamond {Diamond} $(l:Diamond) Diamondsomething Diamond_ore', terms)).toEqual([]);
  });

  it('JSON与旧文本往返，舍弃额外字段并报告真实行号', () => {
    const terms = [{ source: 'Iron Ingot', target: '铁锭' }];
    expect(importTerms(exportTerms(terms))).toEqual(terms);
    expect(parseTerms('\uFEFF' + JSON.stringify({ terms: [{ ...terms[0], category: '材料' }] }))).toEqual(terms);
    expect(importTerms('Iron Ingot = 铁锭\r\nDiamond → 钻石')).toEqual([...terms, { source: 'Diamond', target: '钻石' }]);
    expect(parseTerms('')).toEqual([]);
    expect(() => importTerms('\n\nwrong')).toThrow('第 3 行');
  });

  it.each(['{"terms":{}}', '{"terms":[{"source":"Iron","target":2}]}', '{"terms":[null]}', '{"terms":[{"source":" ","target":"铁"}]}', '{bad'])('拒绝错误词表 %s', text => {
    expect(() => importTerms(text)).toThrow('术语');
  });
});

describe('禁翻规则与质量分级', () => {
  it('printf与§既有校验保留，人工只允许有效的格式码修改', () => {
    expect(validateText('%1$s %s %%', '%1$s %%')).toEqual([expect.stringContaining('变量占位符')]);
    expect(validateText('§aWord§r', '§r词§a')).toEqual([expect.stringContaining('颜色或样式码')]);
    expect(validateEntry(entry('§aWord§r', '§b词§r'))).toEqual([]);
    expect(validateEntry(entry('§aWord§r', '§z词§r'))).toContainEqual(expect.stringContaining('无效'));
    expect(validateEntry(entry('Hello {player}', '你好'))).toContainEqual(expect.stringContaining('花括号'));
    expect(validateText('Hello', '')).toEqual(['译文为空']);
    expect(validateText('', '{player}')).toContainEqual(expect.stringContaining('花括号'));
  });

  it.each([
    ['brace', '{player} / {player}', '{player}', 'placeholder'],
    ['resource', 'Use minecraft:stone', '使用 minecraft:cobblestone', 'resource-id'],
    ['resource duplicate', 'minecraft:stone minecraft:stone', 'minecraft:stone', 'resource-id'],
    ['resource added', 'Stone', '石头 minecraft:stone', 'resource-id'],
    ['translation key', 'item.minecraft.diamond', 'item.minecraft.stone', 'translation-key'],
    ['keybind', 'Press key.keyboard.left.shift', '按 key.keyboard.shift', 'keybind'],
    ['url', 'Visit https://example.com/help', '访问 https://example.com/帮助', 'url'],
    ['path', 'Read assets/create/lang/en_us.json', '阅读 assets/create/lang/zh_cn.json', 'path'],
    ['macro changed', '$(l:entry_id)Read$(/l)', '$(l:other)阅读$(/l)', 'macro'],
    ['macro order', '$(l:entry_id)Read$(/l)', '$(/l)阅读$(l:entry_id)', 'macro'],
    ['macro broken', '$(br)Read', '$(br阅读', 'macro'],
  ])('%s 变化必须阻断', (_name, source, value, kind) => {
    expect(blockers(source, value)).toContainEqual(expect.objectContaining({ kind }));
    expect(validateText(source, value)).not.toHaveLength(0);
  });

  it('保留ID和宏时无误报；链接不吞掉后面的中文，也不重复按资源ID检查', () => {
    const source = 'Use {player} %s &e §a $(l:entry_id) minecraft:stone item.minecraft.diamond key.keyboard.shift assets/create/lang/en_us.json https://example.com/help';
    const value = '使用 {player} %s &e §a $(l:entry_id) minecraft:stone item.minecraft.diamond key.keyboard.shift assets/create/lang/en_us.json https://example.com/help';
    expect(qualityReport(source, value, BUILTIN_TERMS)).toEqual([]);
    expect(qualityReport('https://example.com/help', 'https://example.com/help获取帮助')).toEqual([]);
    expect(qualityReport('minecraft:stone.', 'minecraft:stone。')).toEqual([]);
    expect(protectedTokens('https://example.com/help', 'resource-id')).toEqual([]);
    expect(qualityReport('$(l:entry_id)Read$(/l)', '$(l:entry_id)阅读$(/l)')).toEqual([]);
    expect(qualityReport('$(l:https://example.com)Read$(/l)', '$(l:https://example.com)阅读$(/l)')).toEqual([]);
    expect(residualEnglish('$(l:https://example.com)Diamond$(/l)')).toEqual(['Diamond']);
    expect(PROTECTION_PROMPT).toContain('命名空间:路径');
  });

  it('建议不会阻断：&顺序、残留英文、术语、长度；自定义译名可保留英文', () => {
    const item = entry('Diamond &e &l', 'Diamond &l &e');
    expect(validateEntry(item)).toEqual([]);
    expect(entryWarnings(item)).toEqual(expect.arrayContaining([expect.stringContaining('& 颜色'), expect.stringContaining('残留英文'), expect.stringContaining('术语未满足')]));
    expect(entryQualityReport(item).every(issue => !issue.blocking)).toBe(true);
    expect(entryWarnings(entry('Diamond', 'Gem'), [{ source: 'Diamond', target: 'Gem' }])).toEqual([]);
    expect(qualityReport('A fairly long source text', '很长'.repeat(40))).toContainEqual(expect.objectContaining({ kind: 'length', blocking: false }));
    expect(residualEnglish('RF FE TNT Diamond {player} %1$s $(l:entry_id) minecraft:stone assets/demo/lang/en_us.json https://example.com')).toEqual(['Diamond']);
  });

  it('原文变化和机翻错误沿用既有阻断语义', () => {
    expect(validateEntry({ ...entry('Iron', '铁'), sourceChanged: true, status: 'error', error: '机翻失败' })).toEqual(['原文已变化，请复核沿用的中文', '机翻失败']);
  });

  it('实际导出允许建议，但拒绝花括号、宏和资源位置损坏', async () => {
    const zip = new JSZip();
    zip.file('assets/example/lang/en_us.json', JSON.stringify({ test: 'Diamond' }));
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const mod = await readArchive({ name: 'example.jar', size: bytes.length, arrayBuffer: async () => bytes.buffer as ArrayBuffer }, 'mod');
    const project = createProject(mod, 'en_us');
    project.entries[0].manual = 'Diamond';
    await expect(exportArchive(project, { mode: 'new', metadata: defaultMetadata() }, {})).resolves.toBeInstanceOf(Uint8Array);
    for (const source of ['Hello {player}', '$(l:entry_id)Read$(/l)', 'Use minecraft:stone']) {
      project.entries[0] = { ...project.entries[0], source, manual: '缺少受保护内容' };
      await expect(exportArchive(project, { mode: 'new', metadata: defaultMetadata() }, {})).rejects.toThrow('需要处理');
    }
  });
});
