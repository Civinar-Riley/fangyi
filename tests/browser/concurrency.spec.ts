import { test, expect, type Page, type Request, type Route, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';

type Item = { id: string; namespace: string; key: string; sourceLocale: string; source: string };
type SavedEntry = { id: string; namespace: string; key: string; machine?: string; manual?: string; status: string; error?: string };
type Pending = { route: Route; input: Item | Item[] | string; answered: boolean };

async function mod(page: Page, count: number, namespaces = ['example']) {
  const zip = new JSZip();
  for (const namespace of namespaces) {
    zip.file(`assets/${namespace}/lang/en_us.json`, JSON.stringify(Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`line${i}`, `Example sentence ${i}`]),
    )));
  }
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles({
    name: 'concurrency.jar', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  await expect(page.getByRole('region', { name: '对照编辑器' })).toBeVisible();
}

async function settings(page: Page) {
  const mobile = (page.viewportSize()?.width ?? 1440) <= 768;
  await page.getByRole('navigation', { name: mobile ? '手机功能入口' : '主要功能' })
    .getByRole('button', { name: '翻译服务', exact: true }).click();
}

async function configure(page: Page, concurrency: number, batchSize = 1) {
  await settings(page);
  await page.getByRole('button', { name: /^自定义兼容接口/ }).click();
  await page.getByRole('textbox', { name: /^接口地址/ }).fill('https://translate.example.test/v1');
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('browser-test-model');
  await page.getByRole('spinbutton', { name: /同时请求数/ }).fill(String(concurrency));
  if (batchSize > 1) {
    await page.getByRole('checkbox', { name: /一次请求翻译多条/ }).check();
    await page.getByRole('spinbutton', { name: /每批短句条数/ }).fill(String(batchSize));
  }
  await page.getByRole('button', { name: '保存服务设置' }).click();
}

async function start(page: Page) {
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并开始翻译' }).click();
}

async function clock(page: Page) {
  await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2030-01-01T00:00:01Z'));
}

function translated(item: Pick<Item, 'namespace' | 'key'>) {
  return `${item.namespace === 'other' ? '另一空间' : '示例空间'}译文${item.key.replace('line', '')}`;
}

function result(input: Pending['input']) {
  if (typeof input === 'string') return '单条中文';
  const row = (item: Item) => ({ id: item.id, translation: translated(item) });
  return JSON.stringify(Array.isArray(input) ? input.map(row) : row(input));
}

async function intercept(page: Page) {
  const requests: Pending[] = [];
  const aborted = new Set<Request>();
  let maximumHeld = 0;
  page.on('requestfailed', request => aborted.add(request));
  await page.route('**/chat/completions', route => {
    const body = route.request().postDataJSON();
    const input = body.messages.length === 1 ? body.messages[0].content as string : JSON.parse(body.messages[1].content) as Item | Item[];
    requests.push({ route, input, answered: false });
    maximumHeld = Math.max(maximumHeld, requests.filter(request => !request.answered && !aborted.has(request.route.request())).length);
  });
  async function reply(request: Pending, content = result(request.input), status = 200) {
    request.answered = true;
    await request.route.fulfill({ status, contentType: 'application/json', body: status === 200
      ? JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }) : '' }).catch(() => {});
  }
  return { requests, aborted, reply, maximumHeld: () => maximumHeld };
}

async function backup(page: Page, info: TestInfo, name = 'entries.json'): Promise<SavedEntry[]> {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '备份任务', exact: true }).click();
  const file = await pending;
  const location = info.outputPath(name);
  await file.saveAs(location);
  return JSON.parse(await readFile(location, 'utf8')).entries;
}

function expectSuccessful(entries: SavedEntry[]) {
  for (const entry of entries) {
    expect(entry.machine, `${entry.namespace}/${entry.key}`).toBe(translated(entry));
    expect(entry.status).toBe('done');
    expect(entry.error).toBeUndefined();
  }
}

test.beforeEach(async ({ page }) => {
  // 静态页面留在本机；翻译请求必须由各用例的后注册路由接住。
  await page.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort());
  await page.goto('/');
});

