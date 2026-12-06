import { test, expect, type Page, type TestInfo, type Locator } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const sample = (name: string) => path.resolve('测试资料', name);
const jar = sample('steelftgs-1.0.4.jar');
const packFile = sample('Axiombrae自用模组汉化包1.21.1.zip');
const sourcePath = 'assets/example/lang/en_us.json';
const chinesePath = 'assets/example/lang/zh_cn.json';
const firstKey = 'item.steelftgs.steelfgts';
let image = 0;

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${String(++image).padStart(3, '0')}-${name}.png`), fullPage: true });
}
async function act(page: Page, info: TestInfo, name: string, action: () => Promise<unknown>) {
  await action();
  await capture(page, info, name);
}
async function payload(files: Record<string, unknown>, name = 'example.jar') {
  const zip = new JSZip();
  for (const [file, value] of Object.entries(files)) zip.file(file, typeof value === 'string' ? value : JSON.stringify(value));
  return { name, mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}
async function upload(page: Page, info: TestInfo, file: string | Awaited<ReturnType<typeof payload>>) {
  await act(page, info, 'import-mod', () => page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(file));
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
  await capture(page, info, 'mod-ready');
}
async function importSimple(page: Page, info: TestInfo, source: Record<string, string> = { one: 'First line', two: 'Second line' }) {
  await upload(page, info, await payload({ [sourcePath]: source }));
}
async function download(page: Page, info: TestInfo, button: Locator, name: string) {
  const pending = page.waitForEvent('download');
  await button.click();
  const file = await pending;
  const location = info.outputPath(name);
  await file.saveAs(location);
  await capture(page, info, `download-${name}`);
  return readFile(location);
}
async function start(page: Page, info: TestInfo) {
  await act(page, info, 'translation-confirmation', () => page.getByRole('button', { name: '补译选中的缺项' }).click());
  await expect(page.getByRole('dialog')).toContainText('不发送完整 JAR');
  await act(page, info, 'translation-started', () => page.getByRole('button', { name: '同意发送并开始翻译' }).click());
}
async function customSettings(page: Page, info: TestInfo, remember = false) {
  await act(page, info, 'service-open', () => page.getByRole('button', { name: '翻译服务', exact: true }).click());
  await act(page, info, 'custom-preset', () => page.getByRole('button', { name: '自定义兼容接口 自有 API 或自建中转' }).click());
  await act(page, info, 'custom-address', () => page.getByRole('textbox', { name: /^接口地址/ }).fill('https://translate.example.test/v1'));
  await act(page, info, 'custom-model', () => page.getByRole('textbox', { name: '模型名称', exact: true }).fill('test-model'));
  await act(page, info, 'custom-key', () => page.getByRole('textbox', { name: /^API 密钥/ }).fill('local-test-key'));
  if (remember) await act(page, info, 'remember-key', () => page.getByRole('checkbox', { name: '记住密钥，仅保存在当前浏览器' }).check());
  await act(page, info, 'service-saved', () => page.getByRole('button', { name: '保存服务设置' }).click());
}
function complete(content: string) {
  return JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] });
}

test.beforeEach(async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return ['127.0.0.1', 'localhost'].includes(url.hostname) ? route.continue() : route.abort();
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await capture(page, info, 'initial');
  await info.attach('browser-errors', { body: Buffer.from(JSON.stringify(errors)), contentType: 'application/json' });
  (page as Page & { observedErrors?: string[] }).observedErrors = errors;
});
test.afterEach(async ({ page }, info) => {
  const errors = (page as Page & { observedErrors?: string[] }).observedErrors || [];
  await info.attach('console-errors', { body: Buffer.from(JSON.stringify(errors)), contentType: 'application/json' });
  const unexpected = errors.filter(message => !/ERR_FAILED|429|401|503/.test(message));
  expect(unexpected).toEqual([]);
});

test('四种宽度：入口、服务、术语和帮助可用', async ({ page }, info) => {
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capture(page, info, `empty-${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole('button', { name: '选择模组文件' })).toBeVisible();
    const tools = page.getByRole('navigation', { name: width <= 768 ? '手机功能入口' : '主要功能' });
    await act(page, info, `service-${width}`, () => tools.getByRole('button', { name: '翻译服务', exact: true }).click());
    await expect(page.getByRole('textbox', { name: '模型名称', exact: true })).toHaveValue('Index-Translate-35B-A3B');
    await act(page, info, 'close-service', () => page.getByRole('button', { name: '关闭对话框' }).click());
    await act(page, info, `glossary-${width}`, () => tools.getByRole('button', { name: /^术语表/ }).click());
    await expect(page.getByRole('textbox', { name: /^我的模组术语/ })).toBeVisible();
    await act(page, info, 'close-glossary', () => page.getByRole('button', { name: '关闭对话框' }).click());
    await act(page, info, `help-${width}`, () => page.getByRole('button', { name: '打开使用指南' }).click());
    await expect(page.getByRole('dialog').getByRole('group')).toHaveCount(16);
    await expect(page.getByRole('dialog').getByText(/查找替换、撤销与快捷键/, { exact: false })).toBeVisible();
    await expect(page.getByRole('dialog').getByText(/任务书与 KubeJS/, { exact: false })).toBeVisible();
    await expect(page.getByRole('dialog').getByText(/并发、批量与限流/, { exact: false })).toBeVisible();
    await expect(page.getByRole('dialog').getByText(/审核报告与校对表/, { exact: false })).toBeVisible();
    await expect(page.getByRole('dialog').locator('summary').filter({ hasText: 'CFPA 社区布局' })).toBeVisible();
    await act(page, info, 'close-help', () => page.getByRole('button', { name: '关闭对话框' }).click());
  }
});

