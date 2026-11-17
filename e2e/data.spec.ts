import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { DOWNLOADS, DUMMY_SECRET, MOCK, createEnv, lastMock, openDataSettings, openTestApi, resetData, sendAndWait } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetData(request);
  mkdirSync(DOWNLOADS, { recursive: true });
});

async function seed(request: import('@playwright/test').APIRequestContext) {
  const env = await createEnv(request, 'Mock Env', [{ key: 'base_url', value: MOCK }, { key: 'token', value: DUMMY_SECRET, type: 'secret' }]);
  const col = await (await request.post('/api/collections', { data: { name: 'Backup Col' } })).json();
  col.item = [{ id: 'req-backup', name: 'Echo via env', request: { method: 'GET', header: [], url: { raw: '{{base_url}}/echo?t={{token}}' } } }];
  await request.put(`/api/collections/${col.info._postman_id}`, { data: col });
  return { envId: env.id, colId: col.info._postman_id as string };
}

async function importFiles(page: Page, files: string[], strategy: 'merge' | 'overwrite' | 'replace' = 'merge') {
  await page.getByTestId('import-data-btn').click();
  await page.getByTestId('data-import-files').setInputFiles(files);
  await page.getByTestId('import-preview-btn').click();
  await expect(page.getByTestId('import-preview')).toBeVisible();
  await page.getByTestId(`strategy-${strategy}`).check();
}

