export interface TolerantResult {
  values: Record<string, string>;
  repairs: string[];
  skippedKeys: string[];
}

function stringEnd(input: string, start: number): number {
  let end = start + 1;
  while (end < input.length) {
    if (input[end] === '\\') { end += 2; continue; }
    if (input[end++] === '"') return end;
  }
  return end;
}

function cleanJson(input: string, path: string): { text: string; repairs: string[] } {
  const repairs: string[] = [];
  let uncommented = '';
  for (let i = 0; i < input.length;) {
    if (input[i] === '"') {
      const end = stringEnd(input, i);
      uncommented += input.slice(i, end);
      i = end;
    } else if (input[i] === '/' && input[i + 1] === '/') {
      const start = i;
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') i++;
      uncommented += ' ';
      repairs.push(`已移除 JSON 行注释（第 ${input.slice(0, start).split('\n').length} 行）`);
    } else if (input[i] === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);
      if (end < 0) throw new Error(`${path}：宽容解析仍失败，JSON 块注释未闭合。`);
      // Keep whitespace so comments cannot join separate tokens into a valid value.
      uncommented += input.slice(i, end + 2).replace(/[^\r\n]/g, ' ');
      repairs.push(`已移除 JSON 块注释（第 ${input.slice(0, i).split('\n').length} 行）`);
      i = end + 2;
    } else uncommented += input[i++];
  }
  let text = '';
  for (let i = 0; i < uncommented.length;) {
    if (uncommented[i] === '"') {
      const end = stringEnd(uncommented, i);
      text += uncommented.slice(i, end);
      i = end;
      continue;
    }
    if (uncommented[i] === ',') {
      let next = i + 1;
      while (/\s/.test(uncommented[next] || '') && next < uncommented.length) next++;
      if (uncommented[next] === '}' || uncommented[next] === ']') {
        repairs.push('已移除 JSON 尾逗号');
        i++;
        continue;
      }
    }
    text += uncommented[i++];
  }
  return { text, repairs };
}

// Run only on syntactically valid JSON. Decode keys so "a" and "\u0061" collide.
export function duplicateLanguageKeys(input: string): string[] {
  const duplicates: string[] = [];
  const seen = new Set<string>();
  let depth = 0;
  for (let i = 0; i < input.length;) {
    if (input[i] === '"') {
      const end = stringEnd(input, i);
      if (depth === 1 && /^\s*:/.test(input.slice(end))) {
        const key = JSON.parse(input.slice(i, end)) as string;
        if (seen.has(key)) duplicates.push(key);
        seen.add(key);
      }
      i = end;
    } else {
      if (input[i] === '{' || input[i] === '[') depth++;
      else if (input[i] === '}' || input[i] === ']') depth--;
      i++;
    }
  }
  return duplicates;
}

export function parseLanguageTolerant(input: string, path: string): TolerantResult {
  const { text, repairs } = cleanJson(input.replace(/^\uFEFF/, ''), path);
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch (error) { throw new Error(`${path}：宽容解析仍失败，${(error as Error).message}`); }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${path}：语言文件必须是“翻译键 → 字符串”的对象。`);
  }
  for (const key of duplicateLanguageKeys(text)) repairs.push(`翻译键“${key}”重复，后出现的已覆盖先出现的`);
  const values: Record<string, string> = Object.create(null);
  const skippedKeys: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string') values[key] = value;
    else {
      repairs.push(`翻译键“${key}”的值不是字符串，已跳过`);
      skippedKeys.push(key);
    }
  }
  return { values, repairs, skippedKeys };
}
