import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { MOCK, createCollectionWithRequest, openTestApi, readJson, readWorkspace, reqTab, resetData, waitSaved, workspaceFile } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetData(request);
});

/** Make several unsaved edits across two tabs. */
async function makeEdits(page: Page) {
  await page.getByTestId('url-input').fill(`${MOCK}/echo?draft=1`);
  await page.getByLabel('HTTP method').selectOption('PUT');
  await reqTab(page, 'Headers').click();
  await page.getByLabel('Header key 1', { exact: true }).fill('X-Draft');
  await page.getByLabel('Header value 1', { exact: true }).fill('kept');
  await reqTab(page, 'Body').click();
  await page.getByLabel('raw', { exact: true }).check();
  await page.getByTestId('raw-body').fill('{"draft":true}');
  await page.getByTestId('new-tab').click();
  await page.getByTestId('url-input').fill(`${MOCK}/second-tab`);
  await page.getByTestId('request-tab').first().click(); // first tab active
}

async function expectEditsIntact(page: Page) {
  await expect(page.getByTestId('request-tab')).toHaveCount(2);
  await expect(page.getByTestId('request-tab').first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('url-input')).toHaveValue(`${MOCK}/echo?draft=1`);
  await expect(page.getByLabel('HTTP method')).toHaveValue('PUT');
  await reqTab(page, 'Headers').click();
  await expect(page.getByLabel('Header key 1', { exact: true })).toHaveValue('X-Draft');
  await expect(page.getByLabel('Header value 1', { exact: true })).toHaveValue('kept');
  await reqTab(page, 'Body').click();
  await expect(page.getByTestId('raw-body')).toHaveValue('{"draft":true}');
  await page.getByTestId('request-tab').nth(1).click();
  await expect(page.getByTestId('url-input')).toHaveValue(`${MOCK}/second-tab`);
}

test('edits survive clicking Home and coming back (no blocking dialog)', async ({ page }) => {
  let dialogs = 0;
  page.on('dialog', (d) => {
    dialogs++;
    void d.dismiss();
  });
  await openTestApi(page);
  await makeEdits(page);
  await page.getByTestId('back-home').click(); // immediately, without waiting for the debounce
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('greeting')).toBeVisible();
  await page.getByTestId('menu-test-api').click();
  await expectEditsIntact(page);
  expect(dialogs).toBe(0);
});

test('edits survive the browser Back button', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('menu-test-api').click();
  await expect(page).toHaveURL(/\/test-api$/);
  await makeEdits(page);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/test-api$/);
  await expectEditsIntact(page);
});

test('edits survive a page reload and are on disk in data/workspace.json', async ({ page }) => {
  await openTestApi(page);
  await makeEdits(page);
  await waitSaved(page);
  await expect(page.getByTestId('autosave-status')).toHaveText(/^All changes saved · \d{2}:\d{2}:\d{2}$/);
  const ws = readWorkspace();
  expect(ws.tabs.map((t: any) => t.url)).toEqual([`${MOCK}/echo?draft=1`, `${MOCK}/second-tab`]);
  await page.reload();
  await expectEditsIntact(page);
});

