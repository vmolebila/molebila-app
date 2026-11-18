import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:3927';
const OTP_LOG = path.resolve('.tmp-e2e-accounts', 'otp.log');
const lastCode = () => {
  const m = [...readFileSync(OTP_LOG, 'utf8').matchAll(/code for usr_[a-f0-9]+: (\d{6})/g)].pop();
  return m ? m[1] : '';
};
const codeCount = () => readFileSync(OTP_LOG, 'utf8').split('\n').filter(Boolean).length;

let n = 0;
/** Register a fresh user through the UI and sign in with the code from the dev log. */
async function registerAndSignIn(page: Page, name: string) {
  const email = `user${Date.now()}${++n}@example.com`;
  await page.goto(BASE);
  await page.getByTestId('to-register').click();
  await page.getByTestId('reg-name').fill(name);
  await page.getByTestId('reg-email').fill(email);
  await page.getByTestId('reg-phone').fill('+628123456789');
  await page.getByTestId('reg-expertise').fill('Testing');
  await page.getByTestId('reg-submit').click();
  await expect(page.getByTestId('auth-info')).toContainText('Registration received');
  const before = codeCount();
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-request').click();
  await expect(page.getByTestId('login-code')).toBeVisible();
  // Tests run one at a time, so the next logged code belongs to this request.
  await expect.poll(codeCount).toBeGreaterThan(before);
  await page.getByTestId('login-code').fill(lastCode());
  await page.getByTestId('login-verify').click();
  await expect(page.getByTestId('account-name')).toHaveText(name);
  return email;
}

test('register, sign in with a code, work in TEST API, sign out, and stay isolated from another user', async ({ page, browser }) => {
  await page.goto(BASE);
  await expect(page.getByTestId('auth-page')).toBeVisible();

  // Wrong code is rejected with the generic message
  await page.getByTestId('to-register').click();
  await page.getByTestId('reg-name').fill('Ada Lovelace');
  await page.getByTestId('reg-email').fill('ada@example.com');
  await page.getByTestId('reg-phone').fill('+628123456789');
  await page.getByTestId('reg-expertise').fill('Math');
  await page.getByTestId('reg-submit').click();
  await page.getByTestId('login-email').fill('ada@example.com');
  await page.getByTestId('login-request').click();
  await page.getByTestId('login-code').fill('000000');
  await page.getByTestId('login-verify').click();
  await expect(page.getByTestId('auth-error')).toContainText('Invalid or expired code');
  await expect.poll(() => lastCode()).toMatch(/^\d{6}$/);
  await page.getByTestId('login-code').fill(lastCode());
  await page.getByTestId('login-verify').click();
  await expect(page.getByTestId('account-name')).toHaveText('Ada Lovelace');

  await page.goto(`${BASE}/test-api`);
  await expect(page.getByTestId('test-api-page')).toBeVisible();
  const created = await page.evaluate(async () => (await fetch('/api/collections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Ada only' }) })).status);
  expect(created).toBe(201);

  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await registerAndSignIn(p2, 'Bob');
  expect(await p2.evaluate(async () => (await (await fetch('/api/collections')).json()).collections.length)).toBe(0);
  await ctx2.close();

  // Sign out through the username dropdown
  await page.getByTestId('account-btn').click();
  await page.getByTestId('logout-btn').click();
  await expect(page.getByTestId('auth-page')).toBeVisible();
  expect(await page.evaluate(async () => (await fetch('/api/collections')).status)).toBe(401);
});

test('landing greeting shows the signed-in user name (same as the header) and never "Vadli"', async ({ page }) => {
  await registerAndSignIn(page, 'Nurvadli');
  await page.goto(BASE);
  const g = page.getByTestId('greeting');
  await expect(g).toHaveAttribute('aria-label', /^Selamat (pagi|siang|sore|malam), Nurvadli\.$/);
  await expect(g).toContainText('Nurvadli');
  // The old hardcoded name ("…, Vadli.") is gone; "Nurvadli" only contains it in lower case.
  expect(await g.getAttribute('aria-label')).not.toMatch(/, Vadli\./);
  await expect(page.getByTestId('account-name')).toHaveText('Nurvadli');
  await page.goto(`${BASE}/test-api`);
  await expect(page.getByTestId('account-name')).toHaveText('Nurvadli');
});

