import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

for (const locale of ['en', 'vi']) for (const width of [390, 768, 1440]) {
  test(`${locale} ${width} login and editor keyboard + axe`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/${locale}/login`);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link').first()).toBeFocused();
    const loginAudit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(loginAudit.violations).toEqual([]);
    await page.getByRole('button', { name: locale === 'en' ? 'Toggle theme' : 'Đổi giao diện' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const darkAudit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(darkAudit.violations).toEqual([]);
    await page.getByRole('textbox', { name: 'Email' }).fill('test@example.test');
    await page.getByLabel(locale === 'en' ? 'Password' : 'Mật khẩu').fill('test-password');
    await page.getByRole('button', { name: locale === 'en' ? 'Sign in' : 'Đăng nhập' }).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/pages$`));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await page.getByRole('link', { name: 'home' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(locale === 'en' ? 'Page builder' : 'Trình dựng trang');
    await expect(page.getByRole('button', { name: 'Example page' })).toBeVisible();
    const editorAudit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(editorAudit.violations).toEqual([]);
    const block = page.getByRole('button', { name: 'Example page' });
    for (let attempt = 0; attempt < 20 && !(await block.evaluate(element => element === document.activeElement)); attempt++) await page.keyboard.press('Tab');
    await expect(block).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(block).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: locale === 'en' ? 'Publish' : 'Xuất bản' }).click();
    await expect(page.getByRole('status')).toHaveText(locale === 'en'
      ? 'Save both English and Vietnamese SEO titles before publishing.'
      : 'Lưu tiêu đề SEO tiếng Anh và tiếng Việt trước khi xuất bản.');
    await page.getByRole('textbox', { name: locale === 'en' ? 'English SEO title' : 'Tiêu đề SEO tiếng Anh' }).fill('English title');
    await page.getByRole('textbox', { name: locale === 'en' ? 'Vietnamese SEO title' : 'Tiêu đề SEO tiếng Việt' }).fill('Tiêu đề Việt');
    await page.getByRole('button', { name: locale === 'en' ? 'Save SEO titles' : 'Lưu tiêu đề SEO' }).click();
    await expect(page.getByRole('status')).toHaveText(locale === 'en' ? 'SEO titles saved.' : 'Đã lưu tiêu đề SEO.');
    await expect(page.getByText(/Revision: 2|Phiên bản: 2/)).toBeVisible();
    await page.getByRole('textbox', { name: locale === 'en' ? /Selected block: Title/ : /Khối đã chọn: Tiêu đề/ }).fill('Updated heading');
    await page.getByRole('button', { name: locale === 'en' ? 'Add Prose' : 'Thêm Văn bản' }).click();
    await expect(page.getByRole('button', { name: 'New paragraph' })).toBeVisible();
    await page.getByRole('button', { name: locale === 'en' ? 'Save draft' : 'Lưu bản nháp' }).click();
    await expect(page.getByRole('status')).toHaveText(locale === 'en' ? 'Draft saved.' : 'Đã lưu bản nháp.');
    await expect(page.getByText(/Revision: 3|Phiên bản: 3/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Updated heading' })).toBeVisible();
    await page.getByRole('button', { name: locale === 'en' ? 'Publish' : 'Xuất bản' }).click();
    await expect(page.getByRole('status')).toHaveText(locale === 'en' ? 'Published.' : 'Đã xuất bản.');
    await expect(page.getByText(/Revision: 4|Phiên bản: 4/)).toBeVisible();
  });
}

test('legacy Page cannot silently replace its blocks with a starter tree', async ({ page }) => {
  await page.goto('/en/login');
  await page.getByRole('textbox', { name: 'Email' }).fill('test@example.test');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/en\/pages$/);
  await page.goto('/en/pages/legacy');
  await expect(page.getByRole('alert').filter({ hasText: 'This page uses legacy blocks' })).toContainText('preserves its content');
  await expect(page.getByRole('button', { name: 'Save draft' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'English SEO title' })).toHaveCount(0);
  await expect(page.getByText('New page')).toHaveCount(0);
});

test('draft save holds edits until CAS acknowledgement', async ({ page }) => {
  await page.goto('/en/login');
  await page.getByRole('textbox', { name: 'Email' }).fill('test@example.test');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/en\/pages$/);
  await page.goto('/en/pages/home');
  const editor = page.getByRole('textbox', { name: 'Selected block: Title' });
  await expect(editor).toBeVisible();
  await page.getByRole('textbox', { name: 'English SEO title' }).fill('English title');
  await page.getByRole('textbox', { name: 'Vietnamese SEO title' }).fill('Tiêu đề Việt');
  await page.getByRole('button', { name: 'Save SEO titles' }).click();
  await expect(page.getByRole('status')).toHaveText('SEO titles saved.');
  await editor.fill('Edited while safe');

  let releaseSave!: () => void;
  const held = new Promise<void>(resolve => { releaseSave = resolve; });
  let entered!: () => void;
  const intercepted = new Promise<void>(resolve => { entered = resolve; });
  await page.route('**/api/cms/admin/pages/home/draft', async route => {
    entered();
    await held;
    await route.continue();
  });
  await page.getByRole('button', { name: 'Save draft' }).click();
  await intercepted;
  await expect(editor).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Reload' })).toBeDisabled();
  releaseSave();
  await expect(page.getByRole('status')).toHaveText('Draft saved.');
  await expect(page.getByRole('button', { name: 'Edited while safe' })).toBeVisible();
});

test('denied cross-origin mutation never reaches CMS API', async ({ request }) => {
  const response = await request.post('/api/cms/admin/pages/home/publish', { headers: { Origin: 'https://evil.test', 'x-cms-csrf': 'anything' }, data: {} });
  expect(response.status()).toBe(403);
  expect(response.headers()['x-robots-tag']).toContain('noindex');
});

test('robots and response header exclude all routes', async ({ request }) => {
  const robots = await request.get('/robots.txt');
  expect(await robots.text()).toContain('Disallow: /');
  for (const route of ['/en/login', '/vi/pages', '/not-found', '/api/csrf']) {
    const response = await request.get(route);
    expect(response.headers()['x-robots-tag']).toContain('noindex');
  }
});
