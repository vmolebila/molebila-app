import { expect, test } from '@playwright/test';

test.describe('landing page', () => {
  test('greets Vadli with the correct time-of-day word on every load (mocked clock)', async ({ page }) => {
    const cases: [number, string][] = [
      [7, 'pagi'],
      [12, 'siang'],
      [16, 'sore'],
      [21, 'malam'],
      [2, 'malam'],
    ];
    for (const [hour, word] of cases) {
      await page.clock.setFixedTime(new Date(2026, 10, 11, hour, 15, 0));
      await page.goto('/');
      const g = page.getByTestId('greeting');
      await expect(g).toHaveAttribute('aria-label', `Selamat ${word}, Vadli.`);
      await expect(g).toContainText(`Selamat ${word}, Vadli.`); // typewriter finishes
      await expect(page.getByTestId('subline')).not.toBeEmpty();
    }
    // never suppressed by storage: reload with storage present still greets
    await page.evaluate(() => localStorage.setItem('molebila.greeted', '1'));
    await page.reload();
    await expect(page.getByTestId('greeting')).toContainText('Vadli');
    await expect(page.getByTestId('wordmark')).toHaveText('molebila');
  });

  test('menu has exactly the TEST API card and it navigates (mouse and keyboard)', async ({ page }) => {
    await page.goto('/');
    const cards = page.getByTestId('menu-grid').getByRole('link');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('TEST API');
    await page.getByTestId('menu-test-api').click();
    await expect(page).toHaveURL(/\/test-api$/);
    await expect(page.getByTestId('test-api-page')).toBeVisible();

    await page.goto('/');
    await page.getByTestId('menu-test-api').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/test-api$/);
  });
});
