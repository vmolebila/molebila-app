import { expect, test } from '@playwright/test';

test.describe('landing page', () => {
  test('greets with the correct time-of-day word on every load, neutral form in single-user mode (mocked clock)', async ({ page }) => {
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
      // AUTH_MODE=off: no signed-in user -> neutral greeting (accounts.spec covers the named one).
      await expect(g).toHaveAttribute('aria-label', `Selamat ${word}.`);
      await expect(g).toHaveText(`Selamat ${word}.`); // typewriter finishes
      await expect(page.getByTestId('subline')).not.toBeEmpty();
    }
    // never suppressed by storage: reload with storage present still greets
    await page.evaluate(() => localStorage.setItem('molebila.greeted', '1'));
    await page.reload();
    await expect(page.getByTestId('greeting')).toContainText('Selamat');
    await expect(page.getByTestId('greeting')).not.toContainText('Vadli');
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
  test('menu is horizontally centered on mobile, tablet and desktop', async ({ page }) => {
    for (const viewport of [{ width: 375, height: 800 }, { width: 820, height: 1000 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/');
      const grid = (await page.getByTestId('menu-grid').boundingBox())!;
      const card = (await page.getByTestId('menu-test-api').boundingBox())!;
      const left = card.x - grid.x;
      const right = grid.x + grid.width - (card.x + card.width);
      expect(Math.abs(left - right), `centered at ${viewport.width}px`).toBeLessThanOrEqual(2);
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(viewport.width);
    }
  });
});
