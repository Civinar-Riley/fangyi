import type JSZip from 'jszip';
import type { ArchiveIssue, Entry } from './types';
import { extractFtbQuestStrings, type FtbQuestFiles, type FtbQuestLocation } from './ftbQuests';

export interface PatchouliLocation { path: string; pointer: string }
export type PatchouliFiles = Record<string, Record<string, unknown>>;
export const patchouliPath = /^assets\/([a-z0-9_.-]+)\/patchouli_books\/([a-z0-9_.-]+)\/([a-z0-9_-]+)\/(categories|entries|templates)\/(.+\.json)$/;
const textFields = new Set(['name', 'description', 'text', 'title', 'subtitle', 'landing_text']);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const escapePointer = (value: string) => value.replace(/~/g, '~0').replace(/\//g, '~1');
const pointerParts = (pointer: string) => pointer.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
const translatable = (text: string) => !!text.trim() && !(/^[a-z0-9_.-]+$/.test(text) && text.includes('.')) && !/^#[a-zA-Z_][\w]*$/.test(text);

export function extractPatchouliStrings(value: unknown): { pointer: string; text: string }[] {
  const result: { pointer: string; text: string }[] = [];
  const walk = (node: unknown, pointer: string) => {
    if (Array.isArray(node)) {
      node.forEach((child, index) => {
        const path = `${pointer}/${index}`;
        if (typeof child === 'string' && pointer === '/pages' && translatable(child)) result.push({ pointer: path, text: child });
        else walk(child, path);
      });
    } else if (object(node)) {
      for (const [field, child] of Object.entries(node)) {
        const path = `${pointer}/${escapePointer(field)}`;
        if (textFields.has(field) && typeof child === 'string' && translatable(child)) result.push({ pointer: path, text: child });
        else if (field === 'pages' || field === 'components') walk(child, path);
      }
    }
  };
  walk(value, '');
  return result;
}

export function patchouliText(value: unknown, pointer: string): string | undefined {
  let node: unknown = value;
  for (const part of pointerParts(pointer)) {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, part)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

export function applyPatchouliTranslations(value: Record<string, unknown>, translations: Record<string, string>): Record<string, unknown> {
  const clone = structuredClone(value);
  for (const [pointer, text] of Object.entries(translations)) {
    const parts = pointerParts(pointer);
    let node: unknown = clone;
    for (const part of parts.slice(0, -1)) {
      if (!node || typeof node !== 'object' || !Object.hasOwn(node, part)) throw new Error(`手册字段不存在：${pointer}`);
      node = (node as Record<string, unknown>)[part];
    }
    const field = parts[parts.length - 1];
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, field) || typeof (node as Record<string, unknown>)[field] !== 'string') throw new Error(`手册字段不是文本：${pointer}`);
    (node as Record<string, unknown>)[field] = text;
  }
  return clone;
}

export function patchouliTargetPath(path: string, locale: string): string {
  const match = patchouliPath.exec(path);
  if (!match) throw new Error(`不支持的手册路径：${path}`);
  return `assets/${match[1]}/patchouli_books/${match[2]}/${locale}/${match[4]}/${match[5]}`;
}

export function patchouliKey(path: string, pointer: string): string {
  const match = patchouliPath.exec(path)!;
  return `patchouli_books/${match[2]}/${match[4]}/${match[5]}#${pointer}`;
}

export function translationEntryId(namespace: string, key: string, location?: PatchouliLocation, quest?: FtbQuestLocation): string {
  return JSON.stringify(quest ? [namespace, 'ftbquests', key] : location ? [namespace, 'patchouli', key] : [namespace, key]);
}

export function archiveEntryValue(archive: { languages: Record<string, Record<string, Record<string, string>>>; patchouli?: PatchouliFiles; ftbQuests?: FtbQuestFiles }, entry: Entry, locale: string): string | undefined {
  if (entry.ftbQuest) {
    const document = archive.ftbQuests?.[entry.ftbQuest.path];
    return document === undefined ? undefined : extractFtbQuestStrings(document).find(item => item.pointer === entry.ftbQuest!.pointer)?.text;
  }
  return entry.patchouli
    ? patchouliText(archive.patchouli?.[patchouliTargetPath(entry.patchouli.path, locale)], entry.patchouli.pointer)
    : archive.languages[entry.namespace]?.[locale]?.[entry.key];
}

export async function readPatchouli(zip: JSZip, issues: ArchiveIssue[]): Promise<PatchouliFiles> {
  const files: PatchouliFiles = Object.create(null);
  const books = new Map<string, boolean>();
  for (const [path, file] of Object.entries(zip.files)) {
    const match = !file.dir && patchouliPath.exec(path);
    if (!match) continue;
    const book = `${match[1]}/${match[2]}`;
    if (!books.has(book)) {
      let localized = false;
      for (const root of ['data', 'assets']) {
        const metadataPath = `${root}/${match[1]}/patchouli_books/${match[2]}/book.json`;
        const metadata = zip.file(metadataPath);
        if (!metadata) continue;
        try { localized ||= JSON.parse((await metadata.async('string')).replace(/^\uFEFF/, '')).i18n === true; }
        catch { issues.push({ path: metadataPath, message: '手册配置无法解析，已跳过这本手册，请修正后重新导入。' }); localized = true; }
      }
      books.set(book, localized);
    }
    if (books.get(book)) continue;
    try {
      const value: unknown = JSON.parse((await file.async('string')).replace(/^\uFEFF/, ''));
      if (!object(value)) throw new Error('手册文件必须是 JSON 对象');
      files[path] = value;
    } catch (error) { issues.push({ path, message: `手册 JSON 无法读取：${(error as Error).message}` }); }
  }
  return files;
}
