import { test, expect, type Page, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';

async function jar(files: Record<string, unknown>, name = 'editor.jar') {
  const zip = new JSZip();
  for (const [path, value] of Object.entries(files)) zip.file(path, JSON.stringify(value));
  return { name, mimeType: 'application/java-archive', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}
async function importMod(page: Page, en: Record<string, string>, zh?: Record<string, string>) {
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles(await jar({ 'assets/example/lang/en_us.json': en, ...(zh ? { 'assets/example/lang/zh_cn.json': zh } : {}) }));
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
}
const editor = (page: Page) => page.getByRole('region', { name: '对照编辑器' });
const dialog = (page: Page) => page.getByRole('dialog', { name: '查找与替换' });
const value = (page: Page) => page.getByRole('textbox', { name: '中文译文 zh_cn', exact: true });
const undo = (page: Page) => editor(page).getByRole('button', { name: '撤销', exact: true });
const redo = (page: Page) => editor(page).getByRole('button', { name: '重做', exact: true });
const openReplace = (page: Page) => editor(page).getByRole('button', { name: '查找与替换', exact: true }).click();
async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}
const lines = (count: number, word: string) => Array.from({ length: count }, (_, index) => `${word} line ${index}`);
const six = { one: 'One', two: 'Two', three: 'Three', four: 'Four', five: 'Five', six: 'Six' };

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

test('替换 50 条译文后一步撤销全部，再重做恢复；作用范围与筛选结果一致', async ({ page }, info) => {
  await importMod(page, Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`key${index}`, `Line ${index}`])), Object.fromEntries(lines(50, 'Diamond').map((line, index) => [`key${index}`, line])));
  const excerpts = page.locator('.entry-list tbody .translation-excerpt');
  const origins = page.locator('.entry-list tbody .origin');
  await expect(undo(page)).toBeDisabled();
  await expect(redo(page)).toBeDisabled();
  await openReplace(page);
  await expect(dialog(page).locator('.section-heading')).toContainText('输入查找内容后显示');
  await expect(dialog(page).getByRole('button', { name: '替换译文', exact: true })).toBeDisabled();
  await dialog(page).getByRole('textbox', { name: '查找内容' }).fill('Diamond');
  await dialog(page).getByRole('textbox', { name: '替换为' }).fill('钻石');
  await expect(dialog(page).locator('.section-heading')).toContainText('50 条译文 · 50 处');
  await expect(dialog(page).locator('tbody tr')).toHaveCount(30);
  await expect(dialog(page).locator('tbody tr').first().locator('td').nth(1)).toHaveText('Diamond line 0');
  await expect(dialog(page).locator('tbody tr').first().locator('td').nth(2)).toHaveText('钻石 line 0');
  await expect(dialog(page).locator('mark').first()).toHaveText('Diamond');
  await shot(page, info, '01-replace-preview');
  await dialog(page).getByRole('button', { name: '查看全部 50 条' }).click();
  await expect(dialog(page).locator('tbody tr')).toHaveCount(50);
  await dialog(page).getByRole('button', { name: '替换 50 条译文', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('已替换 50 条译文');
  await expect(excerpts).toHaveText(lines(40, '钻石'));
  expect(await origins.allTextContents()).toEqual(Array(40).fill('人工修改'));
  await expect(undo(page)).toBeEnabled();
  await undo(page).click();
  await expect(excerpts).toHaveText(lines(40, 'Diamond'));
  expect(await origins.allTextContents()).toEqual(Array(40).fill('模组自带'));
  await expect(page.locator('.toast')).toContainText('已撤销：替换译文（50 条）');
  await redo(page).click();
  await expect(excerpts).toHaveText(lines(40, '钻石'));
  await expect(page.locator('.toast')).toContainText('已重做：替换译文（50 条）');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect(excerpts).toHaveText(lines(40, 'Diamond'));
  await page.keyboard.press('Control+y');
  await expect(excerpts).toHaveText(lines(40, '钻石'));
  await shot(page, info, '02-after-redo');

  // 此时全部 50 条已是“钻石”；在筛选范围内再替换，范围外的条目不受影响。
  const search = editor(page).getByRole('textbox', { name: '查找条目' });
  await search.fill('line 1');
  await expect(page.locator('.list-footer')).toContainText('11 条');
  await openReplace(page);
  await expect(dialog(page).getByRole('combobox', { name: '替换作用范围' }).locator('option')).toHaveText(['当前筛选结果（11 条有译文）', '全部条目（50 条有译文）']);
  await dialog(page).getByRole('textbox', { name: '查找内容' }).fill('钻石');
  await dialog(page).getByRole('textbox', { name: '替换为' }).fill('金刚石');
  await expect(dialog(page).locator('.section-heading')).toContainText('11 条译文 · 11 处');
  await dialog(page).getByRole('button', { name: '替换 11 条译文', exact: true }).click();
  await search.fill('金刚石');
  await expect(page.locator('.list-footer')).toContainText('11 条');
  await expect(excerpts).toHaveText(Array.from({ length: 11 }, (_, index) => `金刚石 line ${[1, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19][index]}`));
  await search.fill('钻石');
  await expect(page.locator('.list-footer')).toContainText('39 条');
  await expect(excerpts).toHaveText([0, ...Array.from({ length: 8 }, (_, index) => index + 2), ...Array.from({ length: 30 }, (_, index) => index + 20)].map(index => `钻石 line ${index}`));
  await shot(page, info, '03-replace-scoped');
});

