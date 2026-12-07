import { test, expect, type Page, type TestInfo, type Locator } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { LEGACY_PROJECT_KEY } from '../../src/core/storage';

async function jar(name: string, source: string) {
  const zip = new JSZip();
  zip.file('fabric.mod.json', JSON.stringify({ name, version: '1.0', depends: { minecraft: '>=1.21' } }));
  zip.file('assets/example/lang/en_us.json', JSON.stringify({ widget: source }));
  return { name: name + '.jar', mimeType: 'application/java-archive', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}
function legacy(name = '旧任务', id = 'legacy-project') {
  return { schemaVersion: 1, id, name, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', sourceLocale: 'en_us', targetLocale: 'zh_cn', namespaces: ['example'], locales: ['en_us'], modInfo: { name, version: '1.0', minecraft: '1.21', loader: 'Fabric' }, modFile: { name: 'legacy.jar', size: 123 }, entries: [{ id: 'example:widget', namespace: 'example', key: 'widget', source: 'Legacy project source', manual: '旧任务的人工修改', selected: true, status: 'done' }], issues: [] };
}
const editor = (page: Page) => page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true });
const manager = (page: Page) => page.getByRole('dialog', { name: '我的项目', exact: true });
const card = (page: Page, name: string) => manager(page).getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png'), fullPage: true });
}
async function manage(page: Page) {
  const mobile = (page.viewportSize()?.width || 1440) <= 768;
  await page.getByRole('navigation', { name: mobile ? '手机功能入口' : '主要功能', exact: true }).getByRole('button', { name: /^我的项目/ }).click();
  await expect(manager(page)).toBeVisible();
}
async function download(page: Page, info: TestInfo, button: Locator, name: string) {
  const pending = page.waitForEvent('download');
  await button.click();
  const file = await pending;
  const path = info.outputPath(name);
  await file.saveAs(path);
  return JSON.parse(await readFile(path, 'utf8'));
}
const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = []; errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  page.on('console', message => { if (message.type() === 'error') messages.push(message.text()); });
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
});
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });

test('新建、立即切换与刷新：两个项目的人工修改和撤销记录互不串用', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await expect(page.getByRole('button', { name: '选择模组文件', exact: true })).toBeEnabled();
  await page.getByLabel('新项目名称', { exact: true }).fill('项目甲');
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(await jar('First mod', 'First project widget'));
  await editor(page).fill('甲的人工译文');
  await capture(page, info, '01-project-a');
  await manage(page);
  await manager(page).getByRole('button', { name: '新建项目', exact: true }).click();
  await expect(page.getByLabel('新项目名称', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('region', { name: '对照编辑器' })).toHaveCount(0);
  await page.getByLabel('新项目名称', { exact: true }).fill('项目乙');
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(await jar('Second mod', 'Second project widget'));
  await editor(page).fill('乙的人工译文');
  await manage(page);
  await expect(manager(page).getByRole('listitem')).toHaveCount(2);
  await capture(page, info, '02-two-projects');
  await card(page, '项目甲').getByRole('button', { name: '打开项目', exact: true }).click();
  await expect(editor(page)).toHaveValue('甲的人工译文');
  await editor(page).fill('甲修改后的译文');
  await manage(page);
  await card(page, '项目乙').getByRole('button', { name: '打开项目', exact: true }).click();
  await expect(editor(page)).toHaveValue('乙的人工译文');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor(page)).toHaveValue('');
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(editor(page)).toHaveValue('乙的人工译文');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(editor(page)).toHaveValue('乙的人工译文');
  await manage(page);
  await card(page, '项目甲').getByRole('button', { name: '打开项目', exact: true }).click();
  await expect(editor(page)).toHaveValue('甲修改后的译文');
  await capture(page, info, '03-project-a-restored');
});

