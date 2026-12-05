import { expect, it } from 'vitest';
import { applyFtbQuestTranslations, extractFtbQuestStrings, ftbQuestKey, ftbQuestPath } from '../src/core/ftbQuests';

const source = `{
  // A real chapter field; commas are optional between lines.
  title: 'Chapter title'
  subtitle: "A \\"quoted\\" path \\\\n"
  description: [
    'First line'
    ''
    '{some.translation.key}'
    '{"text":"component is skipped"}'
  ]
  icon: { id: 'minecraft:book', title: 'nested icon title' }
  reward: { command: 'say title: this is not a field', description: 'nested command text' }
  values: [B; 1b, -2b, 3b]
  numeric: { short: 1s, long: 2L, float: 1.5f, double: 2.0d }
  quests: [
    {
      id: 'quest-a'
      title: 'Quest A'
      description: ['A description', 'Second line']
      command: "say \\"title\\": fake"
      icon: { title: 'nested quest icon title' }
    },
    {
      id: 'quest-b'
      title: 'Quest B'
      description: 'Single description'
    }
  ]
}`;

it('只提取章节和任务允许字段，不扫描嵌套对象、命令或注释', () => {
  expect(extractFtbQuestStrings(source)).toEqual([
    { pointer: '/title', key: 'chapter#title', text: 'Chapter title', start: expect.any(Number), end: expect.any(Number) },
    { pointer: '/subtitle', key: 'chapter#subtitle', text: 'A "quoted" path \\n', start: expect.any(Number), end: expect.any(Number) },
    { pointer: '/description/0', key: 'chapter#description/0', text: 'First line', start: expect.any(Number), end: expect.any(Number) },
    { pointer: '/quests/0/title', key: 'quest-a#title', text: 'Quest A', start: expect.any(Number), end: expect.any(Number) },
    { pointer: '/quests/0/description/0', key: 'quest-a#description/0', text: 'A description', start: expect.any(Number), end: expect.any(Number) },
    { pointer: '/quests/0/description/1', key: 'quest-a#description/1', text: 'Second line', start: expect.any(Number), end: expect.any(Number) },
    { pointer: '/quests/1/title', key: 'quest-b#title', text: 'Quest B', start: expect.any(Number), end: expect.any(Number) },
    { pointer: '/quests/1/description', key: 'quest-b#description', text: 'Single description', start: expect.any(Number), end: expect.any(Number) },
  ]);
});

it('用稳定任务 id 生成键，章节路径校验保持明确', () => {
  expect(ftbQuestPath.test('config/ftbquests/quests/chapters/example.snbt')).toBe(true);
  expect(ftbQuestPath.test('config/ftbquests/quests/example.snbt')).toBe(false);
  expect(ftbQuestKey('config/ftbquests/quests/chapters/example.snbt', 'quest-a#title')).toBe('chapters/example.snbt#quest-a#title');

  const reordered = source.replace(/\{\n      id: 'quest-a'[\s\S]*?\n    \},\n    \{\n      id: 'quest-b'[\s\S]*?\n    \}/, `{\n      id: 'quest-b'\n      title: 'Quest B'\n      description: 'Single description'\n    },\n    {\n      id: 'quest-a'\n      title: 'Quest A'\n      description: ['A description'
      'Second line']\n      command: "say \\\"title\\\": fake"\n      icon: { title: 'nested quest icon title' }\n    }`);
  const originalKeys = extractFtbQuestStrings(source).map(item => item.key).sort();
  const reorderedKeys = extractFtbQuestStrings(reordered).map(item => item.key).sort();
  expect(reorderedKeys).toEqual(originalKeys);
});

it('按字符跨度倒序替换，安全转义译文并保留非文案字节', () => {
  const output = applyFtbQuestTranslations(source, {
    '/title': '章节 "一"\\二\n三',
    '/description/0': '第一行',
    '/quests/0/title': '任务甲',
    '/quests/0/description/1': '第二行',
  });
  expect(output).toContain('title: "章节 \\"一\\"\\\\二\\n三"');
  const subtitleLine = source.slice(source.indexOf('  subtitle:'), source.indexOf('\n', source.indexOf('  subtitle:')));
  expect(output).toContain(subtitleLine);
  expect(output).toContain("icon: { id: 'minecraft:book', title: 'nested icon title' }");
  expect(output).toContain("command: 'say title: this is not a field'");
  expect(output).toContain('[B; 1b, -2b, 3b]');
  expect(output).toContain('description: [\n    "第一行"');
  expect(output).toContain('"第二行"');
  expect(output).not.toContain("title: 'Chapter title'");
});

it('空描述和整段语言引用不送翻译，文本组件可跳过', () => {
  const items = extractFtbQuestStrings(source);
  expect(items.some(item => item.text === '')).toBe(false);
  expect(items.some(item => item.text === '{some.translation.key}')).toBe(false);
  expect(items.some(item => item.text.includes('component is skipped'))).toBe(false);
});

it('缺少或重复任务 id、重复字段、坏转义和残缺语法都明确失败', () => {
  expect(() => extractFtbQuestStrings(source.replace("id: 'quest-a'\n      title: 'Quest A'", "title: 'No id'"))).toThrow('缺少非空字符串 id');
  expect(() => extractFtbQuestStrings(source.replace("id: 'quest-b'", "id: 'quest-a'"))).toThrow('重复任务 id');
  expect(() => extractFtbQuestStrings("{ title: 'one'\n title: 'two' }")).toThrow('重复字段');
  expect(() => extractFtbQuestStrings("{ title: 'bad\\q' }")).toThrow('无效的字符串转义');
  expect(() => extractFtbQuestStrings("{ title: 'unfinished' ")).toThrow();
  expect(() => extractFtbQuestStrings('{ title: """three quotes""" }')).toThrow('三引号');
  expect(() => extractFtbQuestStrings('{ title: "{\\"text\\":"bad"" }')).toThrow();
});

it('apply 只接受本次解析支持的 pointer', () => {
  expect(() => applyFtbQuestTranslations(source, { '/quests/0/reward/title': 'wrong' })).toThrow('不支持的文案位置');
  expect(() => applyFtbQuestTranslations(source, { '/quests/0/description/9': 'wrong' })).toThrow('不支持的文案位置');
});
