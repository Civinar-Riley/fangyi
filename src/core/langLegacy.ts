export interface LangParseResult {
  values: Record<string, string>;
  issues: { line: number; message: string }[];
  /** Lines that would be lost if this file were rewritten. */
  skippedLines: number[];
}

// Only the locale permits uppercase letters; namespace and directory rules stay unchanged.
export const legacyLangPath = /^assets\/([a-z0-9_.-]+)\/lang\/([a-zA-Z0-9_-]+)\.lang$/;

export function parseLang(text: string): LangParseResult {
  const values: Record<string, string> = Object.create(null);
  const issues: LangParseResult['issues'] = [];
  const skippedLines: number[] = [];
  text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/).forEach((raw, index) => {
    // Java's legacy loader trims each line, then splits at the first literal '='.
    // Backslashes, additional '=' characters and inline '#' are ordinary value text.
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const eq = line.indexOf('=');
    if (eq < 1) {
      issues.push({ line: index + 1, message: '缺少翻译键或键值分隔符 =，已跳过' });
      skippedLines.push(index + 1);
      return;
    }
    const key = line.slice(0, eq);
    if (Object.hasOwn(values, key)) issues.push({ line: index + 1, message: `翻译键“${key}”重复，后出现的已覆盖先出现的` });
    values[key] = line.slice(eq + 1);
  });
  return { values, issues, skippedLines };
}

export function serializeLang(values: Record<string, string>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(key)) throw new Error(`翻译键 ${JSON.stringify(key)} 含实际换行，旧式 .lang 无法保留，请修正翻译键或改用 JSON 目标版本。`);
    if (!key || key.startsWith('#') || /^\s/.test(key) || key.includes('=')) {
      throw new Error(`翻译键“${key}”无法写入旧式 .lang 文件，请修正翻译键或改用 JSON 目标版本。`);
    }
    if (/[\r\n]/.test(value)) throw new Error(`翻译键“${key}”的译文含实际换行，旧式 .lang 无法保留换行，请将译文改为单行或改用 JSON 目标版本。`);
    if (/[\t ]$/.test(value)) throw new Error(`翻译键“${key}”的译文末尾有空白，旧式 .lang 会丢失它，请先修正译文。`);
    lines.push(`${key}=${value}`);
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}