test('备份、恢复副本与删除：相同备份不会覆盖现有项目，删除当前项目后保留另一份', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await page.getByLabel('恢复任务备份', { exact: true }).setInputFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...legacy('备份项目'), apiKey: 'not-in-projects' })) });
  await expect(editor(page)).toHaveValue('旧任务的人工修改');
  await manage(page);
  await expect(manager(page).getByRole('listitem')).toHaveCount(1);
  const first = await download(page, info, card(page, '备份项目').getByRole('button', { name: '备份项目 备份项目', exact: true }), 'project-backup.json');
  expect(JSON.stringify(first)).not.toContain('apiKey');
  await page.getByRole('button', { name: '关闭对话框', exact: true }).click();
  await page.getByLabel('恢复任务备份', { exact: true }).setInputFiles({ name: 'copy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(first)) });
  await page.getByRole('dialog', { name: '恢复这份任务备份？' }).getByRole('button', { name: '确认恢复', exact: true }).click();
  await editor(page).fill('副本的人工修改');
  await manage(page);
  await expect(manager(page).getByRole('listitem')).toHaveCount(2);
  const current = manager(page).getByRole('listitem').filter({ hasText: '当前项目' });
  await current.getByRole('button', { name: '删除项目 备份项目', exact: true }).click();
  await capture(page, info, '04-delete-confirmation');
  await current.getByRole('button', { name: '确认删除项目', exact: true }).click();
  await expect(manager(page).getByRole('listitem')).toHaveCount(1);
  const remaining = await download(page, info, card(page, '备份项目').getByRole('button', { name: '备份项目 备份项目', exact: true }), 'remaining-project.json');
  expect(remaining.id).toBe(first.id);
  expect(remaining.entries[0].manual).toBe('旧任务的人工修改');
  await card(page, '备份项目').getByRole('button', { name: '打开项目', exact: true }).click();
  await expect(editor(page)).toHaveValue('旧任务的人工修改');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await manage(page);
  await expect(manager(page).getByRole('listitem')).toHaveCount(1);
  await capture(page, info, '05-deletion-isolated');
});

test('旧单任务和队列自动转存，刷新后继续读取，服务密钥保持独立', async ({ page }, info) => {
  const project = legacy();
  await page.addInitScript(({ project, key }) => {
    if (sessionStorage.getItem('legacy-prepared')) return;
    localStorage.setItem(key, JSON.stringify(project));
    localStorage.setItem('fangyi-mod-queue-v1', JSON.stringify({ schemaVersion: 1, items: [{ id: 'old-item', name: 'old.jar', path: 'mods/old.jar', selected: true, project: { ...project, id: 'legacy-queue' } }] }));
    localStorage.setItem('g15-secret-fixture', 'separate-key');
    sessionStorage.setItem('legacy-prepared', 'yes');
  }, { project, key: LEGACY_PROJECT_KEY });
  await page.goto('/');
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await expect(editor(page)).toHaveValue('旧任务的人工修改');
  await expect(page.getByRole('region', { name: '多模组队列', exact: true }).getByRole('listitem')).toHaveCount(1);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), LEGACY_PROJECT_KEY)).toBeNull();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('fangyi-mod-queue-v1'))).toBeNull();
  await page.getByRole('navigation', { name: '主要功能', exact: true }).getByRole('button', { name: '翻译服务', exact: true }).click();
  await page.getByRole('button', { name: /^自定义兼容接口/ }).click();
  await page.getByRole('textbox', { name: /^接口地址/ }).fill('https://translate.example.test/v1');
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('g15-test-model');
  await page.getByRole('textbox', { name: /^API 密钥/ }).fill('g15-test-key');
  await page.getByRole('checkbox', { name: '记住密钥，仅保存在当前浏览器', exact: true }).check();
  await page.getByRole('button', { name: '保存服务设置', exact: true }).click();
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(editor(page)).toHaveValue('旧任务的人工修改');
  await page.getByRole('navigation', { name: '主要功能', exact: true }).getByRole('button', { name: '翻译服务', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '模型名称', exact: true })).toHaveValue('g15-test-model');
  await expect(page.getByRole('textbox', { name: /^API 密钥/ })).toHaveValue('g15-test-key');
  await page.getByRole('button', { name: '关闭对话框', exact: true }).click();
  await expect(page.getByRole('region', { name: '多模组队列', exact: true }).getByRole('listitem')).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('g15-secret-fixture'))).toBe('separate-key');
  await manage(page);
  const backup = await download(page, info, card(page, '旧任务').getByRole('button', { name: '备份项目 旧任务', exact: true }), 'migrated.json');
  expect(backup.id).toBe('legacy-project');
  expect(JSON.stringify(backup)).not.toContain('separate-key');
  expect(JSON.stringify(backup)).not.toContain('g15-test-key');
  await capture(page, info, '06-migrated-project');
});