test('替换预览标出会产生问题的条目，撤销后检查恢复通过', async ({ page }, info) => {
  await importMod(page, { count: 'Count: %s/%s', plain: 'Count: 100%' }, { count: '数量：%s/%s', plain: '百分比 100%' });
  await openReplace(page);
  await dialog(page).getByRole('textbox', { name: '查找内容' }).fill('%s');
  await expect(dialog(page).locator('.section-heading')).toContainText('1 条译文 · 2 处');
  await expect(dialog(page).locator('.warning-box')).toContainText('1 条替换后会出现必须处理的问题');
  await expect(dialog(page).locator('tr.risky')).toHaveCount(1);
  await shot(page, info, '03-replace-risky');
  await dialog(page).getByRole('button', { name: '替换 1 条译文', exact: true }).click();
  await expect(page.locator('.issue-inline')).toHaveCount(1);
  await page.getByRole('button', { name: 'count', exact: true }).click();
  await expect(value(page)).toHaveValue('数量：/');
  await expect(page.locator('.entry-problems')).toContainText('占位符');
  await undo(page).click();
  await expect(value(page)).toHaveValue('数量：%s/%s');
  await expect(page.locator('.issue-inline')).toHaveCount(0);
  await openReplace(page);
  await dialog(page).getByRole('textbox', { name: '查找内容' }).fill('zzz');
  await expect(dialog(page)).toContainText('没有译文包含“zzz”');
  await expect(dialog(page).getByRole('button', { name: '替换译文', exact: true })).toBeDisabled();
});

test('词典与记忆搜索标明来源，可填入、插入并撤销', async ({ page }, info) => {
  await importMod(page, { one: 'Steel Ingot', two: 'Iron Ingot', three: 'Golden Apple' });
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: '词典与记忆' }).click();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入个人词典', exact: true }).click();
  await (await chooserPromise).setFiles({ name: 'personal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ by_source: { 'Steel Sword': '钢剑', 'Iron Ingot': '铁锭', 'Golden Apple': '金苹果' } })) });
  await page.getByRole('button', { name: '确认导入词典' }).click();
  await page.getByRole('button', { name: '关闭对话框' }).click();
  const search = editor(page).getByRole('textbox', { name: '查词典、记忆和术语' });
  const reference = editor(page).getByRole('region', { name: '词典与记忆' });
  const hits = editor(page).locator('.reference-hit');
  await page.getByRole('button', { name: 'three', exact: true }).click();
  await expect(value(page)).toHaveValue('金苹果');
  // 与当前译文相同的候选不再重复列出。
  await expect(reference).toContainText('没有这条原文的其他译文');
  await page.getByRole('button', { name: 'one', exact: true }).click();
  await expect(value(page)).toHaveValue('');
  await expect(reference).toContainText('没有这条原文的其他译文');
  await search.fill('steel');
  await expect(hits).toHaveCount(2);
  await expect(hits.nth(0)).toContainText('个人词典');
  await expect(hits.nth(0)).toContainText('personal.json');
  await expect(hits.nth(0)).toContainText('Steel Sword');
  await expect(hits.nth(0)).toContainText('钢剑');
  await expect(hits.nth(1)).toContainText('术语表');
  await expect(hits.nth(1)).toContainText('Flint and Steel');
  await shot(page, info, '04-reference-search');
  await hits.nth(0).getByRole('button', { name: '填入', exact: true }).click();
  await expect(value(page)).toHaveValue('钢剑');
  await expect(page.locator('.inspector .origin')).toHaveText('人工修改');
  await undo(page).click();
  await expect(value(page)).toHaveValue('');
  await expect(page.locator('.toast')).toContainText('已撤销：采用个人词典译文');
  await expect(hits).toHaveCount(2);
  await value(page).fill('一把');
  await value(page).press('End');
  await hits.nth(1).getByRole('button', { name: '插入', exact: true }).click();
  await expect(value(page)).toHaveValue('一把打火石');
  await expect(value(page)).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(value(page)).toHaveValue('一把');

  await page.getByRole('button', { name: 'two', exact: true }).click();
  await value(page).fill('记忆中的铁锭');
  await page.getByRole('button', { name: 'one', exact: true }).click();
  await search.fill('铁锭');
  await expect(hits).toHaveCount(2);
  await expect(hits.nth(0)).toContainText('铁锭');
  await expect(hits.nth(1)).toContainText('翻译记忆');
  await expect(hits.nth(1)).toContainText('人工编辑');
  await expect(hits.nth(1)).toContainText('记忆中的铁锭');
  await hits.nth(1).getByRole('button', { name: '填入', exact: true }).click();
  await expect(value(page)).toHaveValue('记忆中的铁锭');

  await page.getByRole('button', { name: 'three', exact: true }).click();
  await expect(editor(page).locator('.term-chip')).toHaveText('Apple苹果');
  await value(page).press('End');
  await editor(page).locator('.term-chip').click();
  await expect(value(page)).toHaveValue('金苹果苹果');
  await search.fill('zzz');
  await expect(reference).toContainText('没有找到包含“zzz”的词条');
  await expect(hits).toHaveCount(0);
  await shot(page, info, '05-term-insert');
});

