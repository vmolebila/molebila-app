import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DATA, MOCK, clearMock, createEnv, lastMock, mockRequests, openTestApi, readJson, reqTab, resetData, sendAndWait, waitSaved } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetData(request);
});

const selectEnv = (page: Page, name: string) => page.getByTestId('env-select').selectOption({ label: name });

async function setAuth(page: Page, type: string) {
  await reqTab(page, 'Authorization').click();
  await page.getByLabel('Type').selectOption(type);
}

test('create an environment in the manager; mock receives resolved URL, query, headers, body and every auth type', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('env-select').selectOption('__manage__');
  const mgr = page.getByTestId('env-manager');
  await expect(mgr).toBeVisible();
  await page.getByTestId('env-new').click();
  await page.getByTestId('env-name').fill('Local Mock');
  await mgr.getByLabel('Variable 1 name').fill('base_url');
  await mgr.getByLabel('Variable 1 value').fill(MOCK);
  await mgr.getByLabel('Variable 2 name').fill('token');
  await mgr.getByLabel('Variable 2 value').fill('tok-123');
  await mgr.getByLabel('Variable 2 type').selectOption('secret');
  await expect(mgr.getByLabel('Variable 2 value')).toHaveAttribute('type', 'password');
  await mgr.getByLabel('Show value of variable 2').click();
  await expect(mgr.getByLabel('Variable 2 value')).toHaveAttribute('type', 'text');
  await mgr.getByLabel('Hide value of variable 2').click();
  await expect(page.getByTestId('secret-note')).toContainText('plain text');
  await page.getByTestId('env-save').click();
  await expect(page.getByTestId('env-item-Local Mock')).toBeVisible();
  await page.getByTestId('nav-collections').click();

  // stored in Postman environment format
  const files = readFileSync(path.join(DATA, 'environments', `${(await page.request.get('/api/environments').then((r) => r.json())).environments[0].id}.json`), 'utf8');
  const env = JSON.parse(files);
  expect(env).toMatchObject({ name: 'Local Mock', _postman_variable_scope: 'environment' });
  expect(env.values.map((v: any) => [v.key, v.type, v.enabled])).toEqual([['base_url', 'default', true], ['token', 'secret', true]]);

  await selectEnv(page, 'Local Mock');
  await page.getByLabel('HTTP method').selectOption('POST');
  await page.getByTestId('url-input').fill('{{base_url}}/echo?t={{token}}');
  await reqTab(page, 'Headers').click();
  await page.getByLabel('Header key 1', { exact: true }).fill('X-Token');
  await page.getByLabel('Header value 1', { exact: true }).fill('v={{token}}');
  await reqTab(page, 'Body').click();
  await page.getByLabel('raw', { exact: true }).check();
  await page.getByTestId('raw-body').fill('{"t":"{{token}}"}');
  await setAuth(page, 'bearer');
  await page.locator('#auth-token').fill('{{token}}');

  await clearMock();
  await sendAndWait(page);
  await expect(page.getByTestId('resp-status')).toHaveText('200 OK');
  let got = await lastMock();
  expect(got.method).toBe('POST');
  expect(got.url).toBe('/echo?t=tok-123');
  expect(got.headers['x-token']).toBe('v=tok-123');
  expect(got.headers.authorization).toBe('Bearer tok-123');
  expect(got.body).toBe('{"t":"tok-123"}');

  await setAuth(page, 'basic');
  await page.locator('#auth-username').fill('{{token}}');
  await page.locator('#auth-password').fill('{{token}}');
  await sendAndWait(page);
  got = await lastMock();
  expect(got.headers.authorization).toBe('Basic ' + Buffer.from('tok-123:tok-123').toString('base64'));

  await setAuth(page, 'apikey');
  await page.locator('#auth-key').fill('X-Api-Key');
  await page.locator('#auth-value').fill('{{token}}');
  await sendAndWait(page);
  got = await lastMock();
  expect(got.headers['x-api-key']).toBe('tok-123');
  await page.getByLabel('Add to').selectOption('query');
  await sendAndWait(page);
  got = await lastMock();
  expect(got.url).toBe('/echo?t=tok-123&X-Api-Key=tok-123');

  // urlencoded + form-data
  await reqTab(page, 'Body').click();
  await page.getByLabel('x-www-form-urlencoded', { exact: true }).check();
  await page.getByLabel('Form field key 1', { exact: true }).fill('tk');
  await page.getByLabel('Form field value 1', { exact: true }).fill('{{token}}');
  await sendAndWait(page);
  expect((await lastMock()).body).toBe('tk=tok-123');
  await page.getByLabel('form-data', { exact: true }).check();
  await page.getByLabel('Form-data field key 1', { exact: true }).fill('fd');
  await page.getByLabel('Form-data field value 1', { exact: true }).fill('{{token}}');
  await sendAndWait(page);
  expect((await lastMock()).body).toContain('tok-123');
});

