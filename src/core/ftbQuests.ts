export interface FtbQuestLocation { path: string; pointer: string }
export type FtbQuestFiles = Record<string, string>;
export const ftbQuestPath = /^config\/ftbquests\/quests\/chapters\/([^/]+\.snbt)$/;

type NumberType = 'B' | 'S' | 'I' | 'L' | 'F' | 'D';
type Node =
  | { kind: 'object'; fields: Map<string, Node> }
  | { kind: 'list'; items: Node[] }
  | { kind: 'typedArray'; items: Node[] }
  | { kind: 'number'; numberType: NumberType }
  | { kind: 'string'; text: string; start: number; end: number };
type TextNode = Extract<Node, { kind: 'string' }>;
type ObjectNode = Extract<Node, { kind: 'object' }>;
type QuestString = { pointer: string; key: string; text: string; start: number; end: number };

// Read syntax only: unknown fields are parsed but never interpreted or executed.
class SnbtReader {
  private position = 0;

  constructor(private readonly input: string) {}

  private fail(message: string): never {
    throw new Error(`FTB Quests SNBT：${message}（字符 ${this.position}）`);
  }

  private peek() { return this.input[this.position]; }

  private trivia(): boolean {
    let newline = false;
    while (this.position < this.input.length) {
      const char = this.peek();
      if (/\s/.test(char)) {
        newline ||= char === '\n' || char === '\r';
        this.position++;
      } else if (char === '#' || this.input.startsWith('//', this.position)) {
        while (this.position < this.input.length && !/[\r\n]/.test(this.peek())) this.position++;
      } else break;
    }
    return newline;
  }

  private expect(char: string) {
    if (this.peek() !== char) this.fail(`缺少 ${char}`);
    this.position++;
  }

  private bare(): string {
    const start = this.position;
    while (this.position < this.input.length && /[A-Za-z0-9_.+\-]/.test(this.peek())) this.position++;
    if (start === this.position) this.fail('预期字段名或值');
    return this.input.slice(start, this.position);
  }

  private string(): TextNode {
    const start = this.position;
    const quote = this.peek();
    if (this.input.startsWith(quote.repeat(3), start)) this.fail('不支持三引号字符串');
    this.position++;
    let text = '';
    const escapes: Record<string, string> = { '"': '"', "'": "'", '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    while (this.position < this.input.length) {
      const char = this.input[this.position++];
      if (char === quote) return { kind: 'string', text, start, end: this.position };
      if (char.charCodeAt(0) < 0x20) this.fail('字符串含未转义的控制字符或换行');
      if (char !== '\\') { text += char; continue; }
      if (this.position >= this.input.length) this.fail('字符串转义残缺');
      const escaped = this.input[this.position++];
      if (escaped === 'u') {
        const hex = this.input.slice(this.position, this.position + 4);
        if (!/^[\da-fA-F]{4}$/.test(hex)) this.fail('无效的 Unicode 转义');
        text += String.fromCharCode(parseInt(hex, 16));
        this.position += 4;
      } else {
        if (!Object.hasOwn(escapes, escaped)) this.fail(`无效的字符串转义 \\${escaped}`);
        text += escapes[escaped];
      }
    }
    return this.fail('字符串未闭合');
  }

  // A comma is optional only across a real line break outside a string.
  private separator(close: string): boolean {
    const newline = this.trivia();
    if (this.peek() === ',') {
      this.position++;
      this.trivia();
    } else if (this.peek() !== close && !newline) this.fail(`缺少逗号、换行或 ${close}`);
    if (this.peek() === close) { this.position++; return false; }
    if (this.position >= this.input.length) this.fail(`缺少 ${close}`);
    return true;
  }

  private object(): ObjectNode {
    this.expect('{');
    this.trivia();
    const fields = new Map<string, Node>();
    if (this.peek() === '}') { this.position++; return { kind: 'object', fields }; }
    do {
      const key = this.peek() === '"' || this.peek() === "'" ? this.string().text : this.bare();
      if (fields.has(key)) this.fail(`重复字段 ${JSON.stringify(key)}`);
      this.trivia();
      this.expect(':');
      fields.set(key, this.value());
    } while (this.separator('}'));
    return { kind: 'object', fields };
  }

  private list(): Node {
    this.expect('[');
    this.trivia();
    let arrayType: 'B' | 'I' | 'L' | undefined;
    const typeStart = this.position;
    if (this.peek() === 'B' || this.peek() === 'I' || this.peek() === 'L') {
      const candidate = this.peek() as 'B' | 'I' | 'L';
      this.position++;
      this.trivia();
      if (this.peek() === ';') { arrayType = candidate; this.position++; this.trivia(); }
      else this.position = typeStart;
    }
    const items: Node[] = [];
    if (this.peek() !== ']') {
      do {
        const item = this.value();
        if (arrayType && (item.kind !== 'number' || item.numberType !== arrayType)) this.fail(`typed array ${arrayType} 的元素类型不符`);
        items.push(item);
      } while (this.separator(']'));
    } else this.position++;
    return { kind: arrayType ? 'typedArray' : 'list', items };
  }