test('并发和批量设置保存恢复，Index 禁用批量且只发送单文本', async ({ page }, info) => {
  await settings(page);
  const concurrency = page.getByRole('spinbutton', { name: /同时请求数/ });
  const batching = page.getByRole('checkbox', { name: /一次请求翻译多条/ });
  await expect(concurrency).toHaveValue('3');
  await expect(concurrency).toHaveAttribute('min', '1');
  await expect(concurrency).toHaveAttribute('max', '8');
  await expect(batching).not.toBeChecked();
  await expect(batching).toBeDisabled();
  await page.getByRole('button', { name: /^自定义兼容接口/ }).click();
  await expect(batching).not.toBeChecked();
  await batching.check();
  const size = page.getByRole('spinbutton', { name: /每批短句条数/ });
  await expect(size).toHaveAttribute('min', '20');
  await expect(size).toHaveAttribute('max', '50');
  await concurrency.fill('8');
  await size.fill('50');
  await page.getByRole('textbox', { name: /^接口地址/ }).fill('https://translate.example.test/v1');
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('browser-test-model');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(concurrency).toBeVisible();
    await expect(size).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`settings-${width}.png`), fullPage: true });
  }
  await page.getByRole('button', { name: '保存服务设置' }).click();
  await page.reload();
  await settings(page);
  await expect(concurrency).toHaveValue('8');
  await expect(batching).toBeChecked();
  await expect(size).toHaveValue('50');
  await batching.uncheck();
  await page.getByRole('button', { name: '保存服务设置' }).click();
  await page.reload();
  await settings(page);
  await expect(batching).not.toBeChecked();
  await batching.check();
  await size.fill('20');
  await page.getByRole('button', { name: /^Index/ }).click();
  await expect(batching).toBeDisabled();
  await expect(batching).not.toBeChecked();
  await page.getByRole('button', { name: '保存服务设置' }).click();
  await mod(page, 2);
  const network = await intercept(page);
  await start(page);
  await expect.poll(() => network.requests.length).toBe(2);
  for (const request of network.requests) {
    const body = request.route.request().postDataJSON();
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].role).toBe('user');
    expect(body.messages[0].content).toContain('【源文】');
    await network.reply(request);
  }
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  expect((await backup(page, info)).map(entry => entry.machine)).toEqual(['单条中文', '单条中文']);
});

test('并发 4 同时启动四个挂起请求，释放一个只补一个且不超上限', async ({ page }, info) => {
  await mod(page, 7);
  await configure(page, 4);
  await clock(page);
  const network = await intercept(page);
  await start(page);
  await expect.poll(() => network.requests.length).toBe(4);
  await page.clock.runFor(1000);
  expect(network.requests).toHaveLength(4);
  expect(new Set(network.requests.map(request => (request.input as Item).id)).size).toBe(4);
  await network.reply(network.requests[0]);
  await expect.poll(() => network.requests.length).toBe(5);
  await page.clock.runFor(1000);
  expect(network.requests).toHaveLength(5);
  for (let i = 1; i < 7; i++) {
    await expect.poll(() => network.requests.length).toBeGreaterThan(i);
    expect(Array.isArray(network.requests[i].input)).toBe(false);
    await network.reply(network.requests[i]);
  }
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  expect(network.maximumHeld()).toBe(4);
  expect(network.requests).toHaveLength(7);
  expectSuccessful(await backup(page, info));
});

test('429 取消其他在途请求，等待 15 秒后自动恢复且不记失败', async ({ page }, info) => {
  await mod(page, 6);
  await configure(page, 3);
  await clock(page);
  const network = await intercept(page);
  await start(page);
  await expect.poll(() => network.requests.length).toBe(3);
  const initial = [...network.requests];
  await network.reply(initial[0], '', 429);
  await expect(page.locator('.task-progress')).toContainText('等待');
  await expect(page.locator('.task-progress')).toContainText('自动继续');
  await expect.poll(() => initial.slice(1).every(request => network.aborted.has(request.route.request()))).toBe(true);
  // 先结清被取消的路由，迟到的成功响应也不能写入，再快进页面时钟。
  for (const request of initial.slice(1)) await network.reply(request, JSON.stringify({ id: (request.input as Item).id, translation: '冷却前迟到结果' }));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.locator('.translation-service small')).toContainText(/限流.*\d+\s*秒/);
    await expect(page.getByRole('button', { name: '暂停', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '取消剩余', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`cooldown-${width}.png`), fullPage: true });
  }
  const waiting = await backup(page, info, 'cooldown-entries.json');
  expect(waiting.every(entry => !entry.machine && !entry.error && entry.status !== 'error' && entry.status !== 'running')).toBe(true);
  await page.clock.runFor(14000);
  expect(network.requests).toHaveLength(3);
  await page.clock.runFor(1000);
  await expect.poll(() => network.requests.length).toBe(6);
  for (let i = 3; i < 9; i++) {
    await expect.poll(() => network.requests.length).toBeGreaterThan(i);
    await network.reply(network.requests[i]);
  }
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  expect(network.requests).toHaveLength(9);
  await expect(page.getByRole('button', { name: '重试失败项' })).toBeDisabled();
  expectSuccessful(await backup(page, info, 'auto-resumed-entries.json'));
});

