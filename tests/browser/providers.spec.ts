import { test, expect, type Page, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = []; errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.goto('/');
});
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });
async function shot(page: Page, info: TestInfo, name: string) { await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true }); }
async function settings(page: Page) {
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: '翻译服务', exact: true }).click();
}
async function mod(page: Page, count = 6) {
  const zip = new JSZip();
  zip.file('assets/example/lang/en_us.json', JSON.stringify(Object.fromEntries(Array.from({ length: count }, (_, i) => [`line${i}`, `Example sentence ${i}`]))));
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles({ name: 'example.jar', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
}
function completion(content: string) { return { choices: [{ finish_reason: 'stop', message: { content } }] }; }

test('服务预设切换清密钥、保存恢复与本地模型提示', async ({ page }, info) => {
  await settings(page);
  await page.getByRole('button', { name: /^DeepSeek/ }).click();
  await page.getByRole('textbox', { name: /^API 密钥/ }).fill('test-only-secret');
  await page.getByRole('checkbox', { name: '记住密钥，仅保存在当前浏览器' }).check();
  await page.getByRole('button', { name: /^OpenAI / }).click();
  await expect(page.getByRole('textbox', { name: /^API 密钥/ })).toHaveValue('');
  await expect(page.getByRole('checkbox', { name: '记住密钥，仅保存在当前浏览器' })).not.toBeChecked();
  await page.getByRole('button', { name: /^Ollama/ }).click();
  await expect(page.getByRole('textbox', { name: /^接口地址/ })).toHaveValue('http://localhost:11434/v1');
  await expect(page.getByRole('dialog')).toContainText('OLLAMA_ORIGINS');
  await shot(page, info, 'local-provider');
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('my-installed-model');
  await page.getByRole('button', { name: '保存服务设置' }).click();
  await page.reload(); await settings(page);
  await expect(page.getByRole('button', { name: /^Ollama/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('textbox', { name: '模型名称', exact: true })).toHaveValue('my-installed-model');
  await shot(page, info, 'local-provider-restored');
});

test('接口预检只发短句、认证错误、成功及编辑后清除结果', async ({ page }, info) => {
  await mod(page, 1); await settings(page);
  const requests: unknown[] = [];
  await page.route('**/chat/completions', route => { requests.push(route.request().postDataJSON()); return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' }); });
  await page.getByRole('button', { name: '测试接口', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('认证');
  expect(JSON.stringify(requests)).not.toContain('Example sentence');
  await shot(page, info, 'probe-auth-error');
  await page.route('**/chat/completions', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(completion('你好')) }));
  await page.getByRole('button', { name: '测试接口', exact: true }).click();
  await expect(page.locator('.provider-probe [role="status"]')).toBeVisible();
  await shot(page, info, 'probe-success');
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('changed-model');
  await expect(page.locator('.provider-probe [role="status"]')).toHaveCount(0);
});

test('试译预览不写入、只采用成功结果并继续剩余条目', async ({ page }, info) => {
  await mod(page);
  let count = 0;
  await page.route('**/chat/completions', route => { count++; return route.fulfill({ contentType: 'application/json', body: JSON.stringify(completion(`测试译文${count}`)) }); });
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await expect(page.getByRole('region', { name: '翻译用量粗估' })).toContainText('6 条');
  await shot(page, info, 'estimate');
  await page.getByRole('button', { name: '同意发送并试译 5 条' }).click();
  await expect(page.getByText('5 条通过检查，0 条失败。', { exact: false })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('');
  expect(count).toBe(5);
  await shot(page, info, 'trial-preview');
  await page.getByRole('button', { name: '采用并继续翻译 1 条' }).click();
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  expect(count).toBe(6);
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('测试译文1');
  await page.getByRole('button', { name: 'line5', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('测试译文6');
  await shot(page, info, 'trial-applied-and-continued');
});

test('失败试译可复核、仅采用成功项与放弃不写入', async ({ page }, info) => {
  await mod(page, 2);
  let count = 0;
  await page.route('**/chat/completions', route => { count++; return count === 1 ? route.fulfill({ status: 503, body: '' }) : route.fulfill({ contentType: 'application/json', body: JSON.stringify(completion('可用译文')) }); });
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并试译 2 条' }).click();
  await expect(page.getByText('1 条通过检查，1 条失败。', { exact: false })).toBeVisible();
  await expect(page.locator('.trial-results')).toContainText('503');
  await shot(page, info, 'partial-trial');
  await page.getByRole('button', { name: '放弃试译并关闭' }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('');
  await page.getByRole('button', { name: 'line1', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('');
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并试译 2 条' }).click();
  await expect(page.getByText('2 条通过检查，0 条失败。', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '仅采用试译结果' }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('可用译文');
  await shot(page, info, 'trial-only-applied');
});

test('关闭进行中的试译会取消请求且不写入', async ({ page }, info) => {
  await mod(page, 1);
  let requested = false;
  let release: (() => void) | undefined;
  await page.route('**/chat/completions', async route => {
    requested = true;
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(completion('迟到译文')) }).catch(() => {});
  });
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并试译 1 条' }).click();
  await expect.poll(() => requested).toBe(true);
  await shot(page, info, 'trial-pending');
  await page.getByRole('button', { name: '关闭对话框' }).click();
  release?.();
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('人工保留');
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('人工保留');
  await shot(page, info, 'trial-cancelled-manual');
});

test('手机亮暗主题的服务卡片和试译预览可操作', async ({ page }, info) => {
  await mod(page, 1);
  await page.route('**/chat/completions', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(completion('手机预览译文')) }));
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '切换到暗色主题' }).click();
    await page.getByRole('navigation', { name: '手机功能入口' }).getByRole('button', { name: '翻译服务', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Gemini/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(page, info, `service-mobile-${theme}`);
    await page.getByRole('button', { name: '关闭对话框' }).click();
    await page.getByRole('button', { name: '补译选中的缺项' }).click();
    await page.getByRole('button', { name: '同意发送并试译 1 条' }).click();
    await expect(page.getByRole('button', { name: '仅采用试译结果' })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(page, info, `trial-mobile-${theme}`);
    await page.getByRole('button', { name: '放弃试译并关闭' }).click();
  }
});
