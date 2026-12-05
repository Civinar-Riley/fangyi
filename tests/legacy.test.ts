import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { parseLanguage, readArchive } from '../src/core/archives';
import { defaultMetadata, exportArchive, TARGETS } from '../src/core/export';
import { legacyLangPath, parseLang, serializeLang } from '../src/core/langLegacy';
import { createProject, mergePack } from '../src/core/project';
import { parseLanguageTolerant } from '../src/core/tolerantJson';

async function archive(files: Record<string, string>, kind: 'mod' | 'pack' = 'mod') {
  const zip = new JSZip();
  Object.assign(zip, { comment: 'keep archive comment' });
  for (const [path, content] of Object.entries(files)) zip.file(path, content);
  const data = await zip.generateAsync({ type: 'arraybuffer' });
  return readArchive({ name: kind === 'mod' ? 'legacy.jar' : 'pack.zip', size: data.byteLength, arrayBuffer: async () => data }, kind);
}
const source = 'assets/example/lang/en_US.lang';
const chinese = 'assets/example/lang/zh_CN.lang';
const modernSource = 'assets/example/lang/en_us.json';
const modernChinese = 'assets/example/lang/zh_cn.json';
const legacyFiles = { [source]: 'item.name=Iron\ncount=Count: %s\n', 'Example.class': 'class bytes' };
async function translated(files: Record<string, string> = legacyFiles) {
  const mod = await archive(files);
  const project = createProject(mod, 'en_us');
  project.entries.find(entry => entry.key === 'item.name')!.manual = '铁';
  project.entries.find(entry => entry.key === 'count')!.selected = false;
  return { mod, project };
}

describe('旧式语言表', () => {
  it('按首个字面等号解析，保留反斜杠、内嵌等号与井号，逐行报告问题', () => {
    const result = parseLang('\uFEFF# comment\r\nitem=First\r\nitem=后值\r\ninvalid\r\n=empty key\r\nurl=https://x?a=b#c\r\nline=literal\\ntext\r\nempty=\r\n');
    expect(result.values).toEqual({ item: '后值', url: 'https://x?a=b#c', line: 'literal\\ntext', empty: '' });
    expect(result.issues.map(issue => issue.line)).toEqual([3, 4, 5]);
    expect(result.skippedLines).toEqual([4, 5]);
    expect(parseLang('key\\=value=rest').values).toEqual({ 'key\\': 'value=rest' });
    expect(legacyLangPath.test(source)).toBe(true);
    expect(legacyLangPath.test('Assets/example/lang/en_US.lang')).toBe(false);
  });

  it('序列化不增加标记，保留字面反斜杠，拒绝旧格式无法表示的键', () => {
    expect(serializeLang({ a: '甲', b: 'x=y#z', c: 'literal\\n' })).toBe('a=甲\nb=x=y#z\nc=literal\\n\n');
    expect(parseLang(serializeLang({ a: '甲', b: 'x=y#z', c: 'literal\\n' })).values).toEqual({ a: '甲', b: 'x=y#z', c: 'literal\\n' });
    for (const key of ['', 'bad=key', '#comment', ' leading']) {
      expect(() => serializeLang({ [key]: '值' })).toThrow('翻译键');
    }
    expect(() => serializeLang({ a: '末尾空格 ' })).toThrow('末尾有空白');
  });

  it.each(['\r\n', '\n', '\r'])('拒绝译文和翻译键中的实际换行 %j，并指出翻译键', newline => {
    expect(() => serializeLang({ 'item.name': `甲${newline}乙` })).toThrow('翻译键“item.name”的译文含实际换行');
    const key = `item${newline}name`;
    expect(() => serializeLang({ [key]: '值' })).toThrow(`翻译键 ${JSON.stringify(key)} 含实际换行`);
  });

  it('归档规范化旧式大小写，并经原有流程采用自带中文', async () => {
    const mod = await archive({ ...legacyFiles, [chinese]: 'item.name=旧铁\ninvalid\nitem.name=铁\n' });
    expect(mod.locales).toEqual(['en_us', 'zh_cn']);
    const project = createProject(mod, 'en_us');
    expect(project.entries[0]).toMatchObject({ source: 'Iron', mod: '铁' });
    expect(mod.issues.map(issue => issue.path)).toEqual([chinese, chinese]);
    expect(mod.issues[0].message).toContain('第 2 行');
  });

  it('混合归档始终优先现代 JSON，提示重叠且不放宽现代路径大小写', async () => {
    for (const files of [
      { [modernSource]: '{"a":"JSON"}', [source]: 'a=legacy' },
      { [source]: 'a=legacy', [modernSource]: '{"a":"JSON"}' },
    ]) {
      const mod = await archive({ ...files, 'assets/example/lang/FR_fr.json': '{"a":"ignored"}' });
      expect(mod.languages.example.en_us).toEqual({ a: 'JSON' });
      expect(mod.locales).toEqual(['en_us']);
      expect(mod.issues[0].message).toContain('同一语言存在多个文件');
    }
  });
});

