import { test, expect, type Page, type Request, type Route } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';

async function mod(page: Page) {
  const zip = new JSZip(); zip.file('assets/example/lang/en_us.json', JSON.stringify({ one: 'First sentence', two: 'Second sentence', three: 'Third sentence' }));
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles({ name: 'network.jar', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.goto('/');
});

test('本地服务无法访问时暂停队列并保留后续条目', async ({ page }, info) => {
  await mod(page);
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: '翻译服务', exact: true }).click();
  await page.getByRole('button', { name: /^Ollama/ }).click();
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('installed-model');
  await page.getByRole('spinbutton', { name: /同时请求数/ }).fill('1');
  await page.getByRole('button', { name: '保存服务设置' }).click();
  let requests = 0;
  await page.route('**/chat/completions', route => { requests++; return route.abort('connectionrefused'); });
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并开始翻译' }).click();
  await expect(page.locator('.task-progress')).toContainText('已暂停');
  expect(requests).toBe(1);
  await expect(page.getByRole('button', { name: '继续', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('local-network-paused.png'), fullPage: true });
});

test('并发网络失败会暂停、取消其他在途请求并停止发送后续项', async ({ page }, info) => {
  await mod(page);
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('button', { name: '翻译服务', exact: true }).click();
  await page.getByRole('button', { name: /^Ollama/ }).click();
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('installed-model');
  await page.getByRole('spinbutton', { name: /同时请求数/ }).fill('2');
  await page.getByRole('button', { name: '保存服务设置' }).click();
  await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2030-01-01T00:00:01Z'));
  const requests: Route[] = [];
  const aborted = new Set<Request>();
  page.on('requestfailed', request => aborted.add(request));
  await page.route('**/chat/completions', route => { requests.push(route); });
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并开始翻译' }).click();
  await expect.poll(() => requests.length).toBe(2);
  await requests[0].abort('connectionrefused');
  await expect(page.locator('.task-progress')).toContainText('已暂停');
  await expect.poll(() => aborted.has(requests[1].request())).toBe(true);
  const item = JSON.parse(requests[1].request().postDataJSON().messages[1].content);
  await requests[1].fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ id: item.id, translation: '不应采用的迟到译文' }) } }] }) }).catch(() => {});
  await page.clock.runFor(20000);
  expect(requests).toHaveLength(2);
  await expect(page.getByRole('button', { name: '继续', exact: true })).toBeEnabled();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '备份任务', exact: true }).click();
  const file = await pending;
  const location = info.outputPath('concurrent-network-paused.json');
  await file.saveAs(location);
  const entries = JSON.parse(await readFile(location, 'utf8')).entries as { status: string; machine?: string; error?: string }[];
  expect(entries).toHaveLength(3);
  expect(entries.filter(entry => entry.status === 'error')).toHaveLength(1);
  expect(entries.filter(entry => entry.status === 'pending' && !entry.error)).toHaveLength(2);
  expect(entries.every(entry => !entry.machine && entry.status !== 'running')).toBe(true);
  await page.screenshot({ path: info.outputPath('concurrent-network-paused.png'), fullPage: true });
});

test('试译遇到限流后停止发送并保留先前成功结果', async ({ page }, info) => {
  await mod(page);
  let requests = 0;
  await page.route('**/chat/completions', route => {
    requests++;
    return requests === 1 ? route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '首条译文' } }] }) }) : route.fulfill({ status: 429, body: '' });
  });
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并试译 3 条' }).click();
  await expect(page.getByRole('button', { name: '仅采用试译结果' })).toBeEnabled();
  await expect(page.locator('.trial-results')).toContainText('429');
  await expect(page.getByRole('dialog')).toContainText('还有 1 条未发送');
  expect(requests).toBe(2);
  await page.screenshot({ path: info.outputPath('trial-rate-limit-stopped.png'), fullPage: true });
  await page.getByRole('button', { name: '仅采用试译结果' }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('首条译文');
  await page.getByRole('button', { name: 'two', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('');
});
