import rules from './data/do-not-translate.json';

export type ProtectionKind = 'printf' | 'brace' | 'format' | 'amp' | 'macro' | 'resource-id' | 'translation-key' | 'keybind' | 'url' | 'path';
export const PROTECTION_PROMPT = rules.promptLine;
export const PROTECTION_RULES = rules.patterns.map(rule => ({ ...rule, id: rule.id as ProtectionKind }));

function matches(value: string, kind: ProtectionKind) {
  const rule = PROTECTION_RULES.find(item => item.id === kind)!;
  return [...value.matchAll(new RegExp(rule.regex, rule.flags))].map(match => {
    // Sentence punctuation following a URL or ID is prose, not part of the identifier.
    const text = ['url', 'resource-id', 'translation-key', 'keybind', 'path'].includes(kind)
      ? match[0].replace(/[.,;!?]+$/, '') : match[0];
    return { text, start: match.index!, end: match.index! + text.length };
  });
}

/** Tokens are counted, including duplicates; identifiers remain case sensitive. */
export function protectedTokens(value: string, kind: ProtectionKind): string[] {
  const containers = ['resource-id', 'translation-key', 'keybind', 'path', 'url'].includes(kind)
    ? [...(kind === 'url' ? [] : matches(value, 'url')), ...matches(value, 'macro')] : [];
  return matches(value, kind)
    .filter(match => !containers.some(container => match.start >= container.start && match.start < container.end))
    .map(match => kind === 'format' || kind === 'amp' ? match.text.toLowerCase() : match.text);
}

/** Keep offsets while excluding protected fragments from prose/terminology checks. */
export function withoutProtectedText(value: string): string {
  const spans = PROTECTION_RULES.flatMap(rule => matches(value, rule.id));
  const characters = value.split('');
  for (const span of spans) for (let index = span.start; index < span.end; index++) characters[index] = ' ';
  return characters.join('');
}

export const placeholders = (value: string) => protectedTokens(value, 'printf');
export const formatCodes = (value: string) => protectedTokens(value, 'format');
export const bracePlaceholders = (value: string) => protectedTokens(value, 'brace');
export const ampCodes = (value: string) => protectedTokens(value, 'amp');
export const patchouliMacros = (value: string) => protectedTokens(value, 'macro');
export const sameTokens = (a: string[], b: string[], ordered = false): boolean =>
  JSON.stringify(ordered ? a : [...a].sort()) === JSON.stringify(ordered ? b : [...b].sort());