describe('宽容 JSON', () => {
  it('逐项报告注释、尾逗号、解码后的重复键和非字符串，字符串内容不变', () => {
    const input = '{\n// note\n"url":"https://x/*literal*/,}",\n"a":"first", "\\u0061":"last", /* note */ "bad":42, "other":{"a":true,},\n}';
    const result = parseLanguageTolerant(input, 'test.json');
    expect(result.values).toEqual({ url: 'https://x/*literal*/,}', a: 'last' });
    expect(result.repairs.filter(message => message.includes('注释'))).toHaveLength(2);
    expect(result.repairs.filter(message => message.includes('尾逗号'))).toHaveLength(2);
    expect(result.repairs.filter(message => message.includes('重复'))).toHaveLength(1);
    expect(result.skippedKeys).toEqual(['bad', 'other']);
    expect(() => parseLanguage('{"a":"first", "\\u0061":"last"}', 'strict.json')).toThrow('重复');
  });

  it('转义引号和反斜杠不影响扫描，字符串中的尾逗号原样保留', () => {
    const values = { a: 'quote " //not comment ,}', b: 'slash \\', c: '/* text */,]' };
    const input = JSON.stringify(values).replace(/}$/, ',}');
    expect(parseLanguageTolerant(input, 'escaped.json').values).toEqual(values);
    expect(parseLanguage(JSON.stringify(values), 'valid.json')).toEqual(values);
  });

  it.each(['{"a":"x" /* unterminated', '{"a":tr/*comment*/ue}', '{"a":"x",,}', '{"a":}', '["text"]', "{'a':'text'}"])(
    '不能修复的内容仍明确失败：%s', input => {
      expect(() => parseLanguageTolerant(input, 'broken.json')).toThrow('broken.json');
    },
  );

  it('归档导入通过现有 issues 报告修复；有效现代 JSON 没有修复提示', async () => {
    const mod = await archive({ [modernSource]: '{//comment\n"a":"first","a":"last","skip":null,}', [modernChinese]: '{"a":"译文"}' });
    expect(mod.languages.example.en_us).toEqual({ a: 'last' });
    expect(mod.issues).toHaveLength(4);
    expect(mod.issues.every(issue => issue.path === modernSource)).toBe(true);
    expect(createProject(mod, 'en_us').issues).toEqual(mod.issues);
    const valid = await archive({ [modernSource]: '{"a":"Hello"}' });
    expect(valid.issues).toEqual([]);
  });
});