test('switching the environment changes what the mock receives; selection is auto-saved', async ({ page, request }) => {
  await createEnv(request, 'Env A', [{ key: 'base_url', value: MOCK }, { key: 'token', value: 'tokA' }]);
  await createEnv(request, 'Env B', [{ key: 'base_url', value: MOCK }, { key: 'token', value: 'tokB' }]);
  await openTestApi(page);
  await page.getByTestId('url-input').fill('{{base_url}}/echo?token={{token}}');
  await selectEnv(page, 'Env A');
  await sendAndWait(page);
  expect((await lastMock()).url).toBe('/echo?token=tokA');
  await selectEnv(page, 'Env B');
  await sendAndWait(page);
  expect((await lastMock()).url).toBe('/echo?token=tokB');

  await waitSaved(page);
  await page.reload();
  await expect(page.getByTestId('env-select').locator('option:checked')).toHaveText('Env B');

  // No Environment -> unresolved again
  await selectEnv(page, 'No Environment');
  await expect(page.getByTestId('url-input-highlight').locator('[data-var="base_url"]')).toHaveAttribute('data-state', 'unresolved');
});

test('variable highlighting: resolved orange with (masked) tooltip, unresolved red + non-blocking warning on Send', async ({ page, request }) => {
  await createEnv(request, 'Hl', [{ key: 'base_url', value: MOCK }, { key: 'token', value: 'hidden-value', type: 'secret' }]);
  await openTestApi(page);
  await selectEnv(page, 'Hl');
  await page.getByTestId('url-input').fill('{{base_url}}/echo?a={{token}}&b={{nope}}');
  const hl = page.getByTestId('url-input-highlight');
  await expect(hl.locator('[data-var="base_url"]')).toHaveAttribute('data-state', 'resolved');
  await expect(hl.locator('[data-var="token"]')).toHaveAttribute('data-state', 'resolved');
  await expect(hl.locator('[data-var="nope"]')).toHaveAttribute('data-state', 'unresolved');
  await expect(hl.locator('[data-var="base_url"]')).toHaveCSS('color', 'rgb(255, 143, 94)');
  await expect(hl.locator('[data-var="nope"]')).toHaveCSS('color', 'rgb(255, 107, 107)');

  await hl.locator('[data-var="base_url"]').hover();
  await expect(page.getByTestId('var-tooltip')).toContainText(MOCK);
  await hl.locator('[data-var="token"]').hover();
  await expect(page.getByTestId('var-tooltip')).toContainText('•');
  await expect(page.getByTestId('var-tooltip')).not.toContainText('hidden-value');
  await hl.locator('[data-var="nope"]').hover();
  await expect(page.getByTestId('var-tooltip')).toContainText('not defined');

  await expect(page.getByTestId('unresolved-vars')).toContainText('{{nope}}');
  await sendAndWait(page); // still allowed
  await expect(page.getByTestId('resp-status')).toHaveText('200 OK');
  await expect(page.getByTestId('send-warning')).toContainText('{{nope}}');
  expect((await lastMock()).url).toBe('/echo?a=hidden-value&b={{nope}}');

  // header values are highlighted too
  await reqTab(page, 'Headers').click();
  await page.getByLabel('Header value 1', { exact: true }).fill('{{missing_header}}');
  await expect(page.locator('[data-var="missing_header"]')).toHaveAttribute('data-state', 'unresolved');
});

