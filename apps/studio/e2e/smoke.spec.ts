import { randomBytes } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';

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

/** A CSS custom property as the element computes it (trimmed). Reads the same cascade a browser applies. */
function customProperty(locator: Locator, name: string): Promise<string> {
  return locator.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property).trim(), name);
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
  // S4 P17c: the preview sample, read after the last axe scan. The sample is inert, so axe does not check it.
  const sample = page.getByRole('region', { name: 'Preview sample' }).locator('.cms-core.studio-token-preview');
  const modeGroup = page.getByRole('group', { name: 'Preview mode' });
  const widthGroup = page.getByRole('group', { name: 'Preview width' });
  expect(await customProperty(sample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);
  expect(await customProperty(page.locator('body'), '--builder-accent'), 'Studio keeps the package accent').toBe('#255cce');
  // A click before React hydrates does nothing, so each click is retried until its aria-pressed shows it.
  const darkToggle = modeGroup.getByRole('button', { name: 'Dark', exact: true });
  await expect(async () => {
    await darkToggle.click();
    await expect(darkToggle).toHaveAttribute('aria-pressed', 'true');
  }).toPass();
  await expect(sample).toHaveAttribute('data-theme', 'dark');
  expect(await customProperty(sample, '--builder-surface')).toBe('#202735');
  expect(await customProperty(sample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);
  const width1440 = widthGroup.getByRole('button', { name: '1440 px', exact: true });
  await expect(async () => {
    await width1440.click();
    await expect(width1440).toHaveAttribute('aria-pressed', 'true');
  }).toPass();
  await expect(sample).toHaveCSS('width', '1440px');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'horizontal overflow at 430 px with the 1440 sample').toBeLessThanOrEqual(0);
});

