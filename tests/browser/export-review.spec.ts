import { test, expect, type Page, type TestInfo, type Locator } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';

async function jar(files: Record<string, unknown>, name = 'review.jar') {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, typeof value === 'string' ? value : JSON.stringify(value));
  return { name, mimeType: 'application/java-archive', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}
async function importMod(page: Page, files: Record<string, unknown>, name?: string) {
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(await jar(files, name));
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
}
const editor = (page: Page) => page.getByRole('region', { name: '对照编辑器' });
const proofread = (page: Page) => page.getByRole('dialog', { name: '校对表 CSV' });
const exportDialog = (page: Page) => page.getByRole('dialog', { name: '确认并导出' });
const value = (page: Page) => page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true });
const excerpts = (page: Page) => page.locator('.entry-list tbody .translation-excerpt');
const origins = (page: Page) => page.locator('.entry-list tbody .origin');
async function openProofread(page: Page) { await editor(page).getByRole('button', { name: '校对表', exact: true }).click(); await expect(proofread(page)).toBeVisible(); }
async function openExport(page: Page) { await page.getByRole('button', { name: '导出汉化文件', exact: true }).click(); await expect(exportDialog(page)).toBeVisible(); }
async function save(page: Page, button: Locator, name: string, info: TestInfo) {
  const pending = page.waitForEvent('download');
  await button.click();
  const location = info.outputPath(name);
  await (await pending).saveAs(location);
  return readFile(location);
}
async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}
const language = { one: 'First line', two: 'Stored: %s', three: 'Third line' };
const files = { 'assets/example/lang/en_us.json': language, 'assets/example/lang/zh_cn.json': { two: '已储存：%s' } };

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
  expect(errors).toEqual([]);
});

test('校对表导出后改一格导回，只更新那一条；空译文不覆盖，可一步撤销', async ({ page }, info) => {
  await importMod(page, files);
  await openProofread(page);
  await expect(proofread(page)).toContainText('3 条 · 含缺译条目');
  const csv = await save(page, proofread(page).getByRole('button', { name: '下载 CSV 校对表', exact: true }), 'proofread.csv', info);
  const text = csv.toString('utf8');
  expect(text).toBe('\uFEFF' + [
    'namespace,type,key,source,translation,origin',
    'example,lang,one,First line,,待补译',
    'example,lang,two,Stored: %s,已储存：%s,模组自带',
    'example,lang,three,Third line,,待补译',
  ].join('\r\n') + '\r\n');
  const edited = (content: string) => proofread(page).getByLabel('上传校对后的 CSV', { exact: true }).setInputFiles({ name: '校对表.csv', mimeType: 'text/csv', buffer: Buffer.from(content) });
  await edited(text.replace('one,First line,,待补译', 'one,First line,第一条,待补译'));
  await expect(proofread(page)).toContainText('将更新 1 条；与当前译文相同 1 条，译文留空 1 行，未导入 0 行');
  await expect(proofread(page).locator('tbody tr')).toHaveCount(1);
  await expect(proofread(page).locator('tbody tr td').nth(2)).toHaveText('第一条');
  await shot(page, info, '01-proofread-preview');
  await proofread(page).getByRole('button', { name: '导入 1 条译文', exact: true }).click();
  await expect(proofread(page)).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('已导入 1 条校对译文');
  await expect(excerpts(page)).toHaveText(['第一条', '已储存：%s', '等待补译']);
  await expect(origins(page)).toHaveText(['人工修改', '模组自带', '待补译']);
  await editor(page).getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('已撤销：导入校对表');
  await expect(excerpts(page)).toHaveText(['等待补译', '已储存：%s', '等待补译']);
  await editor(page).getByRole('button', { name: '重做', exact: true }).click();
  await expect(excerpts(page)).toHaveText(['第一条', '已储存：%s', '等待补译']);
  // 没有改动的校对表原样导回，不改任何条目。
  await openProofread(page);
  await edited(text);
  await expect(proofread(page)).toContainText('没有需要更新的译文');
  await expect(proofread(page).getByRole('button', { name: '导入 0 条译文', exact: true })).toBeDisabled();
});

