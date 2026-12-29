import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';

/** Local mock OpenSearch on 127.0.0.1 (no public internet). Records every search body. */
let server: Server;
let url = '';
const searches: any[] = [];

test.beforeAll(async ({ request }) => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.includes('/_mapping')) {
        res.end(JSON.stringify({ 'logs-1': { mappings: { properties: { message: { type: 'text' }, level: { type: 'keyword' }, service: { type: 'keyword' }, '@timestamp': { type: 'date' } } } } }));
        return;
      }
      const body = raw ? JSON.parse(raw) : {};
      searches.push(body);
      if (body.aggs?.services) {
        res.end(JSON.stringify({ hits: { total: { value: 0, relation: 'eq' }, hits: [] }, aggregations: { services: { buckets: [{ key: 'orders', doc_count: 15 }, { key: 'billing', doc_count: 13 }], sum_other_doc_count: 0 } } }));
        return;
      }
      if (body.aggs) {
        const min = body.aggs.trend.date_histogram.extended_bounds.min as number;
        res.end(
          JSON.stringify({
            hits: { total: { value: 28, relation: 'eq' }, hits: [] },
            aggregations: {
              trend: { buckets: Array.from({ length: 7 }, (_, i) => ({ key: min + i * 86_400_000, doc_count: (i + 1) * 1 })) },
              groups: { buckets: [{ key: 'Connection refused', doc_count: 20 }, { key: 'NPE in OrderService', doc_count: 8 }], sum_other_doc_count: 0 },
            },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          hits: {
            total: { value: 2, relation: 'eq' },
            hits: [
              { _id: 'a', _index: 'logs-1', _source: { message: 'Connection refused to db', level: 'ERROR', service: 'orders', '@timestamp': '2025-01-01T10:00:00Z' } },
              { _id: 'b', _index: 'logs-1', _source: { message: 'NPE in OrderService', level: 'ERROR', service: 'billing', '@timestamp': '2025-01-01T09:00:00Z' } },
            ],
          },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const r = await request.put('/api/inspector/clusters', {
    data: {
      clusters: [
        { id: 'prod', name: 'Prod', url, index: 'logs-*' },
        { id: 'stg', name: 'Staging', url, index: 'logs-*' },
      ],
    },
  });
  expect(r.ok(), await r.text()).toBe(true);
});

test.afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

test('one Server Monitoring app in the switcher; old Inspector and Discover URLs redirect', async ({ page }) => {
  await page.goto('/server-monitoring');
  await page.getByTestId('app-switcher-trigger').click();
  await expect(page.getByTestId('switch-task')).toBeVisible();
  await expect(page.getByTestId('switch-inspector')).toHaveCount(0);
  await expect(page.getByTestId('switch-discover')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.goto('/inspector?cluster=prod');
  await expect(page).toHaveURL(/\/server-monitoring\?cluster=prod/);
  await page.goto('/inspector/discover?cluster=prod');
  await expect(page).toHaveURL(/\/server-monitoring\/discover\?cluster=prod/);
});
test('dashboard shows trend + groups, clusters in a dropdown, bars link to Discover', async ({ page }) => {
  await page.goto('/server-monitoring');
  await expect(page.getByTestId('trend-bar')).toHaveCount(7);
  await expect(page.getByTestId('total-errors')).toContainText('28 errors');
  await expect(page.getByTestId('group-bar')).toHaveCount(2);
  const select = page.getByLabel('Cluster', { exact: true });
  await expect(select.locator('option')).toHaveText(['Prod', 'Staging']);
  await select.selectOption('stg');
  await expect(page).toHaveURL(/cluster=stg/);

  // errors by service widget -> Discover filtered on that service
  await expect(page.getByTestId('service-bar')).toHaveCount(2);
  await expect(page.getByTestId('service-bar').first()).toContainText('orders');
  await expect(page.getByTestId('service-bar').first()).toContainText('15');

  // trend bar -> Discover with that day and the error filter
  await page.getByTestId('trend-bar').nth(2).click();
  await expect(page).toHaveURL(/\/server-monitoring\/discover\?cluster=stg&from=\d+&to=\d+/);
  await expect(page.getByTestId('filter-chips')).toContainText('level:');
  await expect(page.getByTestId('row')).toHaveCount(2);

  // service bar -> Discover
  await page.goto('/server-monitoring?cluster=prod');
  await page.getByTestId('service-bar').first().click();
  await expect(page.getByTestId('filter-chips')).toContainText('service: orders');
  await page.goto('/server-monitoring?cluster=prod');

  // group bar -> Discover filtered on that message
  await page.goto('/server-monitoring?cluster=prod');
  await page.getByTestId('group-bar').first().click();
  await expect(page).toHaveURL(/\/server-monitoring\/discover/);
  await expect(page.getByTestId('filter-chips')).toContainText('message.keyword: Connection refused');
  const last = searches.at(-1);
  expect(JSON.stringify(last.query)).toContain('"message.keyword":"Connection refused"');
});

test('discover: one column by default, pick columns, sort, filter, save filter locally', async ({ page }) => {
  await page.goto('/server-monitoring/discover?cluster=prod');
  await expect(page.getByTestId('row')).toHaveCount(2);
  await expect(page.getByTestId('selected-columns').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('results').locator('thead th')).toHaveCount(2); // expander + message
  await expect(page.getByTestId('results').getByRole('button', { name: 'message', exact: false }).first()).toBeVisible();

  // add a column from the field list; persisted after reload
  await page.getByTestId('available-fields').getByRole('button', { name: /service/ }).click();
  await expect(page.getByTestId('selected-columns').locator('li')).toHaveCount(2);
  await page.reload();
  await expect(page.getByTestId('selected-columns').locator('li')).toHaveCount(2);

  // order: click a header
  await page.getByTitle('Sort by service').click();
  await expect.poll(() => JSON.stringify(searches.at(-1).sort)).toContain('"service":{"order":"asc"');
  await page.getByTitle('Sort by service').click();
  await expect.poll(() => JSON.stringify(searches.at(-1).sort)).toContain('"service":{"order":"desc"');

  // filter
  await page.getByLabel('Filter field').fill('service');
  await page.getByLabel('Filter value').fill('orders');
  await page.getByRole('button', { name: 'Add filter' }).click();
  await expect(page.getByTestId('filter-chips')).toContainText('service: orders');
  expect(JSON.stringify(searches.at(-1).query)).toContain('"service":"orders"');

  // save + reuse
  page.once('dialog', (d) => d.accept('only orders'));
  await page.getByRole('button', { name: 'Save filter' }).click();
  await page.getByRole('button', { name: /Remove filter service: orders/ }).click();
  await expect(page.getByTestId('filter-chips')).toHaveCount(0);
  await page.getByLabel('Saved filters').selectOption({ label: 'only orders' });
  await expect(page.getByTestId('filter-chips')).toContainText('service: orders');
  await page.reload();
  await expect(page.getByLabel('Saved filters').locator('option')).toContainText(['Saved filters (1)', 'only orders']);
});