test('typing {{ opens autocomplete and inserts the variable', async ({ page, request }) => {
  await createEnv(request, 'Ac', [{ key: 'base_url', value: MOCK }, { key: 'basic_user', value: 'u' }]);
  await openTestApi(page);
  await selectEnv(page, 'Ac');
  const url = page.getByTestId('url-input');
  await url.click();
  await url.pressSequentially('{{');
  const list = page.getByTestId('var-autocomplete');
  await expect(list).toBeVisible();
  await expect(list.getByRole('option', { name: /base_url/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /\$guid/ })).toBeVisible();
  await url.pressSequentially('base_');
  await expect(list.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await expect(url).toHaveValue('{{base_url}}');
  await url.pressSequentially('/echo');
  await expect(url).toHaveValue('{{base_url}}/echo');
  await sendAndWait(page);
  expect((await lastMock()).url).toBe('/echo');

  // mouse selection inside the raw body
  await reqTab(page, 'Body').click();
  await page.getByLabel('raw', { exact: true }).check();
  const body = page.getByTestId('raw-body');
  await body.click();
  await body.pressSequentially('{"u":"{{bas');
  await page.getByTestId('var-autocomplete').getByRole('option', { name: /basic_user/ }).click();
  await expect(body).toHaveValue('{"u":"{{basic_user}}');
});

test('CORS check uses resolved values', async ({ page, request }) => {
  await createEnv(request, 'Cors', [{ key: 'base_url', value: MOCK }, { key: 'token', value: 'cors-tok' }]);
  await openTestApi(page);
  await selectEnv(page, 'Cors');
  await page.getByTestId('url-input').fill('{{base_url}}/cors/wildcard?t={{token}}');
  await reqTab(page, 'CORS Check').click();
  await clearMock();
  await page.getByTestId('cors-run').click();
  await expect(page.getByTestId('cors-overall')).toHaveAttribute('data-overall', 'enabled');
  const reqs = await mockRequests();
  expect(reqs.map((r) => [r.method, r.url])).toEqual([
    ['OPTIONS', '/cors/wildcard?t=cors-tok'],
    ['GET', '/cors/wildcard?t=cors-tok'],
  ]);
});

test('saved collection keeps raw {{...}}; collection variables and globals resolve with correct precedence', async ({ page, request }) => {
  await createEnv(request, 'Prec', [{ key: 'base_url', value: MOCK }, { key: 'who', value: 'environment' }]);
  await request.put('/api/globals', { data: { values: [{ key: 'who', value: 'globals', enabled: true }, { key: 'g_only', value: 'g', enabled: true }] } });
  await openTestApi(page);
  await selectEnv(page, 'Prec');
  await page.getByTestId('url-input').fill('{{base_url}}/echo?who={{who}}&g={{g_only}}');
  await page.getByTestId('save-btn').click();
  await page.getByLabel('Request name').fill('Raw vars');
  await page.getByLabel('Save to collection').selectOption('__new__');
  await page.getByLabel('New collection name').fill('Vars Col');
  await page.getByTestId('save-confirm').click();
  await expect(page.getByTestId('request-Raw vars')).toBeVisible();

  const cols = (await (await request.get('/api/collections')).json()).collections;
  const file = path.join(DATA, 'collections', `${cols[0].info._postman_id}.json`);
  const saved = readJson(file);
  expect(saved.item[0].request.url.raw).toBe('{{base_url}}/echo?who={{who}}&g={{g_only}}');
  expect(readFileSync(file, 'utf8')).not.toContain(MOCK);

  await sendAndWait(page);
  expect((await lastMock()).url).toBe('/echo?who=environment&g=g');
  await selectEnv(page, 'No Environment');
  // add a collection variable so the request still resolves base_url without an environment
  const c = readJson(file);
  c.variable = [{ key: 'base_url', value: MOCK }, { key: 'who', value: 'collection' }];
  await request.put(`/api/collections/${c.info._postman_id}`, { data: c });
  await page.reload();
  await selectEnv(page, 'No Environment');
  await sendAndWait(page);
  expect((await lastMock()).url).toBe('/echo?who=collection&g=g');
});

test('quick look, import a Postman environment (paste), export it, duplicate and delete', async ({ page }) => {
  const fixture = readFileSync(path.resolve('tests/fixtures/sample.postman_environment.json'), 'utf8');
  await openTestApi(page);
  await page.getByTestId('env-select').selectOption('__manage__');
  await page.getByTestId('env-import').click();
  await page.getByTestId('env-import-text').fill('{"not":"an environment"}');
  await page.getByTestId('env-import-submit').click();
  await expect(page.getByTestId('env-error')).toContainText('values');
  await page.getByTestId('env-import-text').fill(fixture);
  await page.getByTestId('env-import-submit').click();
  await expect(page.getByTestId('env-item-Fixture Env')).toBeVisible();
  await expect(page.getByTestId('env-name')).toHaveValue('Fixture Env');

  const dl = page.waitForEvent('download');
  await page.getByTestId('env-export').click();
  const file = await (await dl).path();
  const exported = JSON.parse(readFileSync(file, 'utf8'));
  const src = JSON.parse(fixture);
  expect(exported.name).toBe(src.name);
  expect(exported._postman_variable_scope).toBe('environment');
  expect(exported.values.map((v: any) => v.key)).toEqual(src.values.map((v: any) => v.key));

  await page.getByTestId('env-duplicate').click();
  await expect(page.getByTestId('env-item-Fixture Env copy')).toBeVisible();
  await page.getByTestId('env-delete').click();
  await page.getByTestId('env-delete-confirm').click();
  await expect(page.getByTestId('env-item-Fixture Env copy')).toHaveCount(0);
  await page.getByTestId('nav-collections').click();

  await selectEnv(page, 'Fixture Env');
  await page.getByTestId('env-quicklook').click();
  const ql = page.getByTestId('quicklook-panel');
  await expect(ql).toContainText('Environment · Fixture Env');
  await expect(ql).toContainText('base_url');
  await expect(ql).toContainText('token');
  await expect(ql).not.toContainText('fixture-token'); // secret masked
  await expect(ql).toContainText('Globals');
});