test('原文不同的条目需确认，找不到的行列出，导入后出问题的条目标出；非 UTF-8 或非校对表给出原因', async ({ page }, info) => {
  await importMod(page, files);
  await openProofread(page);
  const upload = (buffer: Buffer) => proofread(page).getByLabel('上传校对后的 CSV', { exact: true }).setInputFiles({ name: '校对表.csv', mimeType: 'text/csv', buffer });
  await upload(Buffer.from([
    'namespace,type,key,source,translation,origin',
    'example,lang,one,Old source,第一条,待补译',
    'example,lang,two,Stored: %s,已储存：,模组自带',
    'example,lang,ghost,Nope,什么,待补译',
  ].join('\r\n')));
  await expect(proofread(page)).toContainText('将更新 1 条；与当前译文相同 0 条，译文留空 0 行，未导入 1 行');
  await expect(proofread(page).locator('.warning-box').first()).toContainText('1 条导入后会出现必须处理的问题');
  await expect(proofread(page).locator('.warning-box').nth(1)).toContainText('1 条的原文与校对表不同');
  await expect(proofread(page).locator('tr.risky')).toHaveCount(1);
  await expect(proofread(page)).toContainText('第 4 行：找不到条目 example / ghost');
  await expect(proofread(page).getByRole('button', { name: '导入 1 条译文', exact: true })).toBeEnabled();
  await shot(page, info, '02-proofread-conflicts');
  await proofread(page).getByRole('checkbox', { name: '仍然导入这些译文' }).check();
  await expect(proofread(page).getByRole('button', { name: '导入 2 条译文', exact: true })).toBeEnabled();
  await expect(proofread(page).locator('.change-table').last().locator('tbody tr')).toHaveCount(2);
  await proofread(page).getByRole('button', { name: '关闭', exact: true }).click();
  await expect(excerpts(page)).toHaveText(['等待补译', '已储存：%s', '等待补译']);
  await openProofread(page);
  for (const translations of [['已储存：%s', '已储存：%s！'], ['已储存：%s！', '已储存：%s']]) {
    await upload(Buffer.from([
      'namespace,type,key,source,translation,origin',
      ...translations.map(translation => `example,lang,two,Stored: %s,${translation},模组自带`),
    ].join('\r\n')));
    await expect(proofread(page)).toContainText('同一条目出现不同译文：example / two');
    await expect(proofread(page).getByRole('button', { name: '导入 0 条译文', exact: true })).toBeDisabled();
    await expect(excerpts(page)).toHaveText(['等待补译', '已储存：%s', '等待补译']);
  }
  await upload(Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]));
  await expect(proofread(page).getByRole('alert')).toContainText('CSV 不是 UTF-8 编码');
  await upload(Buffer.from('source,target\nIron Ingot,铁锭\n'));
  await expect(proofread(page).getByRole('alert')).toContainText('不是方译校对表');
  await proofread(page).getByRole('button', { name: '关闭', exact: true }).click();
});

test('导出后下载的审核报告与写入内容一致：列出写入、缺项、有问题和未选中的条目及确认事项', async ({ page }, info) => {
  await importMod(page, { 'assets/example/lang/en_us.json': { a: 'Iron <b>', b: 'Stored: %s', c: 'Gold Ingot', d: 'Diamond' }, 'assets/example/lang/zh_cn.json': { c: '金锭' } });
  const pick = (key: string) => page.locator('.entry-list tbody tr').filter({ has: page.getByRole('button', { name: key, exact: true }) }).getByRole('button').click();
  await pick('a');
  await value(page).fill('铁锭');
  await pick('b');
  await value(page).fill('已储存：');
  await page.getByRole('checkbox', { name: '将此条纳入导出范围' }).uncheck();
  await pick('c');
  await page.getByRole('checkbox', { name: '将此条纳入导出范围' }).uncheck();
  await openExport(page);
  await expect(exportDialog(page)).toContainText('1 个命名空间 · 1 条译文');
  await expect(exportDialog(page).getByRole('button', { name: '下载资源包 ZIP', exact: true })).toBeDisabled();
  await exportDialog(page).getByRole('checkbox', { name: '我知道仍有缺项，本次只导出已有译文' }).check();
  const download = exportDialog(page).getByRole('button', { name: '下载资源包 ZIP', exact: true });
  const zip = await JSZip.loadAsync(await save(page, download, 'review.zip', info));
  expect(JSON.parse(await zip.file('assets/example/lang/zh_cn.json')!.async('string'))).toEqual({ a: '铁锭' });
  await expect(exportDialog(page).getByRole('status')).toContainText('文件已生成');
  const html = (await save(page, exportDialog(page).getByRole('button', { name: '下载本次审核报告', exact: true }), 'report.html', info)).toString('utf8');
  for (const text of ['<h2>写入的译文（1）</h2>', '<h2>未写入的条目（3）</h2>', '已确认仍有 1 条已选原文没有译文', '有问题，未写入', '未选中', '已选，没有译文', 'Iron &lt;b&gt;', '铁锭', '金锭', '变量占位符与原文不一致', '新建资源包 · review-zh_cn.zip']) expect(html).toContain(text);
  await shot(page, info, '03-export-downloaded');
});

