import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { MOCK, openTestApi, resetData } from './helpers';

const req = (id: string, name: string) => ({ id, name, request: { method: 'GET', header: [], url: { raw: `${MOCK}/echo?${id}` } } });

test.beforeEach(async ({ request }) => {
  await resetData(request);
  const col = await (await request.post('/api/collections', { data: { name: 'EDPP' } })).json();
  col.variable = [{ key: 'base', value: MOCK }];
  col.item = [{ id: 'f-voucher', name: 'Voucher', item: [req('r-1', 'Inquiry'), req('r-2', 'Suspend')] }, req('r-3', 'Health')];
  await request.put(`/api/collections/${col.info._postman_id}`, { data: col });
});

test('folder "..." menu exports the folder as a Postman collection that imports back', async ({ page, request }) => {
  await openTestApi(page);
  await page.getByRole('button', { name: 'Folder actions: Voucher' }).click();
  const dl = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export' }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toBe('EDPP_-_Voucher.postman_collection.json');
  await expect(page.getByTestId('notice')).toContainText('Exported folder "Voucher"');
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(doc.info.name).toBe('EDPP - Voucher');
  expect(doc.variable).toEqual([{ key: 'base', value: MOCK }]);
  expect(doc.item).toHaveLength(1);
  expect(doc.item[0].name).toBe('Voucher');
  expect(doc.item[0].item.map((i: { name: string }) => i.name)).toEqual(['Inquiry', 'Suspend']);
  // Round trip: the exported file is a valid collection for the import endpoint.
  const imported = await request.post('/api/collections/import', { data: { data: doc } });
  expect(imported.ok()).toBe(true);
});
