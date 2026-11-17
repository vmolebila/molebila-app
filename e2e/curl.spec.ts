import { expect, test, type Page } from '@playwright/test';
import { DUMMY_SECRET, MOCK, createEnv, openTestApi, reqTab, resetData, sendAndWait, waitSaved } from './helpers';

test.beforeEach(async ({ request, context, baseURL }) => {
  await resetData(request);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
});

const cmd = (page: Page) => page.getByTestId('curl-command');
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

async function buildRequest(page: Page) {
  await page.getByTestId('env-select').selectOption({ label: 'Curl Env' });
  await page.getByLabel('HTTP method').selectOption('POST');
  await page.getByTestId('url-input').fill('{{base_url}}/echo?t={{token}}');
  await reqTab(page, 'Headers').click();
  await page.getByLabel('Header key 1', { exact: true }).fill('X-Token');
  await page.getByLabel('Header value 1', { exact: true }).fill('{{token}}');
  await reqTab(page, 'Body').click();
  await page.getByLabel('raw', { exact: true }).check();
  await page.getByTestId('raw-body').fill(`{"msg":"it's ok"}`);
}

test('cURL panel: resolved command, toggles, live update, copy with feedback, remembered options', async ({ page, request }) => {
  await createEnv(request, 'Curl Env', [{ key: 'base_url', value: MOCK }, { key: 'token', value: DUMMY_SECRET, type: 'secret' }]);
  await openTestApi(page);
  await buildRequest(page);
  await page.getByTestId('curl-toggle').click();
  await expect(page.getByTestId('curl-panel')).toBeVisible();

  // default: bash, resolved, masked, multi-line
  await expect(cmd(page)).toHaveText(
    `curl --location --request POST '${MOCK}/echo?t=<REDACTED>' \\\n  --header 'X-Token: <REDACTED>' \\\n  --header 'Content-Type: application/json' \\\n  --data-raw '{"msg":"it'\\''s ok"}'`,
  );
  await expect(page.getByTestId('curl-masked-hint')).toBeVisible();

  // live update
  await page.getByTestId('raw-body').fill('{"v":2}');
  await expect(cmd(page)).toContainText(`--data-raw '{"v":2}'`);

  // mask off -> runnable, with a warning
  await page.getByTestId('curl-mask').uncheck();
  await expect(cmd(page)).toContainText(`t=${DUMMY_SECRET}`);
  await expect(page.getByTestId('curl-unmasked-warning')).toBeVisible();
  await page.getByTestId('curl-mask').check();

  // raw variables
  await page.getByTestId('curl-vars').selectOption('raw');
  await expect(cmd(page)).toContainText(`'{{base_url}}/echo?t={{token}}'`);
  await expect(cmd(page)).toContainText('--globoff');
  await page.getByTestId('curl-vars').selectOption('resolved');

  // shells
  await page.getByTestId('curl-shell').selectOption('cmd');
  await expect(cmd(page)).toContainText(`curl --location --request POST ^"${MOCK}/echo?t=^<REDACTED^>^" ^`);
  await page.getByTestId('curl-shell').selectOption('powershell');
  await expect(cmd(page)).toContainText(`curl.exe --location --request POST '${MOCK}/echo?t=<REDACTED>' \``);

  // single line
  await page.getByTestId('curl-multiline').uncheck();
  const single = await cmd(page).textContent();
  expect(single).not.toContain('\n');

  // copy = exactly the displayed text, with "Copied" feedback for ~2 s
  await page.getByTestId('curl-copy').click();
  await expect(page.getByTestId('curl-copy')).toHaveText('Copied');
  expect(await clipboard(page)).toBe(single);
  await expect(page.getByTestId('curl-copy')).toHaveText('Copy', { timeout: 4000 });
  // keyboard accessible
  await page.getByTestId('curl-copy').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('curl-copy')).toHaveText('Copied');

  // options are remembered in the workspace session
  await waitSaved(page);
  await page.reload();
  await expect(page.getByTestId('curl-panel')).toBeVisible();
  await expect(page.getByTestId('curl-shell')).toHaveValue('powershell');
  await expect(page.getByTestId('curl-multiline')).not.toBeChecked();
});

test('Logs detail cURL tab shows what was actually sent (redacted) and copies', async ({ page, request }) => {
  await createEnv(request, 'Curl Env', [{ key: 'base_url', value: MOCK }, { key: 'token', value: DUMMY_SECRET, type: 'secret' }]);
  await openTestApi(page);
  await buildRequest(page);
  await sendAndWait(page);
  await page.getByTestId('logs-btn').click();
  await page.getByTestId('log-row').first().click();
  await page.getByTestId('log-tab-curl').click();
  const c = page.getByTestId('log-curl');
  await expect(c).toContainText(`curl --location --request POST '${MOCK}/echo?t=••••••'`);
  await expect(c).toContainText(`--header 'X-Token: ••••••'`);
  await expect(c).toContainText(`--data-raw '{"msg":"it'\\''s ok"}'`);
  await expect(c).not.toContainText(DUMMY_SECRET);
  await page.getByTestId('log-curl-copy').click();
  expect(await clipboard(page)).toBe(await c.textContent());
});

test('CORS tab: Copy preflight as cURL and Copy actual request as cURL', async ({ page, request }) => {
  await createEnv(request, 'Curl Env', [{ key: 'base_url', value: MOCK }, { key: 'token', value: DUMMY_SECRET, type: 'secret' }]);
  await openTestApi(page);
  await buildRequest(page);
  await reqTab(page, 'CORS Check').click();
  await page.locator('#cors-origin').fill('http://app.test');
  await expect(page.getByTestId('cors-copy-actual')).toHaveCount(0); // POST: preflight only
  await page.getByTestId('cors-copy-preflight').click();
  await expect(page.getByTestId('cors-copy-preflight')).toHaveText('Copied');
  expect(await clipboard(page)).toBe(
    `curl -i --request OPTIONS '${MOCK}/echo?t=<REDACTED>' \\\n  --header 'Origin: http://app.test' \\\n  --header 'Access-Control-Request-Method: POST' \\\n  --header 'Access-Control-Request-Headers: content-type,x-token'`,
  );
  await page.getByLabel('HTTP method').selectOption('GET');
  await page.getByTestId('cors-copy-actual').click();
  const actual = await clipboard(page);
  expect(actual.startsWith(`curl -i '${MOCK}/echo?t=<REDACTED>'`)).toBe(true);
  expect(actual).toContain(`--header 'Origin: http://app.test'`);
});
