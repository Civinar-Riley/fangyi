import { test, expect, type Page, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';

async function jar(files: Record<string, unknown>, name = 'sample.jar') {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  return { name, mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}
async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}
async function importMod(page: Page, files: Record<string, unknown>, name?: string) {
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(await jar(files, name));
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
}
async function openReferences(page: Page) {
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: '词典与记忆' }).click();
  await expect(page.getByRole('dialog', { name: '词典与翻译记忆' })).toBeVisible();
}
async function dictionary(page: Page, kind: '个人' | '社区', content: string, name: string) {
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: `导入${kind}词典`, exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
  await expect(page.getByRole('button', { name: '确认导入词典' })).toBeVisible();
  await page.getByRole('button', { name: '确认导入词典' }).click();
}

const browserErrors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.goto('/');
});
test.afterEach(async ({ page }, info) => {
  const errors = browserErrors.get(page) || [];
  await info.attach('browser-errors', { body: JSON.stringify(errors), contentType: 'application/json' });
  expect(errors.filter(message => !/503/.test(message))).toEqual([]);
});

test('词典补缺、来源名、人工保护、CSV表头和刷新恢复', async ({ page }, info) => {
  await importMod(page, { 'assets/example/lang/en_us.json': { one: 'Shared text', two: 'Second text', three: 'Third text' } });
  const value = page.getByRole('textbox', { name: '中文译文 zh_cn' });
  await value.fill('人工保留');
  await page.route('**/chat/completions', route => route.fulfill({ status: 503, body: '' }));
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并开始翻译' }).click();
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  await expect(page.getByRole('button', { name: '重试失败项' })).toBeEnabled();
  await openReferences(page);
  await shot(page, info, 'references-before-import');
  await dictionary(page, '社区', JSON.stringify({ by_source: { 'Shared text': '社区共有', 'Second text': '社区第二句', 'Third text': '社区第三句' } }), 'community.json');
  await expect(page.getByRole('dialog')).toContainText('community.json');
  await dictionary(page, '个人', 'source,target\nShared text,个人共有\nSecond text,个人第二句', 'personal.csv');
  await shot(page, info, 'references-imported');
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await expect(value).toHaveValue('人工保留');
  await page.getByRole('button', { name: 'two', exact: true }).click();
  await expect(value).toHaveValue('个人第二句');
  await expect(page.locator('.namespace-label')).toContainText('personal.csv');
  await page.getByRole('button', { name: 'three', exact: true }).click();
  await expect(value).toHaveValue('社区第三句');
  await expect(page.getByRole('button', { name: '重试失败项' })).toBeDisabled();
  await expect(page.locator('.quality-group')).toHaveCount(0);
  await shot(page, info, 'dictionary-editor');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await page.getByRole('button', { name: 'two', exact: true }).click();
  await expect(value).toHaveValue('个人第二句');
});