test('Export all -> delete a collection and an environment -> import -> preview -> merge -> back and usable', async ({ page, request }) => {
  await seed(request);
  await openTestApi(page);
  await openDataSettings(page);
  const dl = page.waitForEvent('download');
  await page.getByTestId('export-all-btn').click();
  const d = await dl;
  expect(d.suggestedFilename()).toMatch(/^molebila-backup-\d{8}-\d{6}\.json$/);
  const file = path.join(DOWNLOADS, d.suggestedFilename());
  await d.saveAs(file);
  const text = readFileSync(file, 'utf8');
  const bundle = JSON.parse(text);
  expect(bundle).toMatchObject({ format: 'molebila-backup', version: 1, secretsIncluded: false, includes: ['collections', 'environments', 'globals', 'settings'] });
  expect(bundle.checksum).toMatch(/^sha256:/);
  expect(text).not.toContain(DUMMY_SECRET); // secrets OFF by default
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();

  // delete the collection and the environment in the UI
  await page.getByRole('button', { name: 'Collection actions: Backup Col' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete collection' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByTestId('collection-Backup Col')).toHaveCount(0);
  await page.getByTestId('env-select').selectOption('__manage__');
  await page.getByTestId('env-item-Mock Env').click();
  await page.getByTestId('env-delete').click();
  await page.getByTestId('env-delete-confirm').click();
  await page.getByTestId('env-close').click();
  await expect(page.getByTestId('env-select').locator('option', { hasText: 'Mock Env' })).toHaveCount(0);

  // import
  await openDataSettings(page);
  await importFiles(page, [file], 'merge');
  await expect(page.getByTestId('import-count-collections')).toContainText('1 new');
  await expect(page.getByTestId('import-count-environments')).toContainText('1 new');
  await page.getByTestId('import-apply').click();
  await expect(page.getByTestId('import-result')).toContainText('Import complete');
  await page.getByTestId('import-done').click();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();

  // back without a page reload, and usable through the restored environment
  await expect(page.getByTestId('collection-Backup Col')).toBeVisible();
  await page.getByTestId('request-Echo via env').click();
  await page.getByTestId('env-select').selectOption({ label: 'Mock Env' });
  await sendAndWait(page);
  await expect(page.getByTestId('resp-status')).toHaveText('200 OK');
  expect((await lastMock()).url).toBe('/echo?t='); // secret was exported as "" (secrets OFF)
});

test('Replace requires typing REPLACE; linked tab becomes detached; backups list + restore', async ({ page, request }) => {
  const { colId } = await seed(request);
  // a file with a changed version of the same collection (same id)
  const exp = await (await request.get('/api/data/export?secrets=1')).json();
  exp.data.collections[0].item[0].name = 'Replaced request';
  exp.data.collections[0].item[0].request.url.raw = `${MOCK}/replaced`;
  delete exp.checksum; // edited by hand: the importer warns but allows proceeding
  const file = path.join(DOWNLOADS, 'replace-test.json');
  writeFileSync(file, JSON.stringify(exp, null, 2));

  await openTestApi(page);
  await page.getByTestId('request-Echo via env').click();
  await expect(page.getByTestId('url-input')).toHaveValue('{{base_url}}/echo?t={{token}}');

  await openDataSettings(page);
  await importFiles(page, [file], 'replace');
  await expect(page.getByTestId('import-warnings')).toContainText('checksum');
  await expect(page.getByTestId('import-item-status').first()).toHaveText('Conflict');
  await expect(page.getByTestId('import-apply')).toBeDisabled();
  await page.getByTestId('replace-confirm').fill('replace');
  await expect(page.getByTestId('import-apply')).toBeDisabled();
  await page.getByTestId('replace-confirm').fill('REPLACE');
  await expect(page.getByTestId('import-apply')).toBeEnabled();
  await page.getByTestId('import-apply').click();
  await expect(page.getByTestId('import-result')).toContainText('backup');
  await page.getByTestId('import-done').click();

  // backups list shows the snapshot
  await expect(page.getByTestId('backup-row')).toHaveCount(1);
  await expect(page.getByTestId('backup-row')).toContainText(/pre-import-\d{8}-\d{6}/);
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();

  // the open tab was linked to a replaced item: detached, draft kept, page still works
  const tab = page.getByTestId('request-tab').filter({ hasText: 'Echo via env' });
  await expect(tab.getByTestId('detached-badge')).toBeVisible();
  await expect(page.getByTestId('url-input')).toHaveValue('{{base_url}}/echo?t={{token}}');
  await expect(page.getByTestId('request-Replaced request')).toBeVisible();
  await page.getByTestId('url-input').fill(`${MOCK}/still-works`);
  await sendAndWait(page);
  await expect(page.getByTestId('resp-status')).toHaveText('200 OK');

  // restore the snapshot
  await openDataSettings(page);
  await page.getByTestId('backup-restore').click();
  await expect(page.getByTestId('import-preview')).toBeVisible();
  await expect(page.getByTestId('strategy-replace')).toBeChecked();
  await page.getByTestId('replace-confirm').fill('REPLACE');
  await page.getByTestId('import-apply').click();
  await expect(page.getByTestId('import-result')).toContainText('Import complete');
  await page.getByTestId('import-done').click();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('request-Echo via env')).toBeVisible();
  await expect(page.getByTestId('request-Replaced request')).toHaveCount(0);
  const cols = (await (await request.get('/api/collections')).json()).collections;
  expect(cols.map((c: any) => c.info._postman_id)).toEqual([colId]);
});

test('Postman-compatible ZIP export -> import round trip', async ({ page, request }) => {
  const { colId, envId } = await seed(request);
  await openTestApi(page);
  await openDataSettings(page);
  await page.getByTestId('export-customize-btn').click();
  await expect(page.getByTestId('export-customize')).toContainText('Collections');
  await page.getByTestId('export-format').selectOption('zip');
  await page.getByTestId('export-secrets').check();
  await expect(page.getByTestId('export-secrets-warning')).toBeVisible();
  const dl = page.waitForEvent('download');
  await page.getByTestId('export-custom-btn').click();
  const d = await dl;
  expect(d.suggestedFilename()).toMatch(/\.zip$/);
  const file = path.join(DOWNLOADS, d.suggestedFilename());
  await d.saveAs(file);
  const entries = Object.keys(unzipSync(readFileSync(file))).sort();
  expect(entries).toContain('globals.json');
  expect(entries.some((e) => e.startsWith('collections/') && e.endsWith('.postman_collection.json'))).toBe(true);
  expect(entries.some((e) => e.startsWith('environments/'))).toBe(true);
  expect(entries.some((e) => /settings|workspace|log/i.test(e))).toBe(false);

  await request.delete(`/api/collections/${colId}`);
  await request.delete(`/api/environments/${envId}`);
  await importFiles(page, [file], 'merge');
  await page.getByTestId('import-apply').click();
  await expect(page.getByTestId('import-result')).toBeVisible();
  await page.getByTestId('import-done').click();
  await page.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('collection-Backup Col')).toBeVisible();
  const envs = (await (await request.get('/api/environments')).json()).environments;
  expect(envs.map((e: any) => e.id)).toEqual([envId]);
  // secret included this time -> request resolves the token
  await page.getByTestId('request-Echo via env').click();
  await page.getByTestId('env-select').selectOption({ label: 'Mock Env' });
  await sendAndWait(page);
  expect((await lastMock()).url).toBe(`/echo?t=${DUMMY_SECRET}`);
});

test('invalid file gives a friendly error in the preview', async ({ page }) => {
  const file = path.join(DOWNLOADS, 'broken.json');
  writeFileSync(file, '{ not json');
  await openTestApi(page);
  await openDataSettings(page);
  await page.getByTestId('import-data-btn').click();
  await page.getByTestId('data-import-files').setInputFiles(file);
  await page.getByTestId('import-preview-btn').click();
  await expect(page.getByTestId('import-warnings')).toContainText('not valid JSON');
  await expect(page.getByTestId('import-apply')).toBeDisabled();
});
