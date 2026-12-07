import { test, expect, type Page, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

async function jar(name: string, namespace: string, source = 'Widget from queue', target?: string) {
  const zip = new JSZip();
  zip.file(`assets/${namespace}/lang/en_us.json`, JSON.stringify({ widget: source }));
  if (target) zip.file(`assets/${namespace}/lang/zh_cn.json`, JSON.stringify({ widget: target }));
  return { name, mimeType: 'application/java-archive', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}
function panel(page: Page) { return page.getByRole('region', { name: '多模组队列', exact: true }); }
function row(page: Page, name: string) { return panel(page).getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) }); }
async function confirm(page: Page) {
  await expect(page.getByRole('dialog', { name: '确认多模组导入' })).toBeVisible();
  await page.getByRole('button', { name: '确认并加入队列' }).click();
}
async function saved(page: Page, count: number) {
  await expect.poll(() => page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open('fangyi-projects');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('state', 'readonly');
      const saved = transaction.objectStore('state').get('modQueue');
      saved.onsuccess = () => resolve(JSON.parse(saved.result || '{"items":[]}').items.filter((item: { project?: unknown }) => item.project).length);
      transaction.oncomplete = () => db.close();
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  }))).toBe(count);
}
async function downloaded(page: Page, info: TestInfo, name: string, button: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: button, exact: true }).click();
  const download = await pending; const path = info.outputPath(name);
  await download.saveAs(path); return readFile(path);
}
async function exportSection(page: Page) {
  await panel(page).getByText('队列导出 · 合并资源包或分别打包', { exact: true }).click();
  await expect(panel(page).getByLabel('队列导出方式', { exact: true })).toBeVisible();
}
async function configure(page: Page) {
  await page.getByRole('navigation', { name: '主要功能', exact: true }).getByRole('button', { name: '翻译服务', exact: true }).click();
  await page.getByRole('button', { name: /^自定义兼容接口/ }).click();
  await page.getByRole('textbox', { name: /^接口地址/ }).fill('https://translate.example.test/v1');
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('queue-test-model');
  await page.getByRole('spinbutton', { name: /同时请求数/ }).fill('1');
  await page.getByRole('button', { name: '保存服务设置' }).click();
}
const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = []; errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.goto('/');
});
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });

