import { test, expect, type Page, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}

async function checkColors(page: Page) {
  const contrast = await page.evaluate(() => {
    const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
    const luminance = (value: string) => rgb(value).map(channel => {
      const n = channel / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, n, index) => sum + n * [0.2126, 0.7152, 0.0722][index], 0);
    return [...document.querySelectorAll('body *')].filter(node => {
      const element = node as HTMLElement;
      return element.getClientRects().length && [...element.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) && !element.closest('button:disabled, input:disabled, select:disabled, .minecraft-preview');
    }).map(node => {
      const element = node as HTMLElement;
      const style = getComputedStyle(element);
      let ancestor: HTMLElement | null = element;
      while (ancestor && getComputedStyle(ancestor).backgroundColor === 'rgba(0, 0, 0, 0)') ancestor = ancestor.parentElement;
      const bg = ancestor ? getComputedStyle(ancestor).backgroundColor : getComputedStyle(document.body).backgroundColor;
      const fgLum = luminance(style.color);
      const bgLum = luminance(bg);
      const ratio = (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
      const large = parseFloat(style.fontSize) >= 24 || parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700;
      return { text: element.textContent?.trim().slice(0, 50), ratio, minimum: large ? 3 : 4.5 };
    }).filter(item => item.ratio < item.minimum);
  });
  expect(contrast, '可见文字应能在当前主题背景上读清').toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('亮暗主题可手动切换，刷新后保留选择，手机入口保持可用', async ({ page }, info) => {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await checkColors(page);
  await capture(page, info, 'light-desktop');
  await page.getByRole('button', { name: '切换到暗色主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(34, 38, 44)');
  await checkColors(page);
  await capture(page, info, 'dark-desktop');
  await page.reload();
  await expect(page.getByRole('button', { name: '切换到亮色主题' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await capture(page, info, 'dark-restored');
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ['dark', 'light']) {
      if (theme === 'light') await page.getByRole('button', { name: '切换到亮色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const toggle = page.getByRole('button', { name: theme === 'light' ? '切换到暗色主题' : '切换到亮色主题' });
      await expect(toggle).toBeVisible();
      await expect(page.getByRole('button', { name: '打开使用指南', exact: true })).toBeVisible();
      const repo = page.getByRole('link', { name: '打开 GitHub 仓库（新标签页）', exact: true });
      await expect(repo).toBeVisible();
      await expect(repo).toHaveAttribute('href', 'https://github.com/Civinar-Riley/fangyi');
      await expect(repo).toHaveAttribute('target', '_blank');
      await expect(repo).toHaveAttribute('rel', 'noopener noreferrer');
      const repoBox = await repo.boundingBox();
      expect(repoBox!.width).toBeGreaterThanOrEqual(32);
      expect(repoBox!.height).toBeGreaterThanOrEqual(32);
      expect(repoBox!.x).toBeGreaterThanOrEqual(0);
      expect(repoBox!.x + repoBox!.width).toBeLessThanOrEqual(width);
      await checkColors(page);
      const box = await toggle.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(32);
      expect(box!.height).toBeGreaterThanOrEqual(32);
      await capture(page, info, `${theme}-${width}`);
    }
    await page.getByRole('button', { name: '切换到暗色主题' }).click();
  }
  await page.getByRole('button', { name: '切换到亮色主题' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await capture(page, info, 'light-restored');
});

test('两套主题覆盖弹窗、编辑器和导出，切换不影响人工译文', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '切换到暗色主题' }).click();
    for (const name of ['翻译服务', '术语表', '打开使用指南']) {
      await page.getByRole('button', { name, exact: name !== '术语表' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(45, 50, 57)' : 'rgb(227, 224, 211)');
      await checkColors(page);
      await capture(page, info, `${theme}-${name}`);
      await page.getByRole('button', { name: '关闭对话框' }).click();
    }
  }
  const zip = new JSZip();
  zip.file('assets/example/lang/en_us.json', JSON.stringify({ one: 'First line', two: 'Second line' }));
  await page.getByLabel('上传模组 JAR', { exact: true }).setInputFiles({ name: 'example.jar', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  const value = page.getByRole('textbox', { name: '中文译文 zh_cn' });
  await expect(value).toBeVisible();
  await value.fill('第一行');
  const repoUrl = 'https://github.com/Civinar-Riley/fangyi';
  await page.context().route(repoUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>GitHub link test</title>' }));
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: '打开 GitHub 仓库（新标签页）', exact: true }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(repoUrl);
  await popup.close();
  await expect(value).toHaveValue('第一行');
  await page.context().unroute(repoUrl);
  await expect(value).toHaveCSS('background-color', 'rgb(45, 50, 57)');
  await checkColors(page);
  await capture(page, info, 'dark-editor');
  await page.getByRole('button', { name: '切换到亮色主题' }).click();
  await expect(value).toHaveValue('第一行');
  await checkColors(page);
  await capture(page, info, 'light-editor');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '切换到暗色主题' }).click();
    await page.getByRole('button', { name: '导出汉化文件', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await checkColors(page);
    await capture(page, info, `${theme}-export`);
    await page.getByRole('button', { name: '关闭对话框' }).click();
  }
  expect(errors).toEqual([]);
});