test('edits survive closing the page and reopening it (same browser, and a brand-new browser profile)', async ({ page, context, browser }) => {
  await openTestApi(page);
  await makeEdits(page);
  await waitSaved(page);
  await page.close();

  const again = await context.newPage();
  await openTestApi(again);
  await expectEditsIntact(again);
  await again.close();

  // New context = empty localStorage: restored from the server copy (data/workspace.json).
  const fresh = await browser.newContext();
  const p = await fresh.newPage();
  await openTestApi(p);
  // The previous page ended with the 2nd tab active and closed immediately: the flush on close
  // must have delivered that newest state to the server.
  await expect(p.getByTestId('request-tab')).toHaveCount(2);
  await expect(p.getByTestId('request-tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(p.getByTestId('url-input')).toHaveValue(`${MOCK}/second-tab`);
  // this profile has no local mirror, so the state above came from the server copy
  expect(await p.evaluate(() => localStorage.getItem('molebila.workspace.v1'))).toBeNull();
  await p.getByTestId('request-tab').first().click();
  await expectEditsIntact(p);
  await fresh.close();
});

test('orange dot + status indicator; explicit Save (Ctrl/Cmd+S) writes the collection and clears the dot', async ({ page, request }) => {
  const col = await createCollectionWithRequest(request, 'Dot Col', 'Saved req', `${MOCK}/original`);
  await openTestApi(page);
  await page.getByTestId('request-Saved req').click();
  const tab = page.getByTestId('request-tab').filter({ hasText: 'Saved req' });
  await expect(tab.getByTestId('dirty-dot')).toHaveCount(0);

  await page.getByTestId('url-input').fill(`${MOCK}/edited`);
  await expect(tab.getByTestId('dirty-dot')).toBeVisible();
  await expect(page.getByTestId('autosave-status')).toHaveText('Saving…');
  await waitSaved(page);
  // auto-save (default) does NOT touch the collection file
  expect(readJson(col.file).item[0].request.url.raw).toBe(`${MOCK}/original`);

  await page.keyboard.press('ControlOrMeta+s');
  await expect(tab.getByTestId('dirty-dot')).toHaveCount(0);
  await expect.poll(() => readJson(col.file).item[0].request.url.raw).toBe(`${MOCK}/edited`);
});

test('"Auto-save changes into collection": OFF leaves the file untouched, ON writes it', async ({ page, request }) => {
  const col = await createCollectionWithRequest(request, 'Toggle Col', 'Toggle req', `${MOCK}/v0`);
  const before = readFileSync(col.file, 'utf8');
  await openTestApi(page);
  await page.getByTestId('request-Toggle req').click();

  // OFF (default)
  await page.getByTestId('settings-btn').click();
  await expect(page.getByTestId('autosave-collection-toggle')).not.toBeChecked();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('url-input').fill(`${MOCK}/v1-off`);
  await waitSaved(page);
  await page.waitForTimeout(1500); // longer than the collection debounce
  expect(readFileSync(col.file, 'utf8')).toBe(before);
  await expect(page.getByTestId('dirty-dot')).toBeVisible();

  // ON
  await page.getByTestId('settings-btn').click();
  await page.getByTestId('autosave-collection-toggle').check();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(() => readJson(col.file).item[0].request.url.raw).toBe(`${MOCK}/v1-off`); // pending draft synced
  await page.getByTestId('url-input').fill(`${MOCK}/v2-on`);
  await expect.poll(() => readJson(col.file).item[0].request.url.raw).toBe(`${MOCK}/v2-on`);
  await expect(page.getByTestId('dirty-dot')).toHaveCount(0);
  expect(readJson(col.file).info.schema).toContain('v2.1.0');

  // the setting itself is part of the auto-saved session
  await waitSaved(page);
  await page.reload();
  await page.getByTestId('settings-btn').click();
  await expect(page.getByTestId('autosave-collection-toggle')).toBeChecked();
  await page.getByTestId('autosave-collection-toggle').uncheck();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await waitSaved(page);
  const afterOn = readFileSync(col.file, 'utf8');
  await page.getByTestId('url-input').fill(`${MOCK}/v3-off-again`);
  await waitSaved(page);
  await page.waitForTimeout(1500);
  expect(readFileSync(col.file, 'utf8')).toBe(afterOn);
});

test('two browser tabs: a newer revision from the other tab shows a non-blocking notice', async ({ context }) => {
  const a = await context.newPage();
  await openTestApi(a);
  await waitIdle(a);
  const b = await context.newPage();
  await openTestApi(b);
  await waitIdle(b);

  await b.getByTestId('url-input').fill(`${MOCK}/from-tab-b`);
  await waitSaved(b);
  await expect(a.getByTestId('workspace-notice')).toContainText('another browser tab');

  // last write wins: A writes over B, and A is told about the conflict
  await a.getByTestId('url-input').fill(`${MOCK}/from-tab-a`);
  await waitSaved(a);
  await expect(a.getByTestId('workspace-notice').filter({ hasText: 'newer revision from another tab or window' })).toBeVisible();
  expect(readWorkspace().tabs[0].url).toBe(`${MOCK}/from-tab-a`);
  // the page stays usable (notice is not blocking)
  await a.getByTestId('url-input').fill(`${MOCK}/still-usable`);
  await expect(a.getByTestId('url-input')).toHaveValue(`${MOCK}/still-usable`);
});

async function waitIdle(page: Page) {
  // restore finished = status no longer depends on the initial server fetch
  await expect(page.getByTestId('autosave-status')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

test('corrupted data/workspace.json: fresh start, one-time notice, .bak kept', async ({ page }) => {
  mkdirSync(path_dirname(workspaceFile()), { recursive: true });
  writeFileSync(workspaceFile(), '{"version":1, corrupted');
  await openTestApi(page);
  await expect(page.getByTestId('workspace-notice')).toContainText('workspace.json.bak');
  expect(existsSync(`${workspaceFile()}.bak`)).toBe(true);
  await expect(page.getByTestId('url-input')).toHaveValue('');
  await page.getByTestId('url-input').fill(`${MOCK}/after-corruption`);
  await waitSaved(page);
  await page.reload();
  await expect(page.getByTestId('workspace-notice')).toHaveCount(0);
  await expect(page.getByTestId('url-input')).toHaveValue(`${MOCK}/after-corruption`);
});

test('corrupted localStorage mirror does not crash the page', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('molebila.workspace.v1', '{{{not json'));
  await openTestApi(page);
  await expect(page.getByTestId('workspace-notice')).toContainText('could not be restored');
  expect(await page.evaluate(() => localStorage.getItem('molebila.workspace.v1.bak'))).toBe('{{{not json');
  await expect(page.getByTestId('url-input')).toBeVisible();
});

test('Clear workspace (with confirmation) resets drafts', async ({ page }) => {
  await openTestApi(page);
  await makeEdits(page);
  await waitSaved(page);
  await page.getByTestId('settings-btn').click();
  await page.getByTestId('clear-workspace').click();
  await expect(page.getByRole('dialog', { name: 'Clear workspace' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Clear workspace' }).getByRole('button', { name: 'Clear workspace' }).click();
  await expect(page.getByTestId('request-tab')).toHaveCount(1);
  await expect(page.getByTestId('url-input')).toHaveValue('');
  await waitSaved(page);
  await page.reload();
  await expect(page.getByTestId('request-tab')).toHaveCount(1);
  await expect(page.getByTestId('url-input')).toHaveValue('');
});

function path_dirname(p: string) {
  return p.slice(0, p.lastIndexOf('/'));
}
