import { expect, it } from 'vitest';
import { defaultMetadata, metadataForTarget, metadataSupports, TARGETS, validateMetadata, legacyMetadata } from '../src/core/versions';

it('需求中的全部21组游戏版本都有明确资源包格式', () => {
  expect(TARGETS).toHaveLength(21);
  expect(TARGETS.map(item => item.format)).toEqual([75, 69, 64, 63, 55, 46, 42, 34, 32, 22, 18, 15, 13, 12, 9, 8, 7, 6, 5, 4, 3]);
  for (const target of TARGETS) {
    const metadata = defaultMetadata('说明', target.format, target.minor || 0);
    expect(validateMetadata(metadata), target.label).toEqual([]);
    expect(metadataSupports(metadata, target.format, target.minor || 0), target.label).toBe(true);
    expect(legacyMetadata(metadata)).toBe(target.format <= 3);
  }
});

it('1.21.9+ 生成精确 major/minor 范围，旧格式字段不混入', () => {
  expect(defaultMetadata('新版', 69)).toEqual({ pack: { min_format: [69, 0], max_format: [69, 0], description: '新版' } });
  expect(validateMetadata({ pack: { pack_format: 69, description: '' } }).join()).toContain('min_format');
  expect(metadataSupports(defaultMetadata('新版', 69), 69, 1)).toBe(false);
  expect(metadataSupports(defaultMetadata('新版', 75), 69)).toBe(false);
});

it('整数与单项数组边界涵盖该主版本的所有minor，两项数组精确比较', () => {
  for (const value of [69, [69]]) {
    expect(validateMetadata({ pack: { min_format: value, max_format: value, description: '' } })).toEqual([]);
    expect(metadataSupports({ pack: { min_format: value, max_format: value } }, 69, 100)).toBe(true);
  }
  expect(metadataSupports({ pack: { min_format: [69, 1], max_format: [75, 2] } }, 69, 0)).toBe(false);
  expect(metadataSupports({ pack: { min_format: [69, 1], max_format: [75, 2] } }, 75, 2)).toBe(true);
  expect(metadataSupports({ pack: { min_format: [69, 1], max_format: [75, 2] } }, 75, 3)).toBe(false);
});

it('错误或倒置边界、缺失旧兼容字段会阻止导出', () => {
  for (const pack of [
    { min_format: 69 }, { min_format: [75, 1], max_format: [75, 0] },
    { min_format: [69, -1], max_format: 75 }, { min_format: [69, 0, 1], max_format: 75 },
    { min_format: 34, max_format: 75 }, { min_format: 69, max_format: 75, supported_formats: [34, 75] },
  ]) expect(validateMetadata({ pack: { ...pack, description: '' } }).length).toBeGreaterThan(0);
  expect(validateMetadata({ pack: { min_format: 34, max_format: [75, 0], pack_format: 34, supported_formats: [34, 75], description: '' } })).toEqual([]);
});

it('版本切换只更新格式字段，保留组件说明和其他元数据', () => {
  const metadata = { pack: { pack_format: 34, supported_formats: [22, 34], description: { text: '原说明' }, custom: true }, language: { de_de: { name: 'Deutsch' } }, other: 1 };
  const modern = metadataForTarget(metadata, TARGETS[0]);
  expect(modern).toEqual({ ...metadata, pack: { description: { text: '原说明' }, custom: true, min_format: [75, 0], max_format: [75, 0] } });
  expect(metadata.pack.pack_format).toBe(34);
  const legacy = metadataForTarget(modern, TARGETS[TARGETS.length - 1]);
  expect(legacy).toEqual({ ...metadata, pack: { description: { text: '原说明' }, custom: true, pack_format: 3 } });
});