test('普通窗口和低高度窗口：清理入口始终可见、可点击，侧栏上部可滚动', async ({ page }, info) => {
  const sizes = [
    { width: 1440, height: 900 }, { width: 1366, height: 650 },
    { width: 1280, height: 720 }, { width: 1280, height: 600 },
    { width: 1024, height: 600 }, { width: 769, height: 600 },
    { width: 1024, height: 480 },
  ];
  for (const imported of [false, true]) {
    if (imported) await importSimple(page, info);
    for (const size of sizes) {
      await page.setViewportSize(size);
      const clear = page.getByRole('button', { name: '清理本机记录', exact: true });
      await expect(clear).toBeInViewport({ ratio: 1 });
      const box = await clear.boundingBox();
      expect(box!.y + box!.height).toBeLessThanOrEqual(size.height);
      await clear.click({ timeout: 3000 });
      await expect(page.getByRole('dialog', { name: '清理本机任务记录？' })).toBeVisible();
      await page.getByRole('button', { name: '保留记录', exact: true }).click();
    }
    await page.locator('.sidebar-content').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(page.getByRole('button', { name: imported ? '导入 / 更新模组' : '导入模组 JAR', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: '清理本机记录', exact: true })).toBeInViewport({ ratio: 1 });
    await capture(page, info, imported ? 'short-sidebar-project' : 'short-sidebar-empty');
  }
  await page.setViewportSize({ width: 768, height: 600 });
  await expect(page.getByRole('button', { name: '清理本机记录', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '清理记录', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '清理本机任务记录？' })).toBeVisible();
  await page.getByRole('button', { name: '保留记录', exact: true }).click();
});