test('快捷键：方向键切换条目、Ctrl+F、Ctrl+H，连续输入合并为一步', async ({ page }, info) => {
  await importMod(page, { one: 'First line', two: 'Second line', three: 'Third line' });
  const key = page.locator('.inspector-key');
  await expect(key).toHaveText('one');
  await page.keyboard.press('ArrowDown');
  await expect(key).toHaveText('two');
  await page.keyboard.press('ArrowUp');
  await expect(key).toHaveText('one');
  await page.keyboard.press('Control+f');
  const search = editor(page).getByRole('textbox', { name: '查找条目' });
  await expect(search).toBeFocused();
  await search.pressSequentially('three');
  await expect(key).toHaveText('three');
  await search.fill('');
  await page.keyboard.press('Control+h');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'one', exact: true }).click();
  await value(page).pressSequentially('人工校对');
  await expect(value(page)).toHaveValue('人工校对');
  await expect(page.locator('.memory-suggestion')).toContainText('人工校对');
  await page.keyboard.press('Control+z');
  await expect(value(page)).toHaveValue('');
  // 撤销后，刚输入的文字不再作为记忆提示回来。
  await expect(page.locator('.memory-suggestion')).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(value(page)).toHaveValue('人工校对');
  await page.keyboard.press('Control+z');
  await expect(value(page)).toHaveValue('');
  await page.keyboard.press('Control+Shift+z');
  await expect(value(page)).toHaveValue('人工校对');
  await expect(redo(page)).toBeDisabled();
  // 其他输入框保留浏览器自带的撤销，不消耗编辑历史。
  await editor(page).getByRole('textbox', { name: '查词典、记忆和术语' }).pressSequentially('abc');
  await page.keyboard.press('Control+z');
  await expect(value(page)).toHaveValue('人工校对');
  await expect(undo(page)).toBeEnabled();
  await undo(page).click();
  await expect(value(page)).toHaveValue('');
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(page.getByRole('button', { name: 'three', exact: true })).toBeVisible();
  await expect(undo(page)).toBeDisabled();
});

test('Shift 连选一段条目，可一步撤销', async ({ page }, info) => {
  await importMod(page, six);
  const box = (name: string) => page.getByRole('checkbox', { name: `选择 ${name}`, exact: true });
  await box('one').click();
  await expect(box('one')).not.toBeChecked();
  await box('four').click({ modifiers: ['Shift'] });
  for (const name of ['one', 'two', 'three', 'four']) await expect(box(name)).not.toBeChecked();
  for (const name of ['five', 'six']) await expect(box(name)).toBeChecked();
  await expect(page.locator('.list-footer')).toContainText('6 条 · 已选 2 条');
  await shot(page, info, '06-shift-range');
  // 连选是独立的一步：一次撤销只还原连选的 3 条，之前的单击另一步。
  await undo(page).click();
  for (const name of ['two', 'three', 'four']) await expect(box(name)).toBeChecked();
  await expect(box('one')).not.toBeChecked();
  await expect(page.locator('.list-footer')).toContainText('已选 5 条');
  await expect(page.locator('.toast')).toContainText('已撤销：连选取消（3 条）');
  await undo(page).click();
  await expect(box('one')).toBeChecked();
  await expect(page.locator('.list-footer')).toContainText('已选 6 条');
});

test('手机与暗色主题：工具栏、词典搜索和替换窗口不横向溢出', async ({ page }, info) => {
  await importMod(page, six, { one: '一', two: '二' });
  await page.getByRole('button', { name: 'two', exact: true }).click();
  await value(page).fill('二号记忆');
  await page.getByRole('button', { name: 'one', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '切换到暗色主题' }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await editor(page).getByRole('textbox', { name: '查词典、记忆和术语' }).fill('二号');
    await expect(editor(page).locator('.reference-hit')).toHaveCount(1);
    await editor(page).scrollIntoViewIfNeeded();
    await shot(page, info, `07-editor-mobile-${theme}`);
    await openReplace(page);
    await dialog(page).getByRole('textbox', { name: '查找内容' }).fill('一');
    await expect(dialog(page).locator('.section-heading')).toContainText('1 条译文 · 1 处');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await dialog(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await shot(page, info, `08-replace-mobile-${theme}`);
    await dialog(page).getByRole('button', { name: '取消', exact: true }).click();
  }
  await page.setViewportSize({ width: 768, height: 1000 });
  await openReplace(page);
  await dialog(page).getByRole('textbox', { name: '查找内容' }).fill('二');
  await expect(dialog(page).locator('.section-heading')).toContainText('1 条译文 · 1 处');
  expect(await dialog(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot(page, info, '09-replace-tablet-dark');
});
