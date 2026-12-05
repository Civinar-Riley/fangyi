// Resource-pack formats (not data-pack formats).
// https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-9
// https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-11
export interface GameTarget { label: string; value: string; format: number; minor?: number; modern?: boolean }
export const TARGETS: readonly GameTarget[] = [
  { label: '1.21.11', value: '1.21.11', format: 75, minor: 0, modern: true },
  { label: '1.21.9 – 1.21.10', value: '1.21.10', format: 69, minor: 0, modern: true },
  { label: '1.21.7 – 1.21.8', value: '1.21.8', format: 64 },
  { label: '1.21.6', value: '1.21.6', format: 63 },
  { label: '1.21.5', value: '1.21.5', format: 55 },
  { label: '1.21.4', value: '1.21.4', format: 46 },
  { label: '1.21.2 – 1.21.3', value: '1.21.3', format: 42 },
  { label: '1.21 – 1.21.1', value: '1.21.1', format: 34 },
  { label: '1.20.5 – 1.20.6', value: '1.20.6', format: 32 },
  { label: '1.20.3 – 1.20.4', value: '1.20.4', format: 22 },
  { label: '1.20.2', value: '1.20.2', format: 18 },
  { label: '1.20 – 1.20.1', value: '1.20.1', format: 15 },
  { label: '1.19.4', value: '1.19.4', format: 13 },
  { label: '1.19.3', value: '1.19.3', format: 12 },
  { label: '1.19 – 1.19.2', value: '1.19.2', format: 9 },
  { label: '1.18 – 1.18.2', value: '1.18.2', format: 8 },
  { label: '1.17 – 1.17.1', value: '1.17.1', format: 7 },
  { label: '1.16.2 – 1.16.5', value: '1.16.5', format: 6 },
  { label: '1.15 – 1.16.1', value: '1.16.1', format: 5 },
  { label: '1.13 – 1.14.4', value: '1.14.4', format: 4 },
  { label: '1.11 – 1.12.2', value: '1.12.2', format: 3 },
];

type Metadata = Record<string, unknown>;
const object = (value: unknown): value is Metadata => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
function bound(value: unknown, upper: boolean): [number, number] | undefined {
  if (integer(value)) return [value, upper ? 2147483647 : 0];
  if (Array.isArray(value) && (value.length === 1 || value.length === 2) && value.every(integer)) {
    return [value[0], value.length === 2 ? value[1] : upper ? 2147483647 : 0];
  }
  return undefined;
}
const compare = (a: [number, number], b: [number, number]) => a[0] - b[0] || a[1] - b[1];
function legacyRange(value: unknown): [number, number] | undefined {
  const positive = (n: unknown): n is number => integer(n) && n > 0;
  if (positive(value)) return [value, value];
  if (Array.isArray(value) && value.length === 2 && value.every(positive) && value[0] <= value[1]) return [value[0], value[1]];
  if (object(value) && positive(value.min_inclusive) && positive(value.max_inclusive) && value.min_inclusive <= value.max_inclusive) return [value.min_inclusive, value.max_inclusive];
  return undefined;
}

export function defaultMetadata(description = '模组简体中文汉化', format = 34, minor = 0): Metadata {
  return { pack: format >= 65 ? { min_format: [format, minor], max_format: [format, minor], description } : { pack_format: format, description } };
}

export function metadataForTarget(metadata: Metadata, target: GameTarget): Metadata {
  const pack = { ...(object(metadata.pack) ? metadata.pack : {}) };
  delete pack.pack_format; delete pack.supported_formats; delete pack.min_format; delete pack.max_format;
  return { ...metadata, pack: { ...pack, ...(defaultMetadata('', target.format, target.minor || 0).pack as Metadata), description: pack.description ?? '' } };
}

export function validateMetadata(value: unknown): string[] {
  if (!object(value)) return ['pack.mcmeta 必须是 JSON 对象。'];
  if (!object(value.pack)) return ['pack.mcmeta 缺少 pack 对象。'];
  const pack = value.pack;
  const issues: string[] = [];
  const hasBounds = pack.min_format !== undefined || pack.max_format !== undefined;
  const min = bound(pack.min_format, false), max = bound(pack.max_format, true);
  if (hasBounds) {
    if (!min || !max) issues.push('pack.min_format 和 pack.max_format 必须同时提供非负整数、一项或两项整数数组。');
    else {
      if (compare(min, max) > 0) issues.push('pack.min_format 不能大于 pack.max_format。');
      if (min[0] < 65 && pack.supported_formats === undefined) issues.push('兼容格式 65 以前的资源包时，仍需提供 pack.supported_formats。');
      if (min[0] >= 65 && pack.supported_formats !== undefined) issues.push('仅支持格式 65 及以上时应移除 pack.supported_formats。');
    }
  } else if (typeof pack.pack_format === 'number' && pack.pack_format >= 65) {
    issues.push('格式 65 及以上的资源包必须提供 pack.min_format 和 pack.max_format。');
  }
  if (!hasBounds || min && min[0] < 65 || pack.pack_format !== undefined) {
    if (!integer(pack.pack_format) || pack.pack_format < 1) issues.push('pack.pack_format 必须是正整数。');
  }
  if (typeof pack.description !== 'string' && (!pack.description || typeof pack.description !== 'object')) issues.push('pack.description 应为说明文字或文本组件。');
  if (pack.supported_formats !== undefined && !legacyRange(pack.supported_formats)) issues.push('pack.supported_formats 应为格式号、两项递增数组或含 min_inclusive / max_inclusive 的范围。');
  return issues;
}

export function metadataSupports(value: Metadata, format: number, minor = 0): boolean {
  if (!object(value.pack)) return false;
  const pack = value.pack;
  if (format >= 65) {
    const min = bound(pack.min_format, false), max = bound(pack.max_format, true);
    return !!min && !!max && compare(min, [format, minor]) <= 0 && compare([format, minor], max) <= 0;
  }
  const supported = legacyRange(pack.supported_formats);
  return supported ? supported[0] <= format && format <= supported[1] : pack.pack_format === format;
}

export function legacyMetadata(value: Metadata): boolean {
  return object(value.pack) && typeof value.pack.pack_format === 'number' && value.pack.pack_format <= 3;
}
