import { expect, test } from '@playwright/test';
test('"/" opens Test API when there are no recent apps', async ({ page }) => {
  await page.goto('/api/health');
  await page.evaluate(() => localStorage.removeItem('molebila.recentApps'));
  await page.goto('/');
  await expect(page).toHaveURL(/\/test-api$/);
});
test('"/" reopens the most recent app; the switcher lists it as recent', async ({ page }) => {
  await page.goto('/task');
  await page.goto('/');
  await expect(page).toHaveURL(/\/task$/);
  await page.goto('/test-api');
  await page.getByTestId('app-switcher-trigger').click();
  await expect(page.getByTestId('switch-task')).toContainText('recent');
});
test('"/home" no longer exists as a page', async ({ page }) => {
  await page.goto('/home');
  await expect(page).not.toHaveURL(/\/home$/);
});
test('theme toggle switches light and dark and is remembered', async ({ page }) => {
  await page.goto('/test-api');
  await page.getByTestId('theme-dark').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByTestId('theme-light').click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
});