describe('旧版导出与保留原包', () => {
  it.each(['\r\n', '\n', '\r'])('实际换行 %j 阻止格式 3 资源包和旧 JAR 导出，JSON 原样往返', async newline => {
    const { mod, project } = await translated();
    const value = `第一行${newline}第二行`;
    project.entries.find(entry => entry.key === 'item.name')!.manual = value;
    const packPath = 'assets/example/lang/zh_cn.lang';
    await expect(exportArchive(project, { mode: 'new', metadata: defaultMetadata('旧版', 3) }, {}))
      .rejects.toThrow(`${packPath}：翻译键“item.name”的译文含实际换行`);
    const pack = await archive({ 'pack.mcmeta': JSON.stringify(defaultMetadata('旧版', 3)), [chinese]: 'item.name=旧铁\n' }, 'pack');
    await expect(exportArchive(project, { mode: 'merge', metadata: pack.metadata! }, { pack }))
      .rejects.toThrow(`${chinese}：翻译键“item.name”的译文含实际换行`);
    await expect(exportArchive(project, { mode: 'jar', metadata: {} }, { mod }))
      .rejects.toThrow(`${chinese}：翻译键“item.name”的译文含实际换行`);
    expect(mod.zip.file(chinese)).toBeNull();
    expect(await pack.zip.file(chinese)!.async('string')).toBe('item.name=旧铁\n');

    const json = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: defaultMetadata() }, {}));
    expect(parseLanguage(await json.file(modernChinese)!.async('string'), modernChinese)['item.name']).toBe(value);
    const modern = await translated({ [modernSource]: '{"item.name":"Iron","count":"Count: %s"}' });
    modern.project.entries.find(entry => entry.key === 'item.name')!.manual = value;
    const jar = await JSZip.loadAsync(await exportArchive(modern.project, { mode: 'jar', metadata: {} }, { mod: modern.mod }));
    expect(parseLanguage(await jar.file(modernChinese)!.async('string'), modernChinese)['item.name']).toBe(value);
  });

  it('新资源包按格式 3 写小写 .lang，现代目标仍写 JSON，旧中文孤立键保留', async () => {
    const { project } = await translated({ ...legacyFiles, [chinese]: 'orphan=旧键' });
    expect(TARGETS.find(target => target.value === '1.12.2')?.format).toBe(3);
    const legacy = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: defaultMetadata('旧版', 3) }, {}));
    expect(parseLang(await legacy.file('assets/example/lang/zh_cn.lang')!.async('string')).values).toEqual({ 'item.name': '铁', orphan: '旧键' });
    expect(legacy.file(modernChinese)).toBeNull();
    expect(JSON.parse(await legacy.file('pack.mcmeta')!.async('string')).pack.pack_format).toBe(3);
    const modern = await JSZip.loadAsync(await exportArchive(project, { mode: 'new', metadata: defaultMetadata() }, {}));
    expect(JSON.parse(await modern.file(modernChinese)!.async('string'))).toEqual({ 'item.name': '铁', orphan: '旧键' });
  });

  it('旧包合并保留目标大小写、未选键、其他文件、元数据原字节和归档注释，原输入不变', async () => {
    const metadataText = '{ "pack": {"pack_format":3,"description":"原包"},"custom":true }';
    const pack = await archive({ 'pack.mcmeta': metadataText, [chinese]: 'item.name=旧铁\nuntouched=不改\n', 'pack.png': 'icon', 'assets/other/lang/zh_CN.lang': 'other=其他模组', 'extra.bin': 'binary' }, 'pack');
    const { mod, project } = await translated();
    const merged = mergePack(project, pack);
    expect(merged.entries[0].pack).toBe('旧铁');
    const result = await JSZip.loadAsync(await exportArchive(merged, { mode: 'merge', metadata: pack.metadata! }, { mod, pack }));
    expect(parseLang(await result.file(chinese)!.async('string')).values).toEqual({ 'item.name': '铁', untouched: '不改' });
    for (const [path, file] of Object.entries(pack.zip.files)) {
      if (!file.dir && path !== chinese) expect(await result.file(path)!.async('uint8array'), path).toEqual(await file.async('uint8array'));
    }
    expect(await pack.zip.file(chinese)!.async('string')).toBe('item.name=旧铁\nuntouched=不改\n');
    expect((result as JSZip & { comment: string }).comment).toBe('keep archive comment');
  });

  it('JAR 跟随原语言格式和大小写，保留代码；签名及多版本限制仍生效', async () => {
    const { mod, project } = await translated();
    const output = await JSZip.loadAsync(await exportArchive(project, { mode: 'jar', metadata: {} }, { mod }));
    expect(await output.file(chinese)!.async('string')).toBe('item.name=铁\n');
    expect(output.file(modernChinese)).toBeNull();
    expect(await output.file('Example.class')!.async('string')).toBe('class bytes');
    const restrictions: Record<string, string>[] = [
      { 'META-INF/SIGN.RSA': 'signature' },
      { 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nSHA-256-Digest: digest\n' },
      { 'META-INF/versions/9/assets/example/lang/en_us.json': '{}' },
    ];
    for (const restriction of restrictions) {
      const restricted = await archive({ ...legacyFiles, ...restriction });
      expect(restricted.jarRestriction).toBeTruthy();
      await expect(exportArchive(project, { mode: 'jar', metadata: {} }, { mod: restricted })).rejects.toThrow(restricted.jarRestriction);
    }
    const modern = await translated({ [modernSource]: '{"item.name":"Iron","count":"Count: %s"}', 'Example.class': 'class bytes' });
    const modernOutput = await JSZip.loadAsync(await exportArchive(modern.project, { mode: 'jar', metadata: defaultMetadata('ignored', 3) }, { mod: modern.mod }));
    expect(modernOutput.file(modernChinese)).not.toBeNull();
    expect(modernOutput.file(chinese)).toBeNull();
  });

  it('大小写重复目标、跳过的坏行和非字符串值阻止破坏性合并；独立包仍可导出', async () => {
    const { project } = await translated();
    const targets: Record<string, string>[] = [
      { [chinese]: 'item.name=旧铁\ninvalid' },
      { [chinese]: 'item.name=旧铁', 'assets/example/lang/zh_cn.lang': 'item.name=另一值' },
      { [modernChinese]: '{"item.name":"旧铁","unrelated":3}' },
      { [modernChinese]: '{broken' },
    ];
    for (const target of targets) {
      const mod = await archive({ ...legacyFiles, ...target, ...(modernChinese in target ? { [modernSource]: '{"item.name":"Iron"}' } : {}) });
      await expect(exportArchive(project, { mode: 'jar', metadata: {} }, { mod })).rejects.toThrow();
    }
    await expect(exportArchive(project, { mode: 'new', metadata: defaultMetadata('独立包', 3) }, {})).resolves.toBeInstanceOf(Uint8Array);
  });

  it('只有无损修复的目标 JSON 可合并，保留未选择的键', async () => {
    const { project } = await translated();
    const pack = await archive({ 'pack.mcmeta': JSON.stringify(defaultMetadata()), [modernChinese]: '{// note\n"item.name":"旧铁","keep":"保留","keep":"最后保留",}' }, 'pack');
    const output = await JSZip.loadAsync(await exportArchive(project, { mode: 'merge', metadata: pack.metadata! }, { pack }));
    expect(JSON.parse(await output.file(modernChinese)!.async('string'))).toEqual({ 'item.name': '铁', keep: '最后保留' });
    expect(pack.issues.some(issue => issue.message.includes('重复'))).toBe(true);
  });
});
