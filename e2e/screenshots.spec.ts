import { expect, test, type Page } from '@playwright/test';
import { MOCK, createEnv, openTestApi, resetData, sendAndWait, waitSaved } from './helpers';

const OUT = 'artifacts/screenshots';
const sizes = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

test.beforeEach(async ({ request }) => {
  await resetData(request);
  await createEnv(request, 'Local Mock', [{ key: 'base_url', value: MOCK }, { key: 'token', value: 'demo-secret', type: 'secret' }]);
});

async function prepareTestApi(page: Page) {
  await openTestApi(page);
  await page.getByTestId('env-select').selectOption({ label: 'Local Mock' });
  await page.getByTestId('url-input').fill('{{base_url}}/echo?token={{token}}&page={{missing}}');
  await waitSaved(page);
}

for (const [name, viewport] of Object.entries(sizes)) {
  test(`screenshots (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByTestId('greeting')).toContainText('Vadli');
    await page.screenshot({ path: `${OUT}/landing-${name}.png`, fullPage: true });

    await prepareTestApi(page);
    await page.screenshot({ path: `${OUT}/test-api-autosave-${name}.png` });

    await page.getByTestId('url-input-highlight').locator('[data-var="token"]').hover();
    await expect(page.getByTestId('var-tooltip')).toBeVisible();
    await page.screenshot({ path: `${OUT}/test-api-variables-${name}.png` });

    await page.getByTestId('env-select').selectOption('__manage__');
    await page.getByTestId('env-item-Local Mock').click();
    await expect(page.getByTestId('env-manager')).toBeVisible();
    await page.screenshot({ path: `${OUT}/environment-manager-${name}.png` });
    await page.getByTestId('env-close').click();

    // cURL panel
    await page.getByTestId('url-input').fill('{{base_url}}/echo?token={{token}}&page=2');
    await page.getByTestId('curl-toggle').click();
    await expect(page.getByTestId('curl-command')).toContainText('curl --location');
    await page.screenshot({ path: `${OUT}/curl-panel-${name}.png` });

    // Logs panel + detail
    await sendAndWait(page);
    await page.getByTestId('logs-btn').click();
    await page.getByTestId('log-row').first().click();
    await expect(page.getByTestId('log-detail-status')).toBeVisible();
    await page.screenshot({ path: `${OUT}/logs-panel-${name}.png` });
    await page.keyboard.press('Escape');

    // Settings > Data and the import preview
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-nav-data').click();
    await expect(page.getByTestId('row-export')).toBeVisible();
    await page.screenshot({ path: `${OUT}/settings-data-${name}.png` });
    await page.getByTestId('import-data-btn').click();
    await page.getByTestId('data-import-files').setInputFiles(['tests/fixtures/postman_dump.json', 'tests/fixtures/sample.postman_collection.json']);
    await page.getByTestId('import-preview-btn').click();
    await expect(page.getByTestId('import-preview')).toBeVisible();
    await page.screenshot({ path: `${OUT}/import-preview-${name}.png` });
  });
}
