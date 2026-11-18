import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const MOCK = 'http://127.0.0.1:3918';
export const DATA = path.resolve('.tmp-e2e', 'data');

export interface MockRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

export async function mockRequests(): Promise<MockRequest[]> {
  return (await fetch(`${MOCK}/__requests`)).json();
}
export async function lastMock(): Promise<MockRequest> {
  const all = await mockRequests();
  return all[all.length - 1];
}
export async function clearMock() {
  await fetch(`${MOCK}/__requests`, { method: 'DELETE' });
}

/** Remove all collections, environments, globals and the workspace through the app API. */
export async function resetData(request: APIRequestContext) {
  const cols = (await (await request.get('/api/collections')).json()).collections as any[];
  for (const c of cols) await request.delete(`/api/collections/${c.info._postman_id}`);
  const envs = (await (await request.get('/api/environments')).json()).environments as any[];
  for (const e of envs) await request.delete(`/api/environments/${e.id}`);
  await request.put('/api/globals', { data: { values: [] } });
  await request.delete('/api/workspace');
  await request.put('/api/settings', { data: { general: { autoSaveToCollection: false, autoRevealActiveRequest: true }, logging: { enabled: true, maxEntries: 500, maxBytes: 20 * 1024 * 1024, storeSensitive: false } } });
  await request.delete('/api/logs');
  const backups = (await (await request.get('/api/data/backups')).json()).backups as any[];
  for (const b of backups) await request.delete(`/api/data/backups/${b.id}`);
  await clearMock();
}

export const DOWNLOADS = path.resolve('artifacts', 'downloads');

/** Gear -> "Workspace settings…" (the gear opens a menu since the header restructure). */
export async function openSettings(page: Page) {
  await page.getByTestId('settings-btn').click();
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
}
/** Open Settings > Data. */
export async function openDataSettings(page: Page) {
  await openSettings(page);
  await page.getByTestId('settings-nav-data').click();
  await expect(page.getByTestId('row-export')).toBeVisible();
  await expect(page.getByTestId('settings-nav-data')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('settings-nav-general')).not.toHaveAttribute('aria-current', 'page');
}

export const DUMMY_SECRET = 'dummy-secret-123';

export async function createEnv(request: APIRequestContext, name: string, values: { key: string; value: string; type?: string; enabled?: boolean }[]) {
  const r = await request.post('/api/environments', { data: { name, values: values.map((v) => ({ type: 'default', enabled: true, ...v })) } });
  expect(r.status()).toBe(201);
  return (await r.json()) as { id: string; name: string };
}

/** Create a collection containing one GET request; returns ids. */
export async function createCollectionWithRequest(request: APIRequestContext, name: string, reqName: string, url: string) {
  const col = await (await request.post('/api/collections', { data: { name } })).json();
  col.item = [{ id: 'req-1', name: reqName, request: { method: 'GET', header: [], url: { raw: url } } }];
  const saved = await (await request.put(`/api/collections/${col.info._postman_id}`, { data: col })).json();
  return { id: saved.info._postman_id as string, file: path.join(DATA, 'collections', `${saved.info._postman_id}.json`) };
}

export const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
export const workspaceFile = () => path.join(DATA, 'workspace.json');
export const readWorkspace = () => (existsSync(workspaceFile()) ? readJson(workspaceFile()) : null);

export async function waitSaved(page: Page) {
  await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-state', 'saved');
}

export async function openTestApi(page: Page) {
  await page.goto('/test-api');
  await expect(page.getByTestId('test-api-page')).toBeVisible();
}

/** Click Send and wait for the proxy round-trip and the rendered result. */
export async function sendAndWait(page: Page) {
  const done = page.waitForResponse((r) => r.url().endsWith('/api/proxy'));
  await page.getByTestId('send-btn').click();
  await done;
  await expect(page.getByTestId('send-btn')).toHaveText('Send');
  await expect(page.getByTestId('resp-status').or(page.getByTestId('resp-error'))).toBeVisible();
}

/** Request sub-tab (Params, Authorization, Headers, Body, CORS Check, Settings); names may carry a count badge. */
export function reqTab(page: Page, name: string) {
  return page.getByRole('region', { name: 'Request builder' }).getByRole('tab', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
}
