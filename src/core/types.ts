import type JSZip from 'jszip';
import type { PatchouliFiles, PatchouliLocation } from './patchouli';
import type { FtbQuestFiles, FtbQuestLocation } from './ftbQuests';

export type Origin = 'manual' | 'pack' | 'mod' | 'personal-dict' | 'community-dict' | 'memory' | 'machine' | 'missing';
export interface Entry {
  id: string;
  namespace: string;
  key: string;
  source: string;
  patchouli?: PatchouliLocation;
  ftbQuest?: FtbQuestLocation;
  kubejs?: boolean;
  mod?: string;
  pack?: string;
  machine?: string;
  manual?: string;
  'personal-dict'?: string;
  'community-dict'?: string;
  memory?: string;
  personalDictName?: string;
  communityDictName?: string;
  memoryKind?: 'manual' | 'machine';
  selected: boolean;
  status: 'pending' | 'running' | 'done' | 'error';
  error?: string;
  sourceChanged?: boolean;
  previousSource?: string;
  orphan?: boolean;
  formatEdited?: boolean;
  preferred?: 'pack' | 'mod' | 'machine';
}
export interface ArchiveIssue { path: string; message: string }
export interface ModInfo { name: string; version: string; minecraft: string; loader: string }
export interface Archive {
  zip: JSZip;
  data: ArrayBuffer;
  fileName: string;
  size: number;
  languages: Record<string, Record<string, Record<string, string>>>;
  kubejs?: Record<string, Record<string, string[]>>;
  patchouli?: PatchouliFiles;
  ftbQuests?: FtbQuestFiles;
  issues: ArchiveIssue[];
  locales: string[];
  namespaces: string[];
  info: ModInfo;
  metadata?: Record<string, unknown>;
  jarRestriction?: string;
}
export const EXPORT_MODES = ['new', 'merge', 'jar', 'quests', 'cfpa'] as const;
export type ExportMode = typeof EXPORT_MODES[number];
export interface Project {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  sourceLocale: string;
  targetLocale?: string;
  legacyLanguage?: boolean;
  entries: Entry[];
  namespaces: string[];
  locales: string[];
  patchouli?: PatchouliFiles;
  ftbQuests?: FtbQuestFiles;
  issues: ArchiveIssue[];
  modInfo: ModInfo;
  modFile: { name: string; size: number };
  packFile?: { name: string; size: number };
  packMetadata?: Record<string, unknown>;
  patchouliPack?: PatchouliFiles;
  exportSettings?: { mode: ExportMode; fileName: string; target: string; metadataText: string; icon?: string | null; cfpaSlug?: string; cfpaVersion?: string };
}
export interface ExportOptions {
  mode: 'new' | 'merge' | 'jar' | 'quests';
  metadata: Record<string, unknown>;
  icon?: Uint8Array | null;
}
export interface GlossaryTerm { source: string; target: string }
export interface ServiceConfig {
  preset: 'index' | 'custom' | 'deepseek' | 'openai' | 'gemini' | 'ollama' | 'llamacpp';
  baseUrl: string;
  model: string;
  apiKey: string;
  rememberKey: boolean;
  relay: boolean;
  relayOwnsKey: boolean;
  temperature: number;
  concurrency: number;
  batchSize: number;
}