test('取消当前任务：各宽度可见、可备份和返回，停止翻译并保留服务设置', async ({ page }, info) => {
  await importSimple(page, info);
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('人工保留');
  const cancel = page.getByRole('button', { name: '取消当前任务', exact: true });
  for (const width of [1440, 1280, 1024, 769, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(cancel).toBeVisible();
    await expect(cancel).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await capture(page, info, `cancel-task-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await cancel.click();
  await expect(page.getByRole('dialog')).toContainText('移除当前工作台及浏览器保存的任务进度');
  const backup = await download(page, info, page.getByRole('button', { name: '先下载任务备份' }), 'cancel-backup.json');
  expect(JSON.parse(backup.toString()).entries[0].manual).toBe('人工保留');
  await page.getByRole('button', { name: '继续当前任务', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('人工保留');
  await customSettings(page, info, true);
  let release: (() => void) | undefined;
  let requested = false;
  await page.route('**/chat/completions', async route => {
    requested = true;
    const item = JSON.parse(route.request().postDataJSON().messages[1].content);
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ contentType: 'application/json', body: complete(JSON.stringify({ id: item.id, translation: '迟到的译文' })) }).catch(() => {});
  });
  await start(page, info);
  await expect.poll(() => requested).toBe(true);
  await cancel.click();
  await act(page, info, 'task-cancelled', () => page.getByRole('button', { name: '确认取消任务', exact: true }).click());
  release?.();
  await expect(page.getByRole('button', { name: '选择模组文件' })).toBeVisible();
  await expect(page.getByRole('region', { name: '对照编辑器' })).toHaveCount(0);
  await expect(cancel).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: '选择模组文件' })).toBeVisible();
  await page.getByRole('button', { name: '翻译服务', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '模型名称', exact: true })).toHaveValue('test-model');
  await expect(page.getByRole('textbox', { name: /^API 密钥/ })).toHaveValue('local-test-key');
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await importSimple(page, info, { next: 'Next task' });
  await expect(page.locator('.entry-list tbody tr')).toHaveCount(1);
});

test('真实文件：人工校对、格式、版本沿用、三种下载和刷新恢复', async ({ page }, info) => {
  test.skip(![sample('steelftgs-1.0.3.jar'), jar, packFile].every(file => existsSync(file)), '需自行在测试资料目录准备两版模组和资源包；公开仓库不分发第三方归档。');
  await upload(page, info, sample('steelftgs-1.0.3.jar'));
  const value = page.getByRole('textbox', { name: '中文译文 zh_cn' });
  await act(page, info, 'manual-steel', () => value.fill('钢'));
  await value.press('ControlOrMeta+A');
  await act(page, info, 'bold-selection', () => page.getByRole('button', { name: '粗体', exact: true }).click());
  await expect(value).toHaveValue('§l钢§r');
  await act(page, info, 'color-palette', () => page.getByRole('button', { name: '选择文字颜色' }).click());
  await expect(page.locator('.color-palette button')).toHaveCount(16);
  await act(page, info, 'color-inserted', () => page.locator('.color-palette button').nth(10).click());
  const styled = await value.inputValue();
  expect(styled).toContain('§a');
  await act(page, info, 'update-upload', () => page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(jar));
  await expect(page.getByRole('dialog')).toContainText('作为新版本，沿用当前译文');
  await act(page, info, 'update-confirm', () => page.getByRole('button', { name: '确认使用这个模组' }).click());
  await expect(value).toHaveValue(styled);
  await act(page, info, 'placeholder-entry', () => page.getByRole('button', { name: 'tooltip.steelftgs.iron_counter', exact: true }).click());
  await act(page, info, 'broken-placeholder', () => value.fill('钢：%s'));
  await expect(page.locator('.entry-problems')).toContainText('占位符');
  await act(page, info, 'fixed-placeholder', () => value.fill('钢：%s/%s'));
  await act(page, info, 'import-real-pack', () => page.getByLabel('上传已有资源包 ZIP', { exact: true }).setInputFiles(packFile));
  await expect(page.getByRole('button', { name: '更换资源包' })).toBeVisible();
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capture(page, info, `editor-${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(value).toBeVisible();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await act(page, info, 'export-open', () => page.getByRole('button', { name: '导出汉化文件', exact: true }).click());
  await expect(page.getByRole('button', { name: '下载资源包 ZIP' })).toBeDisabled();
  await act(page, info, 'choose-valid', () => page.getByRole('button', { name: '仅选择目前可导出的条目' }).click());
  await act(page, info, 'target-version', () => page.getByRole('combobox', { name: /^目标游戏版本/ }).selectOption('1.20.4'));
  const fresh = await JSZip.loadAsync(await download(page, info, page.getByRole('button', { name: '下载资源包 ZIP' }), 'new.zip'));
  const lang = JSON.parse(await fresh.file('assets/steelftgs/lang/zh_cn.json')!.async('string'));
  expect(lang).toEqual({ [firstKey]: styled, 'tooltip.steelftgs.iron_counter': '钢：%s/%s' });
  expect(JSON.parse(await fresh.file('pack.mcmeta')!.async('string')).pack.pack_format).toBe(22);
  await act(page, info, 'merge-mode', () => page.getByRole('button', { name: /^合入已有资源包 / }).click());
  await expect(page.getByText('资源包格式与所选游戏版本不一致。')).toBeVisible();
  await act(page, info, 'target-original-version', () => page.getByRole('combobox', { name: /^目标游戏版本/ }).selectOption('1.21.1'));
  const merged = await JSZip.loadAsync(await download(page, info, page.getByRole('button', { name: '下载资源包 ZIP' }), 'merged.zip'));
  const originalPack = await JSZip.loadAsync(await readFile(packFile));
  for (const [name, file] of Object.entries(originalPack.files)) {
    expect(merged.files[name], name).toBeDefined();
    if (!file.dir) expect(Buffer.compare(await file.async('nodebuffer'), await merged.file(name)!.async('nodebuffer')), name).toBe(0);
  }
  await act(page, info, 'jar-mode', () => page.getByRole('button', { name: /^导出汉化 JAR / }).click());
  const modified = await JSZip.loadAsync(await download(page, info, page.getByRole('button', { name: '下载汉化 JAR' }), 'localized.jar'));
  const originalMod = await JSZip.loadAsync(await readFile(jar));
  for (const [name, file] of Object.entries(originalMod.files)) {
    expect(modified.files[name], name).toBeDefined();
    if (!file.dir) expect(Buffer.compare(await file.async('nodebuffer'), await modified.file(name)!.async('nodebuffer')), name).toBe(0);
  }
  await act(page, info, 'export-close', () => page.getByRole('button', { name: '关闭对话框' }).click());
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(page.getByText('已恢复本机任务，文字和修改都在。')).toBeVisible();
  await capture(page, info, 'restored-project');
  await act(page, info, 'restored-first-entry', () => page.getByRole('button', { name: firstKey, exact: true }).click());
  await expect(value).toHaveValue(styled);
  await act(page, info, 'restored-export', () => page.getByRole('button', { name: '导出汉化文件', exact: true }).click());
  await expect(page.getByRole('button', { name: '下载汉化 JAR' })).toBeDisabled();
  await expect(page.getByRole('dialog')).toContainText('原归档未保留');
  await act(page, info, 'restored-new-mode', () => page.getByRole('button', { name: /^新建资源包 / }).click());
  await download(page, info, page.getByRole('button', { name: '下载资源包 ZIP' }), 'restored.zip');
});

test('无英文时明确选择源语言，多命名空间和来源冲突不会串译文', async ({ page }, info) => {
  const noEnglish = await payload({ 'assets/example/lang/ru_ru.json': { same: 'Привет' }, 'assets/other/lang/ru_ru.json': { same: 'Другой' }, 'assets/example/lang/zh_cn.json': { same: '模组译文' } });
  await act(page, info, 'no-english-import', () => page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(noEnglish));
  await expect(page.getByRole('button', { name: '确认使用这个模组' })).toBeDisabled();
  await act(page, info, 'source-choice', () => page.getByRole('combobox', { name: '确认源语言' }).selectOption('ru_ru'));
  await act(page, info, 'source-confirmed', () => page.getByRole('button', { name: '确认使用这个模组' }).click());
  await expect(page.locator('.entry-list tbody tr')).toHaveCount(2);
  const pack = await payload({ 'pack.mcmeta': { pack: { pack_format: 34, description: '测试' } }, [chinesePath]: { same: '资源包译文', old: '保留旧键' }, 'assets/other/lang/zh_cn.json': { same: '另一空间译文' } }, 'existing.zip');
  await act(page, info, 'conflict-pack', () => page.getByLabel('上传已有资源包 ZIP', { exact: true }).setInputFiles(pack));
  const value = page.getByRole('textbox', { name: '中文译文 zh_cn' });
  await expect(value).toHaveValue('资源包译文');
  await expect(page.locator('.conflict-box')).toContainText('模组译文');
  await act(page, info, 'manual-preferred', () => value.fill('人工优先'));
  await act(page, info, 'namespace-filter', () => page.getByRole('combobox', { name: '命名空间', exact: true }).selectOption('other'));
  await expect(value).toHaveValue('另一空间译文');
  await act(page, info, 'namespace-back', () => page.getByRole('combobox', { name: '命名空间', exact: true }).selectOption('example'));
  await expect(value).toHaveValue('人工优先');
});

test('Index 模拟请求：用户术语、限流自动等候恢复且不记失败', async ({ page }, info) => {
  const calls: string[] = [];
  let limited = true;
  await page.route('**/chat/completions', async route => {
    const body = route.request().postDataJSON();
    const prompt = body.messages[0].content as string;
    const source = prompt.split('【源文】\n')[1].split('\n\n')[0];
    calls.push(source);
    expect(body.model).toBe('Index-Translate-35B-A3B');
    expect(route.request().headers().authorization).toBeUndefined();
    if (limited) { limited = false; return route.fulfill({ status: 429, body: '' }); }
    const translated = source === 'Steel' ? '精钢' : '计数：%s/%s';
    if (source === 'Steel') expect(prompt).toContain('“Steel”必须译为“精钢”');
    await route.fulfill({ contentType: 'application/json', body: complete(translated) });
  });
  await importSimple(page, info, { one: 'Steel', two: 'Count: %s/%s' });
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: '翻译服务', exact: true }).click();
  await page.getByRole('spinbutton', { name: /同时请求数/ }).fill('1');
  await page.getByRole('button', { name: '保存服务设置' }).click();
  await act(page, info, 'terms-open', () => page.getByRole('button', { name: /^术语表/ }).click());
  await act(page, info, 'terms-edit', () => page.getByRole('textbox', { name: /^我的模组术语/ }).fill('Steel = 精钢'));
  await act(page, info, 'terms-save', () => page.getByRole('button', { name: '保存术语表' }).click());
  await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2030-01-01T00:00:01Z'));
  await start(page, info);
  // 看到等待状态后，429 已交给队列处理，再推进冷却计时。
  await expect(page.locator('.task-progress')).toContainText('自动继续');
  await expect(page.locator('.translation-service small')).toContainText('限流');
  await expect(page.getByRole('button', { name: '暂停', exact: true })).toBeVisible();
  await capture(page, info, 'rate-limit-waiting');
  expect(calls).toEqual(['Steel']);
  await expect(page.getByRole('button', { name: '重试失败项' })).toHaveCount(0);
  await page.clock.runFor(14000);
  expect(calls).toEqual(['Steel']);
  await page.clock.runFor(1000);
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('精钢');
  await expect(page.getByRole('region', { name: '语言覆盖情况' })).toContainText('100%');
  await expect(page.getByRole('button', { name: '重试失败项' })).toBeDisabled();
  expect(calls).toEqual(['Steel', 'Steel', 'Count: %s/%s']);
  await capture(page, info, 'rate-limit-auto-complete');
});

test('翻译途中人工编辑、暂停、继续、取消都保留已完成内容', async ({ page }, info) => {
  let mode = 'manual';
  let pending: (() => void) | undefined;
  let count = 0;
  await page.route('**/chat/completions', async route => {
    count++;
    if (mode === 'manual' || mode === 'hold') await new Promise<void>(resolve => { pending = resolve; });
    await route.fulfill({ contentType: 'application/json', body: complete('机器译文') }).catch(() => {});
  });
  await importSimple(page, info);
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: '翻译服务', exact: true }).click();
  await page.getByRole('spinbutton', { name: /同时请求数/ }).fill('1');
  await page.getByRole('button', { name: '保存服务设置' }).click();
  await start(page, info);
  await expect.poll(() => count).toBe(1);
  await act(page, info, 'edit-during-request', () => page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('人工保留'));
  mode = 'hold'; pending?.();
  await expect.poll(() => count).toBe(2);
  await act(page, info, 'paused', () => page.getByRole('button', { name: '暂停', exact: true }).click());
  await expect(page.getByRole('button', { name: '继续', exact: true })).toBeVisible();
  pending?.(); mode = 'complete';
  await act(page, info, 'resumed', () => page.getByRole('button', { name: '继续', exact: true }).click());
  await expect(page.getByRole('region', { name: '语言覆盖情况' })).toContainText('100%');
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('人工保留');
  await act(page, info, 'retranslate', () => page.getByRole('button', { name: '重译', exact: true }).click());
  mode = 'hold';
  await act(page, info, 'retranslate-confirmed', () => page.getByRole('button', { name: '同意发送并开始翻译' }).click());
  await expect(page.getByRole('button', { name: '取消剩余', exact: true })).toBeVisible();
  await act(page, info, 'cancelled', () => page.getByRole('button', { name: '取消剩余', exact: true }).click());
  pending?.();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('人工保留');
  await expect(page.locator('.translation-excerpt').filter({ hasText: '正在翻译' })).toHaveCount(0);
});

