import { expect, test, type Page } from '@playwright/test';
import { MOCK, lastMock, openTestApi, reqTab, resetData, sendAndWait } from './helpers';

test.beforeEach(async ({ request, context, baseURL }) => {
  await resetData(request);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
});

/** Real clipboard paste (Ctrl/Cmd+V) into the URL bar, so the browser's default paste runs when not intercepted. */
async function pasteIntoUrl(page: Page, text: string) {
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
  await page.getByTestId('url-input').click();
  await page.keyboard.press('ControlOrMeta+V');
}

const CURL = `curl -X POST '${MOCK}/echo?page=2&q={{term}}' \\
  -H 'Content-Type: application/json' \\
  -H 'X-Trace: abc' \\
  -H 'Authorization: Bearer tok_123' \\
  --data-raw '{"name":"it'\\''s"}'`;

test('pasting a cURL command into the URL bar opens a new, populated request', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('url-input').fill(`${MOCK}/original`);
  await expect(page.getByTestId('request-tab')).toHaveCount(1);

  await pasteIntoUrl(page, CURL);

  await expect(page.getByTestId('notice')).toHaveText('Imported from cURL');
  await expect(page.getByTestId('request-tab')).toHaveCount(2);
  await expect(page.getByTestId('request-tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('request-tab').nth(1)).toContainText('POST 127.0.0.1:3918/echo');
  const url = page.getByTestId('url-input');
  await expect(url).toHaveValue(`${MOCK}/echo?page=2&q={{term}}`);
  await expect(url).toBeFocused();
  await expect(page.getByTestId('method-select')).toHaveValue('POST');

  await reqTab(page, 'Params').click();
  await expect(page.getByLabel('Param key 1', { exact: true })).toHaveValue('page');
  await expect(page.getByLabel('Param value 2', { exact: true })).toHaveValue('{{term}}');
  await reqTab(page, 'Headers').click();
  await expect(page.getByLabel('Header key 1', { exact: true })).toHaveValue('Content-Type');
  await expect(page.getByLabel('Header value 2', { exact: true })).toHaveValue('abc');
  await expect(page.getByLabel('Header key 3', { exact: true })).toHaveValue('');
  await reqTab(page, 'Authorization').click();
  await expect(page.locator('#auth-type')).toHaveValue('bearer');
  await expect(page.locator('#auth-token')).toHaveValue('tok_123');
  await reqTab(page, 'Body').click();
  await expect(page.getByLabel('raw', { exact: true })).toBeChecked();
  await expect(page.getByLabel('Raw body type')).toHaveValue('json');
  await expect(page.getByTestId('raw-body')).toHaveValue(`{"name":"it's"}`);

  // the original request is untouched
  await page.getByTestId('request-tab').nth(0).click();
  await expect(page.getByTestId('url-input')).toHaveValue(`${MOCK}/original`);
});

test('pasting a normal URL or text pastes as before', async ({ page }) => {
  await openTestApi(page);
  await pasteIntoUrl(page, `${MOCK}/echo?curl=1`);
  await expect(page.getByTestId('url-input')).toHaveValue(`${MOCK}/echo?curl=1`);
  await expect(page.getByTestId('request-tab')).toHaveCount(1);
  await expect(page.getByTestId('notice')).toHaveCount(0);
  await reqTab(page, 'Params').click();
  await expect(page.getByLabel('Param key 1', { exact: true })).toHaveValue('curl');
});

test('an invalid cURL command shows an error and falls back to a normal paste', async ({ page }) => {
  await openTestApi(page);
  await pasteIntoUrl(page, 'curl -X POST -H "A: b"');
  await expect(page.getByTestId('notice')).toContainText("Couldn't parse cURL command");
  await expect(page.getByTestId('url-input')).toHaveValue('curl -X POST -H "A: b"');
  await expect(page.getByTestId('request-tab')).toHaveCount(1);
});

test('Import > Raw text / cURL creates a request that sends what the command describes', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('import-btn').click();
  await page.getByTestId('import-mode-curl').click();
  await page.getByTestId('import-submit').click();
  await expect(page.getByTestId('import-error')).toContainText('Paste a cURL command');
  await page.getByTestId('import-curl-text').fill('curl https://');
  await page.getByTestId('import-submit').click();
  await expect(page.getByTestId('import-error')).toContainText("Couldn't parse cURL command");

  await page.getByTestId('import-curl-text').fill(`curl ${MOCK}/echo -u alice:pw -H 'X-From: dialog' -d 'a=1' -d 'b=two words'`);
  await page.getByTestId('import-submit').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('notice')).toHaveText('Imported from cURL');
  await expect(page.getByTestId('url-input')).toBeFocused();
  await expect(page.getByTestId('request-tab')).toHaveCount(2);
  await reqTab(page, 'Body').click();
  await expect(page.getByLabel('x-www-form-urlencoded', { exact: true })).toBeChecked();

  await sendAndWait(page);
  const m = await lastMock();
  expect(m.method).toBe('POST');
  expect(m.url).toBe('/echo');
  expect(m.headers['x-from']).toBe('dialog');
  expect(m.headers.authorization).toBe(`Basic ${Buffer.from('alice:pw').toString('base64')}`);
  expect(m.headers['content-type']).toBe('application/x-www-form-urlencoded');
  expect(m.body).toBe('a=1&b=two%20words');
});