test('landing greeting renders markup in a name as plain text', async ({ page }) => {
  await registerAndSignIn(page, '<img src=x onerror="window.__xss=1">');
  await page.goto(BASE);
  await expect(page.getByTestId('greeting')).toContainText('<img src=x');
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  expect(await page.getByTestId('greeting').locator('img').count()).toBe(0);
});

test('TEST API header: gear and username dropdowns (click, keyboard, ARIA, outside click, one at a time)', async ({ page }) => {
  await registerAndSignIn(page, 'Nurvadli');
  await page.goto(`${BASE}/test-api`);
  const gear = page.getByTestId('settings-btn');
  const account = page.getByTestId('account-btn');
  const settingsMenu = page.getByTestId('settings-menu-menu');
  const accountMenu = page.getByTestId('account-dropdown-menu');

  // Only the gear and the username trigger remain in the account area; no standalone buttons.
  await expect(page.getByRole('button', { name: 'Download my data' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await expect(account).toContainText('Nurvadli');
  for (const t of [gear, account]) {
    await expect(t).toHaveAttribute('aria-haspopup', 'menu');
    await expect(t).toHaveAttribute('aria-expanded', 'false');
  }

  // Click opens; items have menu roles; first item focused.
  await gear.click();
  await expect(gear).toHaveAttribute('aria-expanded', 'true');
  await expect(settingsMenu).toHaveAttribute('role', 'menu');
  await expect(settingsMenu.getByRole('menuitem')).toHaveText(['Workspace settings…', 'Download my data']);
  await expect(page.getByTestId('settings-open')).toBeFocused();

  // Only one open at a time.
  await account.click();
  await expect(settingsMenu).toHaveCount(0);
  await expect(gear).toHaveAttribute('aria-expanded', 'false');
  await expect(accountMenu.getByRole('menuitem')).toHaveText(['Sign out']);

  // Click outside closes.
  await page.getByTestId('test-api-page').click({ position: { x: 300, y: 400 } });
  await expect(accountMenu).toHaveCount(0);

  // Keyboard: Enter opens, arrows wrap, Escape closes and returns focus.
  await gear.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settings-open')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('account-export')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('settings-open')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('account-export')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(settingsMenu).toHaveCount(0);
  await expect(gear).toBeFocused();
  // Space opens too; ArrowDown on the trigger opens.
  await page.keyboard.press(' ');
  await expect(settingsMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  await expect(settingsMenu).toBeVisible();
  await page.keyboard.press('Escape');

  // "Workspace settings…" opens the existing dialog and the menu closes.
  await gear.click();
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  await expect(settingsMenu).toHaveCount(0);
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();

  // "Download my data" downloads the same zip as before; the menu closes after selecting.
  await gear.click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('account-export').click()]);
  expect(dl.suggestedFilename()).toMatch(/^molebila-export-.*\.zip$/);
  await expect(settingsMenu).toHaveCount(0);

  // Keyboard sign out via the username dropdown.
  await account.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('logout-btn')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('auth-page')).toBeVisible();
});

test('dropdowns stay inside the viewport on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await registerAndSignIn(page, 'A very long display name for testing');
  await page.goto(`${BASE}/test-api`);
  for (const [trigger, menu] of [['settings-btn', 'settings-menu-menu'], ['account-btn', 'account-dropdown-menu']]) {
    await page.getByTestId(trigger).click();
    const box = (await page.getByTestId(menu).boundingBox())!;
    expect(box.x, menu).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, menu).toBeLessThanOrEqual(360);
    await page.keyboard.press('Escape');
  }
});
