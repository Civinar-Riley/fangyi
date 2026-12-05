import { test, expect, type Page, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';

const chapterPath = 'config/ftbquests/quests/chapters/start.snbt';
const chapter = '{\n  id: "CHAPTER"\n  title: "First chapter"\n  quests: [{\n    id: "A1"\n    title: "Collect stone"\n    dependencies: ["KEEP"]\n    tasks: [{id:"T1",type:"item",item:"minecraft:stone",count:64L}]\n    rewards: [{id:"R1",type:"command",command:"say Keep this command"}]\n  }]\n}\n';

async function content(files: Record<string, unknown>) {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  return { name: 'content.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

async function importContent(page: Page, files: Record<string, unknown>, quests = false) {
  await page.getByLabel('上传任务书或 KubeJS 文件', { exact: true }).setInputFiles(await content(files));
  if (quests) {
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/任务书/);
    await dialog.getByLabel('确认源语言', { exact: true }).selectOption('en_us');
    await dialog.getByRole('button', { name: /确认使用/ }).click();
  }
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
}

async function editSource(page: Page, source: string, translation: string) {
  await page.locator('.entry-list tbody tr').filter({ has: page.locator('.source-excerpt', { hasText: source }) }).getByRole('button').click();
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill(translation);
}

async function downloadedZip(page: Page, info: TestInfo, button: RegExp, name: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: button }).click();
  const download = await pending;
  const path = info.outputPath(name);
  await download.saveAs(path);
  return JSZip.loadAsync(await readFile(path));
}

const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.goto('/');
});
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });

test('KubeJS ZIP 导入、筛选、编辑、刷新和资源包目标路径', async ({ page }, info) => {
  await importContent(page, {
    'kubejs/assets/first/lang/en_us.json': { 'item.custom.widget': 'Copper Widget' },
    'kubejs/assets/second/lang/en_us.json': { 'item.custom.widget': 'Tin Widget' },
    'kubejs/server_scripts/example.js': 'throw new Error("Do not execute scripts");',
  });
  await page.getByLabel('筛选条目', { exact: true }).selectOption('kubejs');
  await expect(page.locator('.entry-list tbody tr')).toHaveCount(2);
  await editSource(page, 'Copper Widget', '铜制器件');
  await editSource(page, 'Tin Widget', '锡制器件');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
  await expect(page.locator('.entry-list')).toContainText('铜制器件');
  await expect(page.locator('.entry-list')).toContainText('锡制器件');
  await page.screenshot({ path: info.outputPath('01-kubejs-editor.png'), fullPage: true });
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  const zip = await downloadedZip(page, info, /^下载资源包 ZIP$/, 'kubejs-translations.zip');
  expect(JSON.parse(await zip.file('assets/first/lang/zh_cn.json')!.async('string'))).toEqual({ 'item.custom.widget': '铜制器件' });
  expect(JSON.parse(await zip.file('assets/second/lang/zh_cn.json')!.async('string'))).toEqual({ 'item.custom.widget': '锡制器件' });
  expect(Object.keys(zip.files).some(path => path.startsWith('kubejs/'))).toBe(false);
});

