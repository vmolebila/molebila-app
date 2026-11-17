import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DATA, MOCK, lastMock, openTestApi, readJson, reqTab, resetData, sendAndWait } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetData(request);
});

test('send a request: status, time, size, pretty body, headers', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill(`${MOCK}/echo?x=1`);
  await sendAndWait(page);
  await expect(page.getByTestId('resp-status')).toHaveText('200 OK');
  await expect(page.getByTestId('resp-time')).toHaveText(/\d+ ms|\d+\.\d+ s/);
  await expect(page.getByTestId('resp-size')).toHaveText(/\d+ B/);
  await expect(page.getByTestId('resp-body')).toContainText('"method": "GET"');
  await page.getByRole('tab', { name: /Headers \(/ }).click();
  await expect(page.getByTestId('resp-headers')).toContainText('X-Mock');
  expect((await lastMock()).url).toBe('/echo?x=1');
});

test('Ctrl/Cmd+Enter sends; connection refused shows a clear error', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill('http://127.0.0.1:1/');
  const done = page.waitForResponse((r) => r.url().endsWith('/api/proxy'));
  await page.keyboard.press('ControlOrMeta+Enter');
  await done;
  await expect(page.getByTestId('resp-error')).toContainText('CONNECTION_REFUSED');
});

test('CORS check verdict for a server without CORS', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill(`${MOCK}/cors/none`);
  await reqTab(page, 'CORS Check').click();
  await page.getByTestId('cors-run').click();
  await expect(page.getByTestId('cors-overall')).toHaveAttribute('data-overall', 'disabled');
  await expect(page.getByTestId('cors-check-enabled')).toHaveAttribute('data-status', 'FAIL');
  await expect(page.getByTestId('cors-note')).toContainText('simulated server-side');
});

test('collections: create, save request, file on disk, persists after reload, import Postman fixture', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('new-collection').click();
  await page.getByLabel('Name').fill('E2E Collection');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByTestId('collection-E2E Collection')).toBeVisible();

  await page.getByTestId('url-input').fill(`${MOCK}/echo?saved=1`);
  await page.getByTestId('save-btn').click();
  await page.getByLabel('Request name').fill('Saved echo');
  await page.getByTestId('save-confirm').click();
  await expect(page.getByTestId('request-Saved echo')).toBeVisible();

  const cols = (await (await page.request.get('/api/collections')).json()).collections;
  const file = path.join(DATA, 'collections', `${cols[0].info._postman_id}.json`);
  expect(existsSync(file)).toBe(true);
  const doc = readJson(file);
  expect(doc.info.schema).toBe('https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
  expect(doc.item[0].request.url.raw).toBe(`${MOCK}/echo?saved=1`);

  await page.reload();
  await expect(page.getByTestId('request-Saved echo')).toBeVisible();

  await page.getByTestId('import-btn').click();
  await page.getByTestId('import-text').fill(readFileSync(path.resolve('tests/fixtures/sample.postman_collection.json'), 'utf8'));
  await page.getByTestId('import-submit').click();
  await expect(page.getByTestId('collection-Fixture API')).toBeVisible();
  await expect(page.getByTestId('request-List users')).toBeVisible();
});
