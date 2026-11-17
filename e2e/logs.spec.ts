import { expect, test, type Page } from '@playwright/test';
import { DUMMY_SECRET, MOCK, createEnv, mockRequests, openTestApi, reqTab, resetData, sendAndWait } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetData(request);
});

const rows = (page: Page) => page.getByTestId('log-row');

test('request log: entry details, masking, filters, live update, open/re-send, clear with confirmation', async ({ page, request }) => {
  await createEnv(request, 'Log Env', [{ key: 'base_url', value: MOCK }, { key: 'token', value: DUMMY_SECRET, type: 'secret' }]);
  await openTestApi(page);
  await page.getByTestId('env-select').selectOption({ label: 'Log Env' });
  await page.getByLabel('HTTP method').selectOption('POST');
  await page.getByTestId('url-input').fill('{{base_url}}/echo?t={{token}}');
  await reqTab(page, 'Headers').click();
  await page.getByLabel('Header key 1', { exact: true }).fill('X-Token');
  await page.getByLabel('Header value 1', { exact: true }).fill('{{token}}');
  await reqTab(page, 'Body').click();
  await page.getByLabel('raw', { exact: true }).check();
  await page.getByTestId('raw-body').fill('{"hello":"log"}');
  await sendAndWait(page);
  const size = await page.getByTestId('resp-size').textContent();

  // badge counts new entries since the panel was last opened
  await expect(page.getByTestId('logs-badge')).toHaveText('1');
  await page.getByTestId('logs-btn').click();
  await expect(page.getByTestId('logs-panel')).toBeVisible();
  await expect(page.getByTestId('logs-badge')).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
  const row = rows(page).first();
  await expect(row.getByTestId('log-status')).toHaveText('200');
  await expect(row).toContainText(size!.trim());
  await expect(row.getByTestId('log-source')).toHaveText('send');

  await row.click();
  await expect(page.getByTestId('log-detail-status')).toHaveText('200 OK');
  await expect(page.getByTestId('log-detail-url')).toHaveText(`${MOCK}/echo?t=••••••`);
  await expect(page.getByTestId('log-detail-size')).toHaveText(size!.trim());
  await expect(page.getByTestId('log-detail-time')).toHaveText(/\d+ ms|\d+\.\d+ s/);
  await expect(page.getByTestId('log-redacted')).toBeVisible();
  await expect(page.getByTestId('log-request-body')).toContainText('"hello": "log"');
  await page.getByTestId('log-tab-response').click();
  await expect(page.getByTestId('log-response-body')).toContainText('"method": "POST"');
  await page.getByTestId('log-tab-headers').click();
  await expect(page.getByTestId('log-request-headers')).toContainText('X-Token');
  await expect(page.getByTestId('log-request-headers')).toContainText('••••••');
  await expect(page.getByTestId('log-response-headers')).toContainText('X-Mock');
  // secrets never reach the UI
  await expect(page.getByTestId('logs-panel')).not.toContainText(DUMMY_SECRET);

  // live update while open: a failing GET and a CORS check
  await page.getByLabel('HTTP method').selectOption('GET');
  await page.getByTestId('url-input').fill('http://127.0.0.1:1/down');
  await sendAndWait(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first().getByTestId('log-status')).toHaveText('CONNECTION_REFUSED');

  // filters
  await page.getByTestId('logs-filter-method').selectOption('POST');
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('logs-filter-method').selectOption('');
  await page.getByTestId('logs-filter-status').selectOption('error');
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('logs-filter-status').selectOption('2xx');
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('logs-filter-status').selectOption('');
  await page.getByTestId('logs-search').fill('/down');
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('logs-search').fill('');
  await page.getByTestId('logs-filter-env').selectOption('Log Env');
  await expect(rows(page)).toHaveCount(2);
  await page.getByTestId('logs-filter-source').selectOption('cors-preflight');
  await expect(rows(page)).toHaveCount(0);
  await page.getByTestId('logs-filter-source').selectOption('');
  await page.getByTestId('logs-filter-env').selectOption('');

  // open in new tab (raw {{variables}} restored) and re-send
  await rows(page).nth(1).click();
  await page.getByTestId('log-open-tab').click();
  await expect(page.getByTestId('request-tab')).toHaveCount(2);
  await expect(page.getByTestId('url-input')).toHaveValue('{{base_url}}/echo?t={{token}}');
  await expect(page.getByLabel('HTTP method')).toHaveValue('POST');
  const before = (await mockRequests()).length;
  await page.getByTestId('log-resend').click();
  await expect.poll(async () => (await mockRequests()).length).toBe(before + 1);
  expect((await mockRequests()).at(-1)!.url).toBe(`/echo?t=${DUMMY_SECRET}`); // resolved again with the active environment
  await expect(rows(page)).toHaveCount(3);

  // delete one, then clear all (needs confirmation)
  await rows(page).first().click();
  await page.getByTestId('log-delete').click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByTestId('logs-clear').click();
  await expect(page.getByTestId('logs-clear-confirm')).toBeVisible();
  await expect(rows(page)).toHaveCount(2); // nothing deleted yet
  await page.getByTestId('logs-clear-confirm').click();
  await expect(rows(page)).toHaveCount(0);

  // Esc closes the panel
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('logs-panel')).toHaveCount(0);
});

test('CORS checks are logged as preflight + actual', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill(`${MOCK}/cors/wildcard`);
  await reqTab(page, 'CORS Check').click();
  await page.getByTestId('cors-run').click();
  await expect(page.getByTestId('cors-overall')).toBeVisible();
  await page.getByTestId('logs-btn').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId('log-source')).toHaveText(['CORS actual', 'CORS preflight']);
});

test('Settings > Data > Request log: disable logging, then clear log with confirmation', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill(`${MOCK}/echo?one=1`);
  await sendAndWait(page);
  await page.getByTestId('settings-btn').click();
  await page.getByTestId('settings-nav-data').click();
  await page.getByTestId('log-enabled').uncheck();
  await page.getByTestId('log-store-sensitive').check();
  await expect(page.getByTestId('settings-dialog')).toContainText('stored as plain text');
  await page.getByTestId('log-store-sensitive').uncheck();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('url-input').fill(`${MOCK}/echo?two=2`);
  await sendAndWait(page);
  await page.getByTestId('logs-btn').click();
  await expect(rows(page)).toHaveCount(1); // second request not logged
  await page.keyboard.press('Escape');

  await page.getByTestId('settings-btn').click();
  await page.getByTestId('settings-nav-data').click();
  await page.getByTestId('log-enabled').check();
  await page.getByTestId('settings-clear-log').click();
  await page.getByTestId('settings-clear-log-confirm').click();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('logs-btn').click();
  await expect(rows(page)).toHaveCount(0);
});
