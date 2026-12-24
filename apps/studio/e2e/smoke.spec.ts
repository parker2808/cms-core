import { randomBytes } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import {
  E2E_ACCENT_OVERRIDE,
  E2E_DISABLED_LOGIN,
  E2E_OWNER_LOGIN,
  E2E_PROJECT_KEY,
  E2E_PROJECT_NAME,
  E2E_TOKEN_ENV,
} from './global-setup.ts';

/** The only rule set the harness scans with. Changing it is a gate change, not a test change. */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const STUDIO_ORIGIN = 'http://127.0.0.1:3000';
/** Local HTTP origin in production gives the non-secure session cookie (see sessionCookieName in src). */
const SESSION_COOKIE = 'studio.session';

function scanWcag(page: Page) {
  return new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
}

/** Fails unless the page has no WCAG violations, at least one passing check, and no horizontal overflow at 430 px. */
async function expectAccessible(page: Page): Promise<void> {
  const results = await scanWcag(page);
  const found = results.violations.map((violation) => ({
    id: violation.id,
    targets: violation.nodes.map((node) => node.target.join(' ')),
  }));
  expect(found, 'axe violations (rule id and selector)').toEqual([]);
  expect(results.passes.length, 'axe passing checks').toBeGreaterThan(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'horizontal overflow at 430 px').toBeLessThanOrEqual(0);
}

async function openLogin(page: Page): Promise<void> {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'cms-core Studio' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
}

/** React 19 attaches its props under a __reactProps$ key on each DOM node. Wait for it before injecting. */
async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('button')).some(
      (button) =>
        button.textContent?.includes('Sign in with GitHub') === true &&
        Object.keys(button).some((key) => key.startsWith('__reactProps$')),
    ),
  );
}

async function useSessionCookie(context: BrowserContext): Promise<void> {
  const token = process.env[E2E_TOKEN_ENV];
  if (token === undefined || token === '') {
    throw new Error('global setup did not provide a session token');
  }
  await context.addCookies([{ name: SESSION_COOKIE, value: token, url: STUDIO_ORIGIN }]);
}

test('login page has no axe violations', async ({ page }) => {
  await openLogin(page);
  await expectAccessible(page);
});

test('members page has no axe violations', async ({ context, page }) => {
  await useSessionCookie(context);
  await page.goto('/settings/members');
  await expect(page).toHaveURL(/\/settings\/members$/);
  await expect(page.getByRole('heading', { name: 'Members and permissions' })).toBeVisible();
  const table = page.getByRole('table', { name: 'Workspace members' });
  await expect(table).toContainText(E2E_OWNER_LOGIN);
  await expect(table).toContainText(E2E_DISABLED_LOGIN);
  await expectAccessible(page);
});

test('tokens screen has no axe violations in shared and project views', async ({ context, page }) => {
  await useSessionCookie(context);
  await page.goto('/tokens');
  await expect(page).toHaveURL(/\/tokens$/);
  await expect(page.getByRole('heading', { name: 'Theme tokens' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Token scope' })).toContainText(E2E_PROJECT_NAME);
  await expectAccessible(page);
  await page.goto(`/tokens?scope=${E2E_PROJECT_KEY}`);
  await expect(page).toHaveURL(/\/tokens\?scope=e2e-tokens$/);
  const table = page.getByRole('table', { name: `Color tokens, ${E2E_PROJECT_NAME}` });
  await expect(table).toContainText(E2E_ACCENT_OVERRIDE);
  await expectAccessible(page);
});

test('wrong session token returns to login as expired', async ({ context, page }) => {
  await context.addCookies([
    { name: SESSION_COOKIE, value: randomBytes(32).toString('base64url'), url: STUDIO_ORIGIN },
  ]);
  await page.goto('/settings/members');
  await expect(page).toHaveURL(/\/login\?reason=expired$/);
  await expect(page.getByRole('heading', { name: 'cms-core Studio' })).toBeVisible();
});

test('axe helper rejects an unlabeled control', async ({ page }) => {
  await openLogin(page);
  await waitForHydration(page);
  // The only violation is an unlabeled text input, so the helper must name exactly the label rule.
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'text';
    document.querySelector('main')?.appendChild(input);
  });
  const results = await scanWcag(page);
  expect(results.violations.map((violation) => violation.id)).toEqual(['label']);
  await expect(expectAccessible(page)).rejects.toThrow();
});