test('CFPA 布局按社区仓库目录打包并附原语言文件，设置刷新后保留；缺少原模组时提示重选', async ({ page }, info) => {
  await importMod(page, { 'assets/example/lang/en_us.json': { a: 'Iron Ingot', b: 'Gold Ingot' }, 'fabric.mod.json': { name: 'Example Mod', version: '1.2.0', depends: { minecraft: '>=1.21' } } }, 'cfpa.jar');
  await page.getByRole('button', { name: 'a', exact: true }).click();
  await value(page).fill('铁锭');
  await openExport(page);
  await expect(exportDialog(page).locator('.export-mode strong')).toHaveText(['新建资源包', '合入已有资源包', '导出汉化 JAR', 'CFPA 社区布局']);
  await exportDialog(page).getByRole('button', { name: /^CFPA 社区布局/ }).click();
  const slug = exportDialog(page).getByLabel('CFPA 项目名称', { exact: true });
  const version = exportDialog(page).getByLabel('CFPA Minecraft 版本', { exact: true });
  const button = exportDialog(page).getByRole('button', { name: '下载 CFPA 布局 ZIP', exact: true });
  await expect(slug).toHaveValue('example');
  await expect(version).toHaveValue('1.21-fabric');
  await expect(exportDialog(page).getByLabel(/^下载文件名/)).toHaveValue('Example Mod-cfpa.zip');
  // 没有译文的已选条目与其他导出方式一样，需要明确接受部分导出。
  await exportDialog(page).getByRole('checkbox', { name: '我知道仍有缺项，本次只导出已有译文' }).check();
  await expect(button).toBeEnabled();
  await slug.fill('../bad');
  await expect(button).toBeDisabled();
  await slug.fill('example-mod');
  await version.selectOption('1.21');
  await expect(exportDialog(page)).toContainText('projects/assets/example-mod/1.21/');
  await shot(page, info, '04-cfpa-settings');
  const zip = await JSZip.loadAsync(await save(page, button, 'cfpa.zip', info));
  expect(Object.values(zip.files).filter(entry => !entry.dir).map(entry => entry.name).sort()).toEqual(['projects/assets/example-mod/1.21/example/lang/en_us.json', 'projects/assets/example-mod/1.21/example/lang/zh_cn.json']);
  expect(JSON.parse(await zip.file('projects/assets/example-mod/1.21/example/lang/zh_cn.json')!.async('string'))).toEqual({ a: '铁锭' });
  await expect(exportDialog(page).getByRole('status')).toContainText('projects/assets/example-mod/1.21/');
  await exportDialog(page).getByRole('button', { name: '关闭对话框' }).click();
  await expect(page.locator('.save-status')).toContainText('已保存');
  await openExport(page);
  await expect(exportDialog(page).getByRole('button', { name: /^CFPA 社区布局/ })).toHaveClass(/chosen/);
  await expect(slug).toHaveValue('example-mod');
  await expect(version).toHaveValue('1.21');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
  await expect(exportDialog(page).getByRole('button', { name: /^CFPA 社区布局/ })).toHaveClass(/chosen/);
  await expect(exportDialog(page).locator('.warning-box').first()).toContainText('原归档未保留');
  await expect(button).toBeDisabled();
});

test('非简体中文目标不提供 CFPA 布局；手机与暗色主题下新窗口无横向溢出', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '切换到暗色主题' }).click();
  await page.getByLabel('选择目标语言', { exact: true }).selectOption('de_de');
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(await jar({ 'assets/example/lang/en_us.json': { a: 'Iron Ingot' } }, 'mobile.jar'));
  await expect(editor(page)).toBeVisible();
  const fits = (target: Locator) => target.evaluate(element => element.scrollWidth <= element.clientWidth + 1);
  await openProofread(page);
  expect(await fits(proofread(page))).toBe(true);
  await shot(page, info, '05-mobile-dark-proofread');
  await proofread(page).getByRole('button', { name: '关闭', exact: true }).click();
  await openExport(page);
  await expect(exportDialog(page).locator('.export-mode strong')).toHaveText(['新建资源包', '合入已有资源包', '导出汉化 JAR']);
  expect(await fits(exportDialog(page))).toBe(true);
  await shot(page, info, '06-mobile-dark-export');
});
