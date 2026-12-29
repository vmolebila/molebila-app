import { expect, test } from '@playwright/test';
import { openTestApi, resetData } from './helpers';
test.beforeEach(async ({ request }) => {
  await resetData(request);
});
test('tab bar scrolls the active tab into view and long names have a tooltip', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await openTestApi(page);
  for (let i = 0; i < 14; i++) await page.getByTestId('new-tab').click();
  const tabs = page.getByTestId('request-tab');
  await expect(tabs).toHaveCount(15);
  const inView = async (idx: number) =>
    tabs.nth(idx).evaluate((el) => {
      const bar = el.closest('[role="tablist"]')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.left >= bar.left - 1 && r.right <= bar.right + 1;
    });
  await expect.poll(() => inView(14)).toBe(true);
  await tabs.nth(0).scrollIntoViewIfNeeded();
  await tabs.nth(0).click();
  await expect.poll(() => inView(0)).toBe(true);
  await page.getByTestId('url-input').fill('http://127.0.0.1:3918/a/very/long/path/that/gets/cut/off/in/the/tab');
  await expect(tabs.nth(0)).toHaveAttribute('title', /GET http:\/\/127\.0\.0\.1:3918\/a\/very\/long\/path\/that\/gets\/cut\/off\/in\/the\/tab/);
});
test('save indicator menu closes all, saved and right tabs', async ({ page }) => {
  await openTestApi(page);
  const tabs = page.getByTestId('request-tab');
  for (let i = 0; i < 3; i++) await page.getByTestId('new-tab').click();
  await expect(tabs).toHaveCount(4);
  // Make tab 2 (index 1) unsaved.
  await tabs.nth(1).click();
  await page.getByTestId('url-input').fill('http://127.0.0.1:3918/x');
  await expect(page.getByTestId('dirty-dot')).toHaveCount(1);
  const menu = async (id: string) => {
    await page.getByTestId('close-tabs-trigger').click();
    await expect(page.getByTestId('close-tabs-menu')).toContainText('Close Right tabs');
    await page.getByTestId(id).click();
  };
  await menu('close-right'); // active = index 1 -> drops 2 tabs
  await expect(tabs).toHaveCount(2);
  await menu('close-saved'); // only the edited tab stays
  await expect(tabs).toHaveCount(1);
  await expect(page.getByTestId('dirty-dot')).toHaveCount(1);
  await menu('close-all'); // fresh empty draft remains
  await expect(tabs).toHaveCount(1);
  await expect(page.getByTestId('dirty-dot')).toHaveCount(0);
});