test('多选三个 JAR：坏包独立失败，逐包校对和刷新恢复，合并 ZIP 保留各命名空间', async ({ page }, info) => {
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles([
    await jar('first.jar', 'first', 'First queue widget', '第一份器件'),
    { name: 'broken.jar', mimeType: 'application/java-archive', buffer: Buffer.from('not a zip') },
    await jar('second.jar', 'second', 'Second queue widget', '第二份器件'),
  ]);
  await confirm(page);
  await expect(row(page, 'broken.jar')).toContainText('读取');
  await expect(row(page, 'first.jar')).toContainText('1 / 1');
  await expect(row(page, 'second.jar')).toContainText('1 / 1');
  await row(page, 'first.jar').getByRole('button', { name: '打开校对', exact: true }).click();
  await page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true }).fill('第一份人工校对');
  await row(page, 'second.jar').getByRole('button', { name: '打开校对', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true })).toHaveValue('第二份器件');
  await row(page, 'first.jar').getByRole('button', { name: '打开校对', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true })).toHaveValue('第一份人工校对');
  await saved(page, 2);
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(panel(page).getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true })).toHaveValue('第一份人工校对');
  await exportSection(page);
  await expect(panel(page).getByRole('button', { name: '下载队列汉化文件', exact: true })).toBeDisabled();
  await panel(page).getByRole('checkbox', { name: /我确认仅导出/ }).check();
  const zip = await JSZip.loadAsync(await downloaded(page, info, 'combined.zip', '下载队列汉化文件'));
  expect(JSON.parse(await zip.file('assets/first/lang/zh_cn.json')!.async('string'))).toEqual({ widget: '第一份人工校对' });
  expect(JSON.parse(await zip.file('assets/second/lang/zh_cn.json')!.async('string'))).toEqual({ widget: '第二份器件' });
  await page.screenshot({ path: info.outputPath('01-queue-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '切换到暗色主题', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('02-queue-mobile-dark.png'), fullPage: true });
});

test('同命名空间冲突须明确选来源，分包导出仍分别保留两份', async ({ page }, info) => {
  await page.getByLabel('上传多个模组 JAR', { exact: true }).setInputFiles([
    await jar('first.jar', 'example', 'First source', '第一来源'),
    await jar('second.jar', 'example', 'Second source', '第二来源'),
  ]);
  await confirm(page); await saved(page, 2); await exportSection(page);
  const source = panel(page).getByRole('combobox', { name: /冲突来源/ });
  await expect(source).toBeVisible();
  await expect(panel(page).getByRole('button', { name: '下载队列汉化文件', exact: true })).toBeDisabled();
  await source.selectOption({ label: 'first.jar' });
  let zip = await JSZip.loadAsync(await downloaded(page, info, 'conflict-resolved.zip', '下载队列汉化文件'));
  expect(JSON.parse(await zip.file('assets/example/lang/zh_cn.json')!.async('string'))).toEqual({ widget: '第一来源' });
  await panel(page).getByLabel('队列导出方式', { exact: true }).selectOption('separate');
  zip = await JSZip.loadAsync(await downloaded(page, info, 'separate.zip', '下载队列汉化文件'));
  const archives = Object.values(zip.files).filter(file => !file.dir);
  expect(archives).toHaveLength(2);
  const values: string[] = [];
  for (const archive of archives) {
    const inner = await JSZip.loadAsync(await archive.async('uint8array'));
    values.push(JSON.parse(await inner.file('assets/example/lang/zh_cn.json')!.async('string')).widget);
  }
  expect(values).toEqual(['第一来源', '第二来源']);
  await page.screenshot({ path: info.outputPath('03-queue-separate.png'), fullPage: true });
});

test('整合包 ZIP 与所选游戏目录发现 mods 和 KubeJS，跳过 libraries', async ({ page }, info) => {
  const first = await jar('first.jar', 'first', 'First source', '第一份');
  const zip = new JSZip();
  zip.file('overrides/mods/first.jar', first.buffer);
  zip.file('libraries/ignore.jar', first.buffer);
  zip.file('overrides/kubejs/assets/custom/lang/en_us.json', JSON.stringify({ widget: 'Custom widget' }));
  zip.file('overrides/kubejs/assets/custom/lang/zh_cn.json', JSON.stringify({ widget: '自定义器件' }));
  await page.getByLabel('上传整合包 ZIP', { exact: true }).setInputFiles({ name: 'pack.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await confirm(page); await saved(page, 2);
  const root = info.outputPath('game');
  await mkdir(join(root, 'mods'), { recursive: true });
  await mkdir(join(root, 'libraries'), { recursive: true });
  await writeFile(join(root, 'mods', 'directory.jar'), (await jar('directory.jar', 'directory', 'Directory source', '目录译文')).buffer);
  await writeFile(join(root, 'libraries', 'ignore.jar'), first.buffer);
  await page.getByLabel('选择游戏目录', { exact: true }).setInputFiles(root);
  await confirm(page); await saved(page, 3);
  await expect(panel(page).getByRole('listitem')).toHaveCount(3);
  await expect(panel(page)).not.toContainText('ignore.jar');
  await page.screenshot({ path: info.outputPath('04-queue-directory.png'), fullPage: true });
});

test('连续补译前确认全部范围，后续模组命中刚保存的翻译记忆', async ({ page }, info) => {
  await configure(page);
  let requests = 0;
  await page.route('**/chat/completions', route => {
    requests++;
    const body = route.request().postDataJSON();
    const input = JSON.parse(body.messages[1].content);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ id: input.id, translation: '队列共享器件' }) } }] }) });
  });
  await page.getByLabel('上传多个模组 JAR', { exact: true }).setInputFiles([await jar('first.jar', 'first'), await jar('second.jar', 'second')]);
  await confirm(page); await saved(page, 2);
  await panel(page).getByRole('button', { name: '补译队列缺项', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '确认翻译内容与接收方' });
  await expect(dialog).toContainText('2 条'); expect(requests).toBe(0);
  await dialog.getByRole('button', { name: '同意发送并开始翻译', exact: true }).click();
  await expect(panel(page)).toContainText('本轮队列补译已结束');
  await expect(row(page, 'first.jar')).toContainText('1 / 1');
  await expect(row(page, 'second.jar')).toContainText('1 / 1');
  expect(requests).toBe(1);
  const backup = JSON.parse((await downloaded(page, info, 'queue-backup.json', '备份整个队列')).toString('utf8'));
  expect(backup.items[0].project.entries[0].machine).toBe('队列共享器件');
  expect(backup.items[1].project.entries[0].memory).toBe('队列共享器件');
  expect(JSON.stringify(backup)).not.toContain('apiKey');
  await page.screenshot({ path: info.outputPath('05-queue-translated.png'), fullPage: true });
});