test('单个 SNBT 确认源语言、编辑、刷新后导出原结构和游戏目录', async ({ page }, info) => {
  await page.getByLabel('上传任务书或 KubeJS 文件', { exact: true }).setInputFiles({ name: 'start.snbt', mimeType: 'text/plain', buffer: Buffer.from(chapter) });
  const confirm = page.getByRole('dialog');
  await expect(confirm).toContainText(/任务书/);
  await expect(page.getByRole('region', { name: '对照编辑器' })).toHaveCount(0);
  await confirm.getByLabel('确认源语言', { exact: true }).selectOption('en_us');
  await confirm.getByRole('button', { name: /确认使用/ }).click();
  await page.getByLabel('筛选条目', { exact: true }).selectOption({ label: 'FTB Quests 任务书' });
  await expect(page.locator('.entry-list tbody tr')).toHaveCount(2);
  await editSource(page, 'First chapter', '第一章');
  await editSource(page, 'Collect stone', '收集石头');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(page.locator('.entry-list')).toContainText('收集石头');
  await page.screenshot({ path: info.outputPath('02-quest-editor-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '确认并导出' });
  await expect(dialog).toContainText('任务书配置 ZIP');
  await expect(dialog.getByLabel('高级资源包配置')).toHaveCount(0);
  await expect(dialog.getByLabel('目标游戏版本')).toHaveCount(0);
  await expect(dialog.getByText(/语言格式：/)).toHaveCount(0);
  const zip = await downloadedZip(page, info, /^下载任务书配置 ZIP$/, 'translated-quests.zip');
  expect(await zip.file(chapterPath)!.async('string')).toBe(chapter.replace('"First chapter"', '"第一章"').replace('"Collect stone"', '"收集石头"'));
  expect(zip.file('pack.mcmeta')).toBeNull();
  await expect(dialog).toContainText(/实例根目录/);
  await page.screenshot({ path: info.outputPath('03-quest-export-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '切换到暗色主题', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('04-quest-editor-mobile-dark.png'), fullPage: true });
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  await expect(page.getByRole('button', { name: /^下载任务书配置 ZIP$/ })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('05-quest-export-mobile-dark.png'), fullPage: true });
});

test('混合输入明确区分两种导出，不让未译任务书阻挡语言资源包', async ({ page }, info) => {
  await importContent(page, { [chapterPath]: chapter, 'kubejs/assets/example/lang/en_us.json': { widget: 'Copper Widget' } }, true);
  await page.getByLabel('筛选条目', { exact: true }).selectOption({ label: 'FTB Quests 任务书' });
  await expect(page.locator('.entry-list tbody tr')).toHaveCount(2);
  await expect(page.locator('.entry-list')).not.toContainText('Copper Widget');
  await page.screenshot({ path: info.outputPath('06-mixed-quest-filter.png'), fullPage: true });
  await page.getByLabel('筛选条目', { exact: true }).selectOption('kubejs');
  await expect(page.locator('.entry-list tbody tr')).toHaveCount(1);
  await editSource(page, 'Copper Widget', '铜制器件');
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '确认并导出' });
  await expect(dialog).toContainText(/任务书/);
  await expect(dialog.getByRole('button', { name: /^下载资源包 ZIP$/ })).toBeEnabled();
  const zip = await downloadedZip(page, info, /^下载资源包 ZIP$/, 'mixed-language-only.zip');
  expect(JSON.parse(await zip.file('assets/example/lang/zh_cn.json')!.async('string'))).toEqual({ widget: '铜制器件' });
  expect(zip.file(chapterPath)).toBeNull();
  await dialog.getByRole('button', { name: /任务书配置 ZIP/ }).first().click();
  await expect(dialog.getByRole('button', { name: /^下载任务书配置 ZIP$/ })).toBeDisabled();
  await expect(dialog.getByLabel('高级资源包配置')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('06-mixed-export-types.png'), fullPage: true });
});

test('坏 SNBT 和同命名空间冲突都给出可定位错误', async ({ page }) => {
  await page.getByLabel('上传任务书或 KubeJS 文件', { exact: true }).setInputFiles({ name: 'broken.snbt', mimeType: 'text/plain', buffer: Buffer.from('{title:"unterminated}') });
  await expect(page.getByText(/broken\.snbt.*任务书无法读取/)).toBeVisible();
  await page.getByLabel('上传任务书或 KubeJS 文件', { exact: true }).setInputFiles(await content({
    'assets/example/lang/en_us.json': { duplicate: 'First value' },
    'kubejs/assets/example/lang/en_us.json': { duplicate: 'Second value' },
  }));
  await expect(page.getByText(/duplicate.*冲突/)).toBeVisible();
  await expect(page.getByRole('region', { name: '对照编辑器' })).toHaveCount(0);
});