test('跨任务记忆、原文变化不误用、清空后提示和补齐消失', async ({ page }, info) => {
  await importMod(page, { 'assets/first/lang/en_us.json': { one: 'Same original' } }, 'first.jar');
  const value = page.getByRole('textbox', { name: '中文译文 zh_cn' });
  await value.fill('跨任务中文');
  await page.getByRole('button', { name: '取消当前任务', exact: true }).click();
  await page.getByRole('button', { name: '确认取消任务', exact: true }).click();
  await importMod(page, { 'assets/second/lang/en_us.json': { other: 'Same original', changed: 'Changed original' } }, 'second.jar');
  await expect(value).toHaveValue('跨任务中文');
  await expect(page.locator('.inspector .origin')).toHaveText('翻译记忆');
  await expect(page.locator('.memory-suggestion')).toContainText('跨任务中文');
  await shot(page, info, 'cross-task-memory');
  await page.getByRole('button', { name: 'changed', exact: true }).click();
  await expect(value).toHaveValue('');
  await expect(page.locator('.memory-suggestion')).toHaveCount(0);
  await openReferences(page);
  await page.getByRole('button', { name: '清空记忆', exact: true }).click();
  await shot(page, info, 'memory-clear-confirmation');
  await page.getByRole('button', { name: '确认清空记忆', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('0 条');
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('button', { name: 'other', exact: true }).click();
  await expect(value).toHaveValue('');
  await expect(page.locator('.memory-suggestion')).toHaveCount(0);
  await shot(page, info, 'memory-cleared');
  await openReferences(page);
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入翻译记忆', exact: true }).click();
  const record = { namespace: 'first', key: 'one', source: 'Same original', target: '恢复的记忆', kind: 'manual', sourceLocale: 'en_us', updatedAt: new Date().toISOString() };
  await (await chooserPromise).setFiles({ name: 'memory.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([record])) });
  await expect(page.getByRole('button', { name: '确认合并翻译记忆' })).toBeVisible();
  await page.getByRole('button', { name: '确认合并翻译记忆' }).click();
  await shot(page, info, 'memory-imported');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出翻译记忆', exact: true }).click();
  const download = await downloadPromise;
  const location = info.outputPath('memory.json');
  await download.saveAs(location);
  expect(JSON.parse((await readFile(location)).toString())).toEqual([{ ...record, targetLocale: 'zh_cn' }]);
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await expect(value).toHaveValue('恢复的记忆');
  await expect(page.locator('.memory-suggestion')).toContainText('恢复的记忆');
  await shot(page, info, 'memory-import-applied');
});

test('旧式语言默认1.12.2、刷新保留格式并下载lang', async ({ page }, info) => {
  await importMod(page, { 'assets/legacy/lang/en_US.lang': '# legacy\nitem.example.name=Example\n' });
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('示例');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  await expect(page.getByRole('combobox', { name: /^目标游戏版本/ })).toHaveValue('1.12.2');
  await expect(page.getByRole('dialog')).toContainText('旧式 .lang');
  await shot(page, info, 'legacy-export');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载资源包 ZIP' }).click();
  const file = await download;
  const location = info.outputPath('legacy.zip');
  await file.saveAs(location);
  const zip = await JSZip.loadAsync(await readFile(location));
  expect(await zip.file('assets/legacy/lang/zh_cn.lang')!.async('string')).toContain('item.example.name=示例');
  expect(zip.file('assets/legacy/lang/zh_cn.json')).toBeNull();
  expect(JSON.parse(await zip.file('pack.mcmeta')!.async('string')).pack.pack_format).toBe(3);
  await shot(page, info, 'legacy-downloaded');
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('第一行\n第二行');
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  await page.getByRole('button', { name: '下载资源包 ZIP' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('换行');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('item.example.name');
  await shot(page, info, 'legacy-newline-blocked');
});

test('宽容JSON报告、建议可导出、花括号阻断和术语往返', async ({ page }, info) => {
  await importMod(page, { 'assets/example/lang/en_us.json': '{\n// comment\n"hello": "Hello {player}",\n"bad": 42,\n}' });
  await expect(page.locator('.archive-issues')).toBeVisible();
  await page.locator('.archive-issues summary').click();
  await expect(page.locator('.archive-issues')).toContainText('注释');
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('你好 {player} Diamond');
  await expect(page.locator('.quality-advice')).toContainText('残留英文');
  await shot(page, info, 'tolerant-json-and-advice');
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  await expect(page.getByRole('button', { name: '下载资源包 ZIP' })).toBeEnabled();
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('你好');
  await expect(page.locator('.quality-group').first()).toContainText('必须处理');
  await shot(page, info, 'brace-blocking');
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  await expect(page.getByRole('button', { name: '下载资源包 ZIP' })).toBeDisabled();
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: /^术语表/ }).click();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入术语', exact: true }).click();
  await (await chooserPromise).setFiles({ name: 'terms.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ terms: [{ source: 'Steel', target: '精钢' }] })) });
  await expect(page.getByRole('textbox', { name: /^我的模组术语/ })).toHaveValue('Steel = 精钢');
  await expect(page.getByRole('dialog')).toContainText('198 条');
  await shot(page, info, 'glossary-import');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出我的术语' }).click();
  const file = await download;
  const location = info.outputPath('terms.json');
  await file.saveAs(location);
  expect(JSON.parse((await readFile(location)).toString()).terms).toEqual([{ source: 'Steel', target: '精钢' }]);
  await page.getByRole('button', { name: '保存术语表' }).click();
});

test('未选中文件时保留管理窗口', async ({ page }, info) => {
  await openReferences(page);
  await page.getByRole('button', { name: '导入社区词典', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '词典与翻译记忆' })).toBeVisible();
  await shot(page, info, 'dictionary-picker-cancelled');
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: /^术语表/ }).click();
  await page.getByRole('button', { name: '导入术语', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '术语表', exact: true })).toBeVisible();
  await shot(page, info, 'glossary-picker-cancelled');
});

test('词典管理在手机亮暗主题可用', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '切换到暗色主题' }).click();
    await page.getByRole('navigation', { name: '手机功能入口' }).getByRole('button', { name: '词典与记忆' }).click();
    await expect(page.getByRole('button', { name: '导入个人词典', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(page, info, `references-mobile-${theme}`);
    await page.getByRole('button', { name: '关闭对话框' }).click();
  }
});
