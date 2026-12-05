import type { Project } from './types';

export const TARGET_LOCALES = [
  { value: 'zh_cn', label: '简体中文' },
  { value: 'zh_tw', label: '繁體中文' },
  { value: 'zh_hk', label: '繁體中文（香港）' },
  { value: 'en_us', label: '英语（美国）' },
  { value: 'ja_jp', label: '日语' },
  { value: 'ko_kr', label: '韩语' },
  { value: 'de_de', label: '德语' },
  { value: 'fr_fr', label: '法语' },
  { value: 'es_es', label: '西班牙语（西班牙）' },
  { value: 'pt_br', label: '葡萄牙语（巴西）' },
  { value: 'ru_ru', label: '俄语' },
  { value: 'uk_ua', label: '乌克兰语' },
] as const;

export const targetLocaleOf = (project: Pick<Project, 'targetLocale'>): string => project.targetLocale ?? 'zh_cn';
export const languageName = (locale: string): string => TARGET_LOCALES.find(item => item.value === locale)?.label ?? locale;
export const isChineseTarget = (locale: string): boolean => locale === 'zh_cn';
export const validLocale = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]+$/.test(value);
