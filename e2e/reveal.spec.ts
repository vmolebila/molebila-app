import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { MOCK, openTestApi, resetData } from './helpers';

const req = (id: string, name: string) => ({ id, name, request: { method: 'GET', header: [], url: { raw: `${MOCK}/echo?${id}` } } });

async function putCollection(request: APIRequestContext, name: string, item: unknown[]) {
  const col = await (await request.post('/api/collections', { data: { name } })).json();
  col.item = item;
  await request.put(`/api/collections/${col.info._postman_id}`, { data: col });
}

/** Connect > Users > Admin > Req-Deep, Connect > Same name; Billing > Req-Bill, Billing > Same name. */
async function seed(request: APIRequestContext) {
  await putCollection(request, 'Connect', [
    { id: 'f-users', name: 'Users', item: [{ id: 'f-admin', name: 'Admin', item: [req('r-deep', 'Req-Deep')] }] },
    req('r-same-c', 'Same name'),
  ]);
  await putCollection(request, 'Billing', [req('r-bill', 'Req-Bill'), req('r-same-b', 'Same name')]);
}

const col = (page: Page, name: string) => page.getByTestId(`collection-${name}`);
const toggleCol = (page: Page, name: string) => page.getByTestId(`collection-toggle-${name}`).click();
const tab = (page: Page, name: string) => page.getByTestId('request-tab').filter({ hasText: name });
/** The request's own tree item (not its ancestor folders). */
const requestRow = (page: Page, collection: string, name: string) => col(page, collection).getByTestId(`request-${name}`).locator('xpath=ancestor::li[1]');

async function openTwo(page: Page) {
  await page.getByTestId('request-Req-Deep').click();
  await page.getByTestId('request-Req-Bill').click();
  await expect(page.getByTestId('request-tab')).toHaveCount(3);
}
/** Collapse Admin, Users and Connect (in that order, so every toggle is visible). */
async function collapseConnect(page: Page) {
  await page.getByTestId('folder-Admin').click();
  await page.getByTestId('folder-Users').click();
  await toggleCol(page, 'Connect');
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'false');
}

test.beforeEach(async ({ request }) => {
  await resetData(request);
  await seed(request);
});

test('5+6. selecting a tab expands its collapsed collection and folders, marks it active and moves the indicator', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openTestApi(page);
  await openTwo(page);
  await expect(col(page, 'Billing')).toHaveAttribute('data-active', 'true');
  await collapseConnect(page);

  await tab(page, 'Req-Deep').click();
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('folder-Users')).toBeVisible();
  await expect(page.getByTestId('folder-Admin')).toBeVisible();
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toHaveAttribute('aria-selected', 'true');
  await expect(col(page, 'Connect')).toHaveAttribute('data-active', 'true');
  await expect(col(page, 'Billing')).not.toHaveAttribute('data-active');
  await expect(requestRow(page, 'Billing', 'Req-Bill')).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByTestId('breadcrumb')).toHaveText('Connect/Users/Admin/Req-Deep');

  // duplicate names: matched by id, only the owning collection's row is selected
  await col(page, 'Billing').getByTestId('request-Same name').click();
  await expect(requestRow(page, 'Billing', 'Same name')).toHaveAttribute('aria-selected', 'true');
  await expect(requestRow(page, 'Connect', 'Same name')).toHaveAttribute('aria-selected', 'false');
  await expect(col(page, 'Billing')).toHaveAttribute('data-active', 'true');
  expect(errors).toEqual([]);
});

test('7. a user-collapsed collection stays collapsed until the active request changes', async ({ page }) => {
  await openTestApi(page);
  await openTwo(page);
  await tab(page, 'Req-Deep').click();
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(200); // let the (coalesced) reveal for this switch finish, like a human would

  await toggleCol(page, 'Connect');
  await toggleCol(page, 'Billing'); // other manual expand/collapse is not a trigger either
  await toggleCol(page, 'Billing');
  await page.waitForTimeout(400);
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'false');
  await expect(col(page, 'Connect')).toHaveAttribute('data-active', 'true'); // indicator stays

  await tab(page, 'Req-Bill').click();
  await expect(col(page, 'Billing')).toHaveAttribute('data-active', 'true');
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'false');
  await tab(page, 'Req-Deep').click();
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'true');
});

test('8. auto-reveal OFF: no automatic expand, Locate still works; setting persisted', async ({ page, request }) => {
  await openTestApi(page);
  await page.getByTestId('settings-btn').click();
  const toggle = page.getByTestId('auto-reveal-toggle');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await page.getByTestId('settings-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/settings')).json()).general.autoRevealActiveRequest).toBe(false);

  await openTwo(page);
  await collapseConnect(page);
  await tab(page, 'Req-Deep').click();
  await page.waitForTimeout(400);
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'false');
  await expect(col(page, 'Connect')).toHaveAttribute('data-active', 'true');

  await page.getByTestId('locate-btn').click();
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'true');
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toBeVisible();
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toHaveAttribute('aria-selected', 'true');
});