for (const action of ['暂停后等待', '暂停后提前继续', '取消剩余'] as const) {
  test(`冷却期间${action}不会提前或私自重启`, async ({ page }, info) => {
    await mod(page, 3);
    await configure(page, 2);
    await clock(page);
    const network = await intercept(page);
    await start(page);
    await expect.poll(() => network.requests.length).toBe(2);
    await network.reply(network.requests[0], '', 429);
    await expect(page.locator('.task-progress')).toContainText('自动继续');
    await expect.poll(() => network.aborted.has(network.requests[1].route.request())).toBe(true);
    await network.reply(network.requests[1]);
    if (action === '取消剩余') {
      await page.getByRole('button', { name: '取消剩余', exact: true }).click();
      await expect(page.getByText('已取消剩余任务，成功结果与人工修改已保留。', { exact: true })).toBeVisible();
    } else {
      await page.getByRole('button', { name: '暂停', exact: true }).click();
      await expect(page.locator('.task-progress')).toContainText('已暂停');
      if (action === '暂停后提前继续') {
        await page.clock.runFor(5000);
        await page.getByRole('button', { name: '继续', exact: true }).click();
        await expect(page.locator('.task-progress')).toContainText('自动继续');
        await page.clock.runFor(9000);
        expect(network.requests).toHaveLength(2);
        await page.clock.runFor(1000);
      }
    }
    if (action !== '暂停后提前继续') {
      await page.clock.runFor(20000);
      expect(network.requests).toHaveLength(2);
      if (action === '暂停后等待') {
        await expect(page.getByRole('button', { name: '继续', exact: true })).toBeVisible();
        await page.getByRole('button', { name: '继续', exact: true }).click();
      } else {
        const entries = await backup(page, info);
        expect(entries.every(entry => !entry.machine && !entry.error && entry.status !== 'running')).toBe(true);
        return;
      }
    }
    await expect.poll(() => network.requests.length).toBe(4);
    for (let i = 2; i < 5; i++) {
      await expect.poll(() => network.requests.length).toBeGreaterThan(i);
      await network.reply(network.requests[i]);
    }
    await expect(page.locator('.task-progress')).toContainText('本轮结束');
    expect(network.requests).toHaveLength(5);
    expectSuccessful(await backup(page, info));
  });
}

test('试译即使配置并发 8 和批量 20，仍逐条串行且最多 5 条', async ({ page }, info) => {
  await mod(page, 6);
  await configure(page, 8, 20);
  await clock(page);
  const network = await intercept(page);
  await page.getByRole('button', { name: '补译选中的缺项' }).click();
  await page.getByRole('button', { name: '同意发送并试译 5 条' }).click();
  for (let i = 0; i < 5; i++) {
    await expect.poll(() => network.requests.length).toBe(i + 1);
    await page.clock.runFor(1000);
    expect(network.requests).toHaveLength(i + 1);
    expect(Array.isArray(network.requests[i].input)).toBe(false);
    await network.reply(network.requests[i]);
  }
  await expect(page.getByText('5 条通过检查，0 条失败。', { exact: false })).toBeVisible();
  expect(network.maximumHeld()).toBe(1);
  expect(network.requests).toHaveLength(5);
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('');
  await page.getByRole('button', { name: '仅采用试译结果' }).click();
  const entries = await backup(page, info);
  expectSuccessful(entries.slice(0, 5));
  expect(entries[5].machine).toBeUndefined();
});

