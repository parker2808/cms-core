import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

for (const locale of ['en', 'vi']) for (const width of [390, 768, 1440]) {
  test(`${locale} ${width} login and editor keyboard + axe`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/${locale}/login`);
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
    await page.getByRole('link', { name: 'home' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(locale === 'en' ? 'Page builder' : 'Trình dựng trang');
    await expect(page.getByRole('button', { name: 'Example page' })).toBeVisible();
    const editorAudit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(editorAudit.violations).toEqual([]);
    await page.getByRole('button', { name: 'Example page' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Example page' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
}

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