test('9. ad-hoc requests clear the tracking; saving one into a collection reveals it; deleting the open request clears it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openTestApi(page);
  await page.getByTestId('request-Req-Bill').click();
  await expect(col(page, 'Billing')).toHaveAttribute('data-active', 'true');

  await page.getByTestId('new-tab').click();
  await expect(page.locator('[role="tree"] [data-active]')).toHaveCount(0);
  await expect(page.locator('[role="tree"] [aria-selected="true"]')).toHaveCount(0);
  await expect(page.getByTestId('breadcrumb')).toHaveCount(0);
  await expect(page.getByTestId('locate-btn')).toBeDisabled();

  // Save as -> into Connect / Users / Admin (collapsed first)
  await collapseConnect(page);
  await page.getByTestId('url-input').fill(`${MOCK}/echo?new=1`);
  await page.getByTestId('save-btn').click();
  await page.getByLabel('Request name').fill('Saved here');
  await page.getByLabel('Save to collection').selectOption({ label: 'Connect' });
  await page.getByLabel('Folder').selectOption({ label: 'Connect / Users / Admin' });
  await page.getByTestId('save-confirm').click();
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'true');
  await expect(requestRow(page, 'Connect', 'Saved here')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('breadcrumb')).toHaveText('Connect/Users/Admin/Saved here');

  // delete it while open: tracking clears without errors
  await page.getByRole('button', { name: 'Request actions: Saved here' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByTestId('request-Saved here')).toHaveCount(0);
  await expect(page.locator('[role="tree"] [data-active]')).toHaveCount(0);
  await expect(page.getByTestId('breadcrumb')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('10. reveal does not move keyboard focus out of the URL bar', async ({ page }) => {
  await openTestApi(page);
  await openTwo(page);
  await collapseConnect(page);
  await tab(page, 'Req-Deep').click();
  await page.getByTestId('url-input').focus(); // before the (coalesced) reveal runs
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'true');
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toBeVisible();
  await expect(page.getByTestId('url-input')).toBeFocused();
});

test('search filter is never changed; a hint shows the hidden active request', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('request-Req-Deep').click();
  const search = page.getByLabel('Search collections');
  await search.fill('Bill');
  await expect(page.getByTestId('locate-hint')).toBeVisible();
  await expect(search).toHaveValue('Bill');
  await expect(search).toBeFocused();
  await page.getByTestId('locate-hint').click();
  await expect(search).toHaveValue('');
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toBeVisible();
});

test('breadcrumb segments reveal the collection or folder; startup restore reveals the active request', async ({ page }) => {
  await openTestApi(page);
  await page.getByTestId('request-Req-Deep').click();
  await collapseConnect(page);
  await page.getByTestId('crumb-folder-Admin').click();
  await expect(page.getByTestId('folder-Admin')).toBeVisible();
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toBeVisible();

  await collapseConnect(page);
  await toggleCol(page, 'Billing');
  await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await expect(col(page, 'Connect')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('folder-Admin')).toBeVisible();
  await expect(requestRow(page, 'Connect', 'Req-Deep')).toHaveAttribute('aria-selected', 'true');
  // only the path to the active request is expanded; the persisted collapse of others is kept
  await expect(col(page, 'Billing')).toHaveAttribute('aria-expanded', 'false');
});

test('large collection (1200 requests): rapid tab switching ends revealed and scrolled into view', async ({ page, request }) => {
  const folders = Array.from({ length: 20 }, (_, f) => ({ id: `bf${f}`, name: `Big ${f}`, item: Array.from({ length: 60 }, (_, r) => req(`b${f}-${r}`, `Big req ${f}-${r}`)) }));
  await putCollection(request, 'Huge', folders);
  await openTestApi(page);
  await page.getByTestId('request-Big req 0-0').click();
  await page.getByTestId('request-Big req 19-59').scrollIntoViewIfNeeded();
  await page.getByTestId('request-Big req 19-59').click();
  await page.getByTestId('request-Req-Bill').click();
  await toggleCol(page, 'Huge');

  const t0 = Date.now();
  for (let i = 0; i < 6; i++) {
    await tab(page, 'Big req 0-0').click();
    await tab(page, 'Big req 19-59').click();
  }
  const last = requestRow(page, 'Huge', 'Big req 19-59');
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await expect(last).toBeInViewport();
  expect(Date.now() - t0).toBeLessThan(10_000);
});