test('自定义接口：对应条目、密钥默认不记住、主动保存、备份排除和恢复', async ({ page }, info) => {
  await importSimple(page, info, { one: 'One' });
  await customSettings(page, info);
  let request: Record<string, unknown> = {};
  await page.route('**/chat/completions', async route => {
    request = route.request().postDataJSON();
    expect(route.request().headers().authorization).toBe('Bearer local-test-key');
    const item = JSON.parse((request.messages as { content: string }[])[1].content);
    await route.fulfill({ contentType: 'application/json', body: complete(JSON.stringify({ id: item.id, translation: '一' })) });
  });
  await start(page, info);
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('一');
  const backup = await download(page, info, page.getByRole('button', { name: '备份任务', exact: true }), 'task.json');
  expect(backup.toString()).not.toContain('local-test-key');
  expect(backup.toString()).not.toContain('apiKey');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await act(page, info, 'service-after-reload', () => page.getByRole('button', { name: '翻译服务', exact: true }).click());
  await expect(page.getByRole('textbox', { name: /^API 密钥/ })).toHaveValue('');
  await act(page, info, 'close-key-check', () => page.getByRole('button', { name: '关闭对话框' }).click());
  await customSettings(page, info, true);
  await page.reload();
  await act(page, info, 'remembered-open', () => page.getByRole('button', { name: '翻译服务', exact: true }).click());
  await expect(page.getByRole('textbox', { name: /^API 密钥/ })).toHaveValue('local-test-key');
  await act(page, info, 'key-cleared', () => page.getByRole('button', { name: '清除保存的密钥' }).click());
  await expect(page.getByRole('textbox', { name: /^API 密钥/ })).toHaveValue('');
  await act(page, info, 'key-dialog-closed', () => page.getByRole('button', { name: '关闭对话框' }).click());
  await act(page, info, 'clear-open', () => page.getByRole('button', { name: '清理本机记录', exact: true }).click());
  await act(page, info, 'clear-confirmed', () => page.getByRole('button', { name: '确认清理', exact: true }).click());
  await expect(page.getByRole('button', { name: '选择模组文件' })).toBeVisible();
  await act(page, info, 'backup-restored', () => page.getByLabel('恢复任务备份', { exact: true }).setInputFiles({ name: 'task.json', mimeType: 'application/json', buffer: backup }));
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('一');
  await expect(page.getByText('已恢复本机任务，文字和修改都在。')).toBeVisible();
});