// S6 U1 (WF-9.1): the owner's delivery screen. The created token is read from the dialog once, copied out of the DOM
// after Saved, and must not be in the page after the dialog closes.
test('delivery screen has no axe violations and creates a token shown once', async ({ context, page }) => {
  await useSessionCookie(context);
  await page.goto(`/delivery?project=${E2E_PROJECT_KEY}`);
  await expect(page).toHaveURL(/\/delivery\?project=e2e-tokens$/);
  await expect(page.getByRole('heading', { name: `Delivery · ${E2E_PROJECT_NAME}` })).toBeVisible();
  await expectAccessible(page);
  // The dialog is named by its title, which changes with the phase: "Create read token" (form), "Creating token"
  // (sending), then "Token created" (shown). Each locator below names the phase it is used in.
  const createDialog = page.getByRole('dialog', { name: 'Create read token', exact: true });
  const trigger = page.getByRole('button', { name: 'Create token', exact: true });
  // A click before React hydrates does nothing, so each click is retried until the dialog opens.
  await expect(async () => {
    await trigger.click();
    await expect(createDialog).toBeVisible();
  }).toPass();
  await createDialog.getByLabel('Label', { exact: true }).fill('e2e created');
  await createDialog.getByRole('button', { name: 'Create token', exact: true }).click();
  const shown = page.getByRole('dialog', { name: 'Token created', exact: true });
  await expect(shown).toBeVisible();
  const value = shown.locator('code');
  await expect(value).toHaveText(/^cmsd_[0-9A-Za-z]{43}$/);
  const token = (await value.textContent()) ?? '';
  // Escape twice with the token on screen. The first is cancelled; a second one may force-close the dialog, and the
  // close is undone. Both presses must leave the dialog open and the same token in it.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(shown).toBeVisible();
  await expect(value).toHaveText(token);
  await expectAccessible(page);
  await shown.getByRole('button', { name: 'Saved, close', exact: true }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect(await page.content(), 'token leaves the page after the dialog closes').not.toContain(token);
  await expect(page.getByRole('region', { name: `Read tokens, ${E2E_PROJECT_NAME}` })).toContainText('e2e created');
  await expectAccessible(page);
});

test('review screen has no axe violations and shows a before and after sample', async ({ context, page }) => {
  await useSessionCookie(context);
  await page.goto('/review');
  await expect(page).toHaveURL(/\/review$/);
  await expect(page.getByRole('heading', { name: 'Review and publish' })).toBeVisible();
  // The seeded token override of the project is a change: the review lists it as added (no release yet).
  await expect(page.getByRole('region', { name: 'Changed items' })).toContainText(E2E_PROJECT_KEY);
  await expectAccessible(page);
  await page.goto(`/review?scope=${E2E_PROJECT_KEY}`);
  await expect(page).toHaveURL(/\/review\?scope=e2e-tokens$/);
  await expect(page.getByRole('navigation', { name: 'Sample scope' })).toContainText(E2E_PROJECT_NAME);
  // The sample is inert, so axe does not check it. Its values are read after the scan of each side.
  const sampleRegion = page.getByRole('region', { name: 'Before and after sample' });
  const afterSample = sampleRegion.locator('.cms-core.studio-review-after');
  expect(await customProperty(afterSample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);
  const beforeToggle = page.getByRole('group', { name: 'Sample side' }).getByRole('button', { name: 'Before', exact: true });
  // A click before React hydrates does nothing, so each click is retried until its aria-pressed shows it.
  await expect(async () => {
    await beforeToggle.click();
    await expect(beforeToggle).toHaveAttribute('aria-pressed', 'true');
  }).toPass();
  // No release yet: the before side has no values of its own, so it shows the package accent.
  const beforeSample = sampleRegion.locator('.cms-core.studio-review-before');
  expect(await customProperty(beforeSample, '--builder-accent')).toBe('#255cce');
  await expectAccessible(page);
});

test('preview view loads the frame, applies the token sample and reloads a navigated frame', async ({ context, page }) => {
  await useSessionCookie(context);
  await page.setViewportSize({ width: 430, height: 900 });
  await page.goto(`/preview-view?project=${E2E_PROJECT_KEY}`);
  await expect(page).toHaveURL(/\/preview-view\?project=e2e-tokens$/);
  await expect(page.getByRole('heading', { name: `View as ${E2E_PROJECT_NAME}` })).toBeVisible();
  const frame = page.frameLocator(`iframe[title="Preview of ${E2E_PROJECT_NAME}"]`);
  // The frame loads its own script and its two stylesheets under style-src 'self'. The parent posts the saved CSS
  // only after the frame's ready, so the sample shows the seeded accent only when the whole handshake worked.
  const sample = frame.locator('#sample');
  // Informative wait: the poll ends early with 'failed' when the parent reached its failure state (no ready in 3 s),
  // so the failure names the cause instead of a timeout on the attribute below.
  await expect
    .poll(
      async () =>
        (await page.getByText('Preview failed to load.').count()) > 0
          ? 'failed'
          : (await frame.locator('#sample[data-theme="light"]').count()) > 0
            ? 'applied'
            : 'waiting',
      { timeout: 15000 },
    )
    .toBe('applied');
  await expect(sample).toHaveAttribute('data-theme', 'light');
  await expect(sample).toHaveCSS('color-scheme', 'light');
  await expect(frame.locator('#sample .sample-chip').first()).toHaveCSS('border-top-style', 'solid');
  const primary = frame.locator('#sample .sample-primary');
  await expect(primary).toHaveCSS('background-color', 'rgb(29, 79, 184)');
  // A navigated frame is stopped and reloaded: the frame comes back with the sample and the saved values.
  const framed = page.frames().find((candidate) => candidate.url().endsWith('/preview'));
  expect(framed, 'the preview frame document').toBeDefined();
  await framed?.goto('about:blank');
  await expect(primary).toHaveCSS('background-color', 'rgb(29, 79, 184)');
  await expectAccessible(page);
});

test('release history screen has no axe violations and shows the empty history', async ({ context, page }) => {
  await useSessionCookie(context);
  await page.goto('/releases');
  await expect(page).toHaveURL(/\/releases$/);
  await expect(page.getByRole('heading', { name: 'Releases', exact: true })).toBeVisible();
  // Nothing is published in the e2e database, so the history says so instead of showing an empty table.
  await expect(page.getByRole('status')).toContainText('No releases yet');
  await expectAccessible(page);
  // An id that names no release is the in-page not-found state, with the same heading and a link back.
  await page.goto('/releases?release=no-such-release');
  await expect(page.getByRole('status')).toContainText('was not found');
  await expect(page.getByRole('link', { name: 'Back to all releases' })).toBeVisible();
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