test('批量逆序 ID 对应各命名空间的同名键，期间人工修改不被覆盖', async ({ page }, info) => {
  await mod(page, 10, ['example', 'other']);
  await configure(page, 3, 20);
  const network = await intercept(page);
  await start(page);
  await expect.poll(() => network.requests.length).toBe(1);
  const request = network.requests[0];
  expect(Array.isArray(request.input)).toBe(true);
  const items = request.input as Item[];
  expect(items).toHaveLength(20);
  for (const item of items) {
    expect(item).toMatchObject({ id: expect.any(String), namespace: expect.any(String), key: expect.any(String), sourceLocale: 'en_us', source: expect.any(String) });
  }
  expect(new Set(items.map(item => item.id)).size).toBe(20);
  await page.getByRole('textbox', { name: '中文译文 zh_cn' }).fill('人工保留');
  await network.reply(request, JSON.stringify([...items].reverse().map(item => ({ id: item.id, translation: translated(item) }))));
  await expect(page.locator('.task-progress')).toContainText('本轮结束');
  await expect(page.getByRole('textbox', { name: '中文译文 zh_cn' })).toHaveValue('人工保留');
  const entries = await backup(page, info);
  expect(entries).toHaveLength(20);
  const edited = entries.find(entry => entry.manual === '人工保留');
  expect(edited).toBeDefined();
  expect(edited!.machine).toBeUndefined();
  expectSuccessful(entries.filter(entry => entry.id !== edited!.id));
  expect(network.requests).toHaveLength(1);
});

for (const invalid of ['缺失 ID', '重复 ID'] as const) {
  test(`批量${invalid}整批丢弃，当前批及本轮后续批都降为单条`, async ({ page }, info) => {
    await mod(page, 41);
    await configure(page, 1, 20);
    const network = await intercept(page);
    await start(page);
    await expect.poll(() => network.requests.length).toBe(1);
    const items = network.requests[0].input as Item[];
    expect(Array.isArray(items)).toBe(true);
    expect(items).toHaveLength(20);
    const malformed = items.map(item => ({ id: item.id, translation: '不可采用的整批译文' }));
    if (invalid === '缺失 ID') malformed.pop();
    else malformed[malformed.length - 1].id = malformed[0].id;
    await network.reply(network.requests[0], JSON.stringify(malformed));
    await expect.poll(() => network.requests.length).toBe(2);
    await expect(page.getByText('服务返回的批量格式无法对应条目，本轮已改为逐条翻译。', { exact: true })).toBeVisible();
    const discarded = await backup(page, info, 'discarded-batch.json');
    expect(discarded).toHaveLength(41);
    expect(discarded.every(entry => !entry.machine && !entry.error)).toBe(true);
    const singleIds: string[] = [];
    for (let i = 1; i <= 41; i++) {
      await expect.poll(() => network.requests.length).toBe(i + 1);
      const request = network.requests[i];
      expect(Array.isArray(request.input)).toBe(false);
      expect(request.input).toMatchObject({ id: expect.any(String), sourceLocale: 'en_us' });
      singleIds.push((request.input as Item).id);
      await network.reply(request);
    }
    await expect(page.locator('.task-progress')).toContainText('本轮结束');
    expect(new Set(singleIds).size).toBe(41);
    expect(network.requests).toHaveLength(42);
    expectSuccessful(await backup(page, info, 'fallback-complete.json'));
  });
}

test('取消所有批量在途请求保留已完成批，迟到响应不写入', async ({ page }, info) => {
  await mod(page, 80);
  await configure(page, 3, 20);
  await clock(page);
  const network = await intercept(page);
  await start(page);
  await expect.poll(() => network.requests.length).toBe(3);
  for (const request of network.requests) expect(request.input).toHaveLength(20);
  const completed = new Set((network.requests[0].input as Item[]).map(item => item.id));
  await network.reply(network.requests[0]);
  await expect.poll(() => network.requests.length).toBe(4);
  const inflight = network.requests.slice(1);
  await page.getByRole('button', { name: '取消剩余', exact: true }).click();
  await expect.poll(() => inflight.every(request => network.aborted.has(request.route.request()))).toBe(true);
  for (const request of inflight) await network.reply(request);
  await page.clock.runFor(20000);
  expect(network.requests).toHaveLength(4);
  const entries = await backup(page, info);
  expect(entries).toHaveLength(80);
  expectSuccessful(entries.filter(entry => completed.has(entry.id)));
  const remaining = entries.filter(entry => !completed.has(entry.id));
  expect(remaining).toHaveLength(60);
  expect(remaining.every(entry => !entry.machine && !entry.error && entry.status !== 'running')).toBe(true);
});