test('损坏语言、占位符与签名限制在下载前说明', async ({ page }, info) => {
  const invalid = await payload({ [sourcePath]: '{bad' });
  await act(page, info, 'invalid-language', () => page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(invalid));
  await expect(page.getByRole('alert')).toContainText('JSON');
  await upload(page, info, await payload({ [sourcePath]: { count: 'Count: %s/%s' }, 'META-INF/TEST.SF': 'signed' }));
  await act(page, info, 'invalid-translation', () => page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('计数：%s'));
  await act(page, info, 'invalid-export', () => page.getByRole('button', { name: '导出汉化文件', exact: true }).click());
  await expect(page.getByRole('button', { name: '下载资源包 ZIP' })).toBeDisabled();
  await expect(page.getByRole('dialog')).toContainText('必须处理或取消选择');
  await act(page, info, 'invalid-export-close', () => page.getByRole('button', { name: '关闭对话框' }).click());
  await act(page, info, 'translation-fixed', () => page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('计数：%s/%s'));
  await act(page, info, 'signed-export-open', () => page.getByRole('button', { name: '导出汉化文件', exact: true }).click());
  await act(page, info, 'signed-jar-mode', () => page.getByRole('button', { name: /^导出汉化 JAR / }).click());
  await expect(page.getByRole('dialog')).toContainText('包含签名');
  await expect(page.getByRole('button', { name: '下载汉化 JAR' })).toBeDisabled();
  await act(page, info, 'signed-new-mode', () => page.getByRole('button', { name: /^新建资源包 / }).click());
  await expect(page.getByRole('button', { name: '下载资源包 ZIP' })).toBeEnabled();
});