  private value(): Node {
    this.trivia();
    const char = this.peek();
    if (char === '{') return this.object();
    if (char === '[') return this.list();
    if (char === '"' || char === "'") return this.string();
    const start = this.position;
    const text = this.bare();
    let numberType: NumberType | undefined;
    if (/^(?:true|false)$/i.test(text) || /^[+-]?\d+[bB]$/.test(text)) numberType = 'B';
    else if (/^[+-]?\d+[sS]$/.test(text)) numberType = 'S';
    else if (/^[+-]?\d+[lL]$/.test(text)) numberType = 'L';
    else if (/^[+-]?\d+$/.test(text)) numberType = 'I';
    else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[fF]$/.test(text)) numberType = 'F';
    else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[dD]?$/.test(text)) numberType = 'D';
    return numberType ? { kind: 'number', numberType } : { kind: 'string', text, start, end: this.position };
  }

  read(): ObjectNode {
    const root = this.value();
    this.trivia();
    if (this.position !== this.input.length) this.fail('根对象后有多余内容');
    if (root.kind !== 'object') this.fail('章节根节点必须是对象');
    return root;
  }
}

function translatable(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /^\{[A-Za-z0-9_.-]+\}$/.test(trimmed)) return false;
  // JSON objects/arrays inside SNBT strings may be Minecraft text components.
  // Leave their structure untouched instead of translating their serialized JSON.
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let value: unknown;
    try { value = JSON.parse(trimmed); } catch {
      if (/^(?:\{\s*"|\[\s*[{"\[])/.test(trimmed)) throw new Error('FTB Quests：文本组件 JSON 字符串无法读取');
    }
    if (value !== null && typeof value === 'object') return false;
  }
  return true;
}

export function extractFtbQuestStrings(input: string): QuestString[] {
  const root = new SnbtReader(input).read();
  const quests = root.fields.get('quests');
  const questIds = new Set<string>();
  const tasks: { node: ObjectNode; id: string; index: number }[] = [];
  if (quests) {
    if (quests.kind !== 'list') throw new Error('FTB Quests：quests 必须是任务对象数组');
    quests.items.forEach((node, index) => {
      if (node.kind !== 'object') throw new Error(`FTB Quests：/quests/${index} 必须是任务对象`);
      const id = node.fields.get('id');
      if (id?.kind !== 'string' || !id.text.trim()) throw new Error(`FTB Quests：/quests/${index} 缺少非空字符串 id`);
      if (questIds.has(id.text)) throw new Error(`FTB Quests：重复任务 id ${JSON.stringify(id.text)}`);
      questIds.add(id.text);
      tasks.push({ node, id: id.text, index });
    });
  }

  const result: QuestString[] = [];
  const keys = new Set<string>();
  const collect = (node: ObjectNode, pointer: string, prefix: string) => {
    const add = (value: TextNode, field: string) => {
      if (!translatable(value.text)) return;
      const key = `${prefix}#${field}`;
      if (keys.has(key)) throw new Error(`FTB Quests：文案键重复 ${JSON.stringify(key)}`);
      keys.add(key);
      result.push({ pointer: `${pointer}/${field}`, key, text: value.text, start: value.start, end: value.end });
    };
    for (const [field, value] of node.fields) {
      if (field !== 'title' && field !== 'subtitle' && field !== 'description') continue;
      if (value.kind === 'string') add(value, field);
      else if (field === 'description' && value.kind === 'list' && value.items.every(item => item.kind === 'string')) {
        value.items.forEach((item, index) => add(item as TextNode, `${field}/${index}`));
      }
    }
  };
  collect(root, '', 'chapter');
  for (const { node, id, index } of tasks) collect(node, `/quests/${index}`, id);
  return result;
}

export function ftbQuestKey(path: string, itemKey: string): string {
  const match = ftbQuestPath.exec(path);
  if (!match) throw new Error(`不支持的 FTB Quests 章节路径：${path}`);
  return `chapters/${match[1]}#${itemKey}`;
}

export function applyFtbQuestTranslations(input: string, translations: Record<string, string>): string {
  const supported = new Map(extractFtbQuestStrings(input).map(item => [item.pointer, item]));
  const replacements = Object.entries(translations).map(([pointer, text]) => {
    const item = supported.get(pointer);
    if (!item) throw new Error(`FTB Quests：不支持的文案位置 ${pointer}`);
    if (typeof text !== 'string') throw new Error(`FTB Quests：译文不是字符串 ${pointer}`);
    return { ...item, replacement: JSON.stringify(text) };
  }).sort((a, b) => b.start - a.start);
  let output = input;
  for (const { start, end, replacement } of replacements) output = output.slice(0, start) + replacement + output.slice(end);
  return output;
}