for (const damaged of [false, true]) {
  test(`${damaged ? '损坏的' : '不同版本的'}旧任务保留原记录，可直接备份且不改动项目库`, async ({ page }, info) => {
    const project = legacy('项目库中的任务');
    project.entries[0].manual = '数据库中的人工修改';
    const raw = damaged ? '{ "schemaVersion": 1, "entries": [' : JSON.stringify({ ...legacy(), updatedAt: '2026-12-03T00:00:00.000Z' });
    await page.addInitScript(({ project, raw, key }) => {
      localStorage.setItem(key, raw);
      const request = indexedDB.open('fangyi-projects', 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('projects', { keyPath: 'id' }).put(project);
        db.createObjectStore('summaries', { keyPath: 'id' }).put({ id: project.id, name: project.name, updatedAt: project.updatedAt, sourceLocale: 'en_us', targetLocale: 'zh_cn', entryCount: 1, translatedCount: 1, version: '1.0' });
        const state = db.createObjectStore('state');
        state.put(project.id, 'activeProjectId');
        state.put({ id: project.id, updatedAt: project.updatedAt }, 'legacyProjectMigrated');
      };
      request.onsuccess = () => request.result.close();
    }, { project, raw, key: LEGACY_PROJECT_KEY });
    await page.goto('/');
    await expect(page.locator('main')).not.toHaveAttribute('inert', '');
    await expect(editor(page)).toHaveValue('数据库中的人工修改');
    const warning = page.getByRole('alert').filter({ hasText: damaged ? '旧本地任务记录损坏' : '旧本地任务与已迁入的版本不同' });
    await expect(warning).toBeVisible();
    await capture(page, info, damaged ? '11-damaged-legacy-record' : '10-conflicting-legacy-record');
    const pending = page.waitForEvent('download');
    await warning.getByRole('button', { name: '备份旧任务原记录', exact: true }).click();
    const file = await pending;
    expect(file.suggestedFilename()).toBe('旧任务原记录.json');
    const path = info.outputPath('legacy-record.json');
    await file.saveAs(path);
    expect(await readFile(path, 'utf8')).toBe(raw);
    expect(await page.evaluate(key => localStorage.getItem(key), LEGACY_PROJECT_KEY)).toBe(raw);
    await expect(editor(page)).toHaveValue('数据库中的人工修改');
    await manage(page);
    await expect(manager(page).getByRole('listitem')).toHaveCount(1);
    const backup = await download(page, info, card(page, project.name).getByRole('button', { name: `备份项目 ${project.name}`, exact: true }), 'unchanged-project.json');
    expect(backup.entries[0].manual).toBe('数据库中的人工修改');
  });
}

test('IndexedDB 不可用时保留页面编辑，明确提示并可下载当前任务备份', async ({ page }, info) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }); });
  await page.goto('/');
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await expect(page.getByRole('button', { name: '选择模组文件', exact: true })).toBeEnabled();
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(await jar('Unsaved mod', 'An unsaved project widget'));
  await editor(page).fill('存储失败也保留的修改');
  await expect(page.locator('.save-status')).toContainText('存储异常');
  const backup = await download(page, info, page.getByRole('button', { name: '立即备份任务', exact: true }), 'unsaved-backup.json');
  expect(backup.entries[0].manual).toBe('存储失败也保留的修改');
  await expect(editor(page)).toHaveValue('存储失败也保留的修改');
  await capture(page, info, '07-storage-unavailable');
});

test('手机暗色下项目管理可用，长名称不撑开页面，取消删除保留数据', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await page.getByRole('button', { name: '切换到暗色主题', exact: true }).click();
  const name = '一个名称很长的独立汉化项目'.repeat(6);
  await page.getByLabel('恢复任务备份', { exact: true }).setInputFiles({ name: 'long.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy(name))) });
  await expect(editor(page)).toHaveValue('旧任务的人工修改');
  await manage(page);
  await expect(manager(page).getByRole('listitem')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await manager(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await capture(page, info, '08-projects-mobile-dark');
  await card(page, name).getByRole('button', { name: `删除项目 ${name}`, exact: true }).click();
  await card(page, name).getByRole('button', { name: '保留项目', exact: true }).click();
  await expect(manager(page).getByRole('listitem')).toHaveCount(1);
  const backup = await download(page, info, card(page, name).getByRole('button', { name: `备份项目 ${name}`, exact: true }), 'mobile-backup.json');
  expect(backup.name).toBe(name);
  await capture(page, info, '09-projects-mobile-retained');
});