test('高级配置、文本组件说明和 PNG 图标保存后按确认内容导出', async ({ page }, info) => {
  await importSimple(page, info, { one: 'One' });
  await act(page, info, 'advanced-manual', () => page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('一'));
  await act(page, info, 'advanced-export-open', () => page.getByRole('button', { name: '导出汉化文件', exact: true }).click());
  await act(page, info, 'advanced-expanded', () => page.getByText('高级配置 · pack.mcmeta', { exact: true }).click());
  const metadata = { pack: { pack_format: 34, description: { text: '高级说明', color: 'green' }, supported_formats: [22, 34] }, custom: { keep: true } };
  await act(page, info, 'advanced-edited', () => page.getByRole('textbox', { name: '高级资源包配置', exact: true }).fill(JSON.stringify(metadata, null, 2)));
  await expect(page.getByText('说明使用文本组件，请在高级配置中编辑，避免丢失原结构。')).toBeVisible();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await act(page, info, 'advanced-icon', () => page.getByLabel('选择图标', { exact: true }).setInputFiles({ name: 'icon.png', mimeType: 'image/png', buffer: png }));
  await expect(page.getByRole('img', { name: '资源包图标' })).toBeVisible();
  await act(page, info, 'advanced-name', () => page.getByRole('textbox', { name: /^下载文件名/ }).fill('我的汉化'));
  await act(page, info, 'advanced-close', () => page.getByRole('button', { name: '关闭对话框' }).click());
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await capture(page, info, 'advanced-restored');
  await act(page, info, 'advanced-reopen', () => page.getByRole('button', { name: '导出汉化文件', exact: true }).click());
  await expect(page.getByRole('textbox', { name: /^下载文件名/ })).toHaveValue('我的汉化');
  await expect(page.getByRole('img', { name: '资源包图标' })).toBeVisible();
  const zip = await JSZip.loadAsync(await download(page, info, page.getByRole('button', { name: '下载资源包 ZIP' }), 'advanced.zip'));
  expect(JSON.parse(await zip.file('pack.mcmeta')!.async('string'))).toEqual(metadata);
  expect(Buffer.compare(await zip.file('pack.png')!.async('nodebuffer'), png)).toBe(0);
});

test('旧请求失败不会把期间完成的人工译文标为问题', async ({ page }, info) => {
  let finish!: () => void;
  let requested = false;
  await page.route('**/chat/completions', async route => {
    requested = true;
    await new Promise<void>(resolve => { finish = resolve; });
    await route.fulfill({ status: 503, body: '' });
  });
  await importSimple(page, info, { one: 'One' });
  await start(page, info);
  await expect.poll(() => requested).toBe(true);
  await act(page, info, 'manual-before-old-failure', () => page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('人工完成'));
  finish();
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('人工完成');
  await expect(page.locator('.stats-row .stat').nth(3).locator('strong')).toHaveText('0');
  await expect(page.locator('.issue-inline')).toHaveCount(0);
  await capture(page, info, 'manual-ignores-old-failure');
});
