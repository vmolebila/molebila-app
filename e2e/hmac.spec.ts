import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { MOCK, lastMock, openTestApi, reqTab, resetData, sendAndWait } from './helpers';
test.beforeEach(async ({ request }) => {
  await resetData(request);
});
test('HMAC tab: with the toggle on, every request carries x-client-id, x-timestamp and x-signature', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill(`${MOCK}/echo?a=1`);
  await reqTab(page, 'HMAC').click();
  await page.getByTestId('hmac-enabled').check();
  await page.getByTestId('hmac-client-id').fill('test-client');
  await page.getByLabel('Client Secret (plain text)').fill('partner-secret-123');
  // auto timestamp: a fresh UTC ISO time per request
  await sendAndWait(page);
  const first = await lastMock();
  expect(first.headers['x-client-id']).toBe('test-client');
  expect(first.headers['x-timestamp']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  expect(first.headers['x-signature']).toBe(createHmac('sha256', 'partner-secret-123').update(`GET\n/echo?a=1\n${first.headers['x-timestamp']}\n`).digest('hex'));
  // manual timestamp: sent as typed
  await page.getByTestId('hmac-auto-timestamp').uncheck();
  await page.getByTestId('hmac-timestamp').fill('2026-01-02T03:04:05.678Z');
  await sendAndWait(page);
  const second = await lastMock();
  expect(second.headers['x-timestamp']).toBe('2026-01-02T03:04:05.678Z');
  expect(second.headers['x-signature']).toBe(createHmac('sha256', 'partner-secret-123').update('GET\n/echo?a=1\n2026-01-02T03:04:05.678Z\n').digest('hex'));
  // toggle off: no HMAC headers
  await page.getByTestId('hmac-enabled').uncheck();
  await sendAndWait(page);
  expect((await lastMock()).headers['x-signature']).toBeUndefined();
});
test('Logs: HMAC headers are hidden behind an eye button and can be revealed', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill(`${MOCK}/echo`);
  await reqTab(page, 'HMAC').click();
  await page.getByTestId('hmac-enabled').check();
  await page.getByTestId('hmac-client-id').fill('test-client');
  await page.getByLabel('Client Secret (plain text)').fill('partner-secret-123');
  await sendAndWait(page);
  const sent = await lastMock();
  await page.getByTestId('logs-btn').click();
  await page.getByTestId('log-row').first().click();
  await page.getByTestId('log-tab-headers').click();
  const table = page.getByTestId('log-request-headers');
  const sigRow = table.locator('tr', { hasText: 'x-signature' });
  await expect(sigRow.getByTestId('log-header-value')).toHaveText('••••••');
  await sigRow.getByRole('button', { name: 'Show value of x-signature' }).click();
  await expect(sigRow.getByTestId('log-header-value')).toHaveText(sent.headers['x-signature']);
  const idRow = table.locator('tr', { hasText: 'x-client-id' });
  await expect(idRow.getByTestId('log-header-value')).toHaveText('••••••');
  await idRow.getByRole('button', { name: 'Show value of x-client-id' }).click();
  await expect(idRow.getByTestId('log-header-value')).toHaveText('test-client');
  await sigRow.getByRole('button', { name: 'Hide value of x-signature' }).click();
  await expect(sigRow.getByTestId('log-header-value')).toHaveText('••••••');
  // "Show all" reveals every hidden row at once
  await page.getByTestId('log-request-headers-toggle-all').click();
  await expect(sigRow.getByTestId('log-header-value')).toHaveText(sent.headers['x-signature']);
});