test('队列翻译可暂停取消，人工修改不被晚到响应覆盖', async ({ page }, info) => {
  await configure(page);
  const pending: { route: import('@playwright/test').Route; input: { id: string } }[] = [];
  await page.route('**/chat/completions', route => { pending.push({ route, input: JSON.parse(route.request().postDataJSON().messages[1].content) }); });
  await page.getByLabel('上传多个模组 JAR', { exact: true }).setInputFiles([await jar('first.jar', 'first', 'First queue sentence'), await jar('second.jar', 'second', 'Second queue sentence')]);
  await confirm(page); await saved(page, 2);
  await row(page, 'first.jar').getByRole('button', { name: '打开校对', exact: true }).click();
  await panel(page).getByRole('button', { name: '补译队列缺项', exact: true }).click();
  await page.getByRole('button', { name: '同意发送并开始翻译', exact: true }).click();
  await expect.poll(() => pending.length).toBe(1);
  await panel(page).getByRole('button', { name: '暂停队列翻译', exact: true }).click();
  await expect(panel(page)).toContainText('已暂停');
  await page.screenshot({ path: info.outputPath('06-queue-paused.png'), fullPage: true });
  await panel(page).getByRole('button', { name: '继续队列翻译', exact: true }).click();
  await expect.poll(() => pending.length).toBe(2);
  await page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true }).fill('人工保留结果');
  await pending[1].route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ id: pending[1].input.id, translation: '晚到机器译文' }) } }] }) });
  await expect.poll(() => pending.length).toBe(3);
  await panel(page).getByRole('button', { name: '取消队列剩余翻译', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true })).toHaveValue('人工保留结果');
  const backup = JSON.parse((await downloaded(page, info, 'cancelled-queue.json', '备份整个队列')).toString('utf8'));
  expect(backup.items[0].project.entries[0].manual).toBe('人工保留结果');
  expect(backup.items[0].project.entries[0].machine).toBeUndefined();
  expect(backup.items[1].project.entries[0].machine).toBeUndefined();
  await page.screenshot({ path: info.outputPath('07-queue-cancelled.png'), fullPage: true });
});

test('同命名空间同名键分别翻译，响应按各自项目保存', async ({ page }, info) => {
  await configure(page);
  await page.route('**/chat/completions', route => {
    const input = JSON.parse(route.request().postDataJSON().messages[1].content);
    const translation = input.source.startsWith('First') ? '第一项目译文' : '第二项目译文';
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ id: input.id, translation }) } }] }) });
  });
  await page.getByLabel('上传多个模组 JAR', { exact: true }).setInputFiles([await jar('first.jar', 'example', 'First project sentence'), await jar('second.jar', 'example', 'Second project sentence')]);
  await confirm(page); await saved(page, 2);
  await panel(page).getByRole('button', { name: '补译队列缺项', exact: true }).click();
  await page.getByRole('button', { name: '同意发送并开始翻译', exact: true }).click();
  await expect(panel(page)).toContainText('本轮队列补译已结束');
  const backup = JSON.parse((await downloaded(page, info, 'same-identities.json', '备份整个队列')).toString('utf8'));
  expect(backup.items.map((item: { project: { entries: { machine: string }[] } }) => item.project.entries[0].machine)).toEqual(['第一项目译文', '第二项目译文']);
  await page.screenshot({ path: info.outputPath('08-queue-identities.png'), fullPage: true });
});

test('队列备份追加恢复且独立保存，清理记录会同步清空整个队列', async ({ page }, info) => {
  await page.getByLabel('上传多个模组 JAR', { exact: true }).setInputFiles([await jar('first.jar', 'first', 'First sentence', '第一份译文'), await jar('second.jar', 'second', 'Second sentence', '第二份译文')]);
  await confirm(page); await saved(page, 2);
  const buffer = await downloaded(page, info, 'restore-queue.json', '备份整个队列');
  await page.getByLabel('恢复多模组队列备份', { exact: true }).setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer });
  await expect(panel(page).getByRole('listitem')).toHaveCount(4);
  await saved(page, 4); await page.reload();
  await expect(panel(page).getByRole('listitem')).toHaveCount(4);
  await page.getByRole('button', { name: '清理本机记录', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '清理本机任务记录？', exact: true });
  await expect(dialog).toContainText('多模组队列');
  await expect(dialog.getByRole('button', { name: '备份整个队列', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '确认清理', exact: true }).click();
  await expect(panel(page).getByRole('listitem')).toHaveCount(0);
  await page.reload(); await expect(panel(page).getByRole('listitem')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('09-queue-cleared.png'), fullPage: true });
});
