import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { newMockState, startMockJira, type MockJiraState } from '../tests/helpers/mockJira';
import { emptyRepo, newBbState, startMockBitbucket, type MockBbState } from '../tests/helpers/mockBitbucket';

type Json = Record<string, any>;

let jira: MockJiraState;
let bb: MockBbState;
let jiraUrl = '';
let bbUrl = '';
let stops: (() => Promise<void>)[] = [];

const issue = (n: number) => ({ key: `PRJ-${n}`, summary: `Issue nomor ${n}`, status: { id: '1', name: 'Backlog', category: 'new' as const }, assignee: { accountId: 'me', displayName: 'Budi Tester' } });
const now = () => new Date().toISOString();
const tasksOf = async (request: APIRequestContext): Promise<Json[]> => ((await (await request.get('/api/task/bootstrap')).json()) as Json).tasks;

async function wipe(request: APIRequestContext) {
  for (const t of (await tasksOf(request)).filter((x) => !x.parentId)) await request.delete(`/api/task/tasks/${t.id}`);
  await request.delete('/api/task/notifications');
}
async function configureJira(request: APIRequestContext) {
  const r = await request.put('/api/task/settings', { data: { jira: { enabled: true, baseUrl: jiraUrl, email: jira.email, token: jira.token, autoSync: false } } });
  expect(r.ok(), await r.text()).toBe(true);
}
async function configureBitbucket(request: APIRequestContext) {
  const r = await request.put('/api/task/settings', { data: { bitbucket: { enabled: true, baseUrl: bbUrl, workspace: 'acme', repos: ['api'], email: bb.email, token: bb.token } } });
  expect(r.ok(), await r.text()).toBe(true);
}
async function open(page: Page) {
  await page.goto('/task');
  await expect(page.getByTestId('task-page')).toBeVisible();
}

test.describe('task: Bitbucket links (mock servers on 127.0.0.1)', () => {
  test.beforeAll(async ({ request }) => {
    jira = newMockState({ projectStatuses: { PRJ: [{ id: '1', name: 'Backlog', category: 'new' }] } });
    bb = newBbState();
    const j = await startMockJira(jira);
    const b = await startMockBitbucket(bb);
    jiraUrl = j.url;
    bbUrl = b.url;
    stops = [j.close, b.close];
  });
  test.afterAll(async ({ request }) => {
    await request.put('/api/task/settings', { data: { bitbucket: { enabled: false, token: null }, jira: { enabled: false, token: null } } });
    await wipe(request);
    await Promise.all(stops.map((s) => s()));
  });
  test.beforeEach(async ({ request }) => {
    await request.put('/api/task/settings', { data: { bitbucket: { enabled: false } } });
    await wipe(request);
    jira.token = 'mock-token-value-123';
    jira.issues = [issue(1), issue(2), issue(3)];
    bb.token = 'bb-token-value-456';
    bb.repos = {
      api: emptyRepo({
        prs: [
          { id: 11, title: 'PRJ-1 fix login', source: 'feature/login', updated: '2025-03-01T10:00:00Z', author: 'Siti', reviewers: [{ name: 'Budi', approved: true }, { name: 'Andi', approved: false }] },
          { id: 12, title: 'Unrelated cleanup', source: 'chore/cleanup', updated: '2025-03-01T11:00:00Z' },
        ],
        branches: [{ name: 'feature/PRJ-2-report', date: '2025-03-01T09:00:00Z' }],
        commits: { 11: [{ hash: 'abc1234def5678', message: 'Fix the login\n\nbody', author: 'Siti', date: '2025-03-01T09:30:00Z' }] },
      }),
      web: emptyRepo(),
    };
    bb.requests.length = 0;
  });

  test('configure Bitbucket in Settings (load repos, test), sync, and see the links', async ({ page, request }) => {
    await configureJira(request);
    await open(page);
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-tab-bitbucket').click();
    await expect(page.getByTestId('settings-tab-bitbucket')).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('bb-workspace').fill('acme');
    await page.getByTestId('bb-email').fill(bb.email);
    await page.getByTestId('bb-token').fill(bb.token);
    await page.locator('details summary').click();
    await page.getByTestId('bb-url').fill(bbUrl);
    await page.getByTestId('bb-test').click();
    await expect(page.getByTestId('bb-msg')).toHaveText('Terhubung sebagai Budi BB.');
    await page.getByTestId('bb-load').click();
    await expect(page.getByTestId('bb-repos')).toContainText('web');
    await page.getByTestId('bb-repos').getByLabel('api').check();
    await page.getByTestId('bb-enabled').check();
    await page.getByTestId('bb-save').click();
    await expect(page.getByTestId('bb-msg')).toHaveText('Pengaturan Bitbucket disimpan.');
    await expect(page.getByTestId('bb-token')).toHaveValue('');
    await expect(page.getByTestId('bitbucket-settings')).toContainText('Token tersimpan');
    expect(await page.content()).not.toContain(bb.token);
    await page.keyboard.press('Escape');
    await page.getByTestId('sync-btn').click();
    await expect(page.getByTestId('toast')).toContainText('Bitbucket: 1 PR dan 1 branch tertaut ke 2 task');
    await expect(page.getByTestId('task-row')).toHaveCount(3);
    expect(bb.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  test('task drawer shows pull requests, reviewers, commits and branches; the card shows the PR state', async ({ page, request }) => {
    await configureJira(request);
    await configureBitbucket(request);
    expect((await request.post('/api/task/sync')).ok()).toBe(true);
    await open(page);
    await page.getByTestId('task-row').filter({ hasText: 'PRJ-1' }).click();
    const d = page.getByTestId('task-drawer');
    await expect(d.getByTestId('pr-item')).toHaveCount(1);
    await expect(d.getByTestId('pr-state')).toHaveText('Open');
    await expect(d.getByRole('link', { name: 'PRJ-1 fix login' })).toHaveAttribute('href', 'https://bitbucket.org/acme/api/pull-requests/11');
    await expect(d.getByTestId('pr-item')).toContainText('feature/login → main');
    await expect(d.getByTestId('pr-item')).toContainText('✓ Budi');
    await expect(d.getByTestId('pr-item')).toContainText('Andi');
    await d.getByText('Commit (1)').click();
    await expect(d.getByTestId('pr-item')).toContainText('Fix the login');
    await expect(d.getByTestId('pr-item')).toContainText('abc1234');
    await d.getByTestId('drawer-close').click();
    await page.getByTestId('task-row').filter({ hasText: 'PRJ-2' }).click();
    await expect(page.getByTestId('task-drawer').getByTestId('branch-list')).toContainText('feature/PRJ-2-report');
    await expect(page.getByTestId('task-drawer').getByTestId('pr-item')).toHaveCount(0);
    await page.getByTestId('drawer-close').click();
    await page.getByTestId('task-row').filter({ hasText: 'PRJ-3' }).click();
    await expect(page.getByTestId('task-drawer').getByTestId('bb-section')).toHaveCount(0);
    await page.getByTestId('drawer-close').click();
    await page.getByTestId('view-board').click();
    await expect(page.getByTestId('task-card').filter({ hasText: 'PRJ-1' }).getByTestId('pr-badge')).toContainText('PR Open');
    await expect(page.getByTestId('task-card').filter({ hasText: 'PRJ-3' }).getByTestId('pr-badge')).toHaveCount(0);
  });

  test('new and merged pull requests reach the bell once; CSV carries PR links', async ({ page, request }) => {
    await configureJira(request);
    await configureBitbucket(request);
    await request.post('/api/task/sync');
    const api = bb.repos.api;
    api.prs[0] = { ...api.prs[0], state: 'MERGED', updated: now() };
    api.prs.push({ id: 13, title: 'PRJ-3 add export', source: 'feature/export', updated: now() });
    api.commits[13] = [{ hash: 'fedcba987654', message: 'Add export', author: 'Andi', date: now() }];
    await request.post('/api/task/sync');
    await request.post('/api/task/sync');
    const items = ((await (await request.get('/api/task/notifications')).json()) as Json).items.filter((n: Json) => n.kind.startsWith('pr-'));
    expect(items.map((n: Json) => n.kind).sort()).toEqual(['pr-merged', 'pr-new']);
    await page.goto('/test-api');
    await page.getByTestId('bell-btn').click();
    await expect(page.getByTestId('bell-list')).toContainText('Pull request baru');
    await expect(page.getByTestId('bell-list')).toContainText('Pull request di-merge');
    await page.getByTestId('bell-list').getByRole('button', { name: /di-merge/ }).click();
    await expect(page.getByTestId('task-drawer')).toBeVisible();
    await expect(page.getByTestId('task-drawer').getByTestId('pr-state')).toHaveText('Merged');
    await page.getByTestId('drawer-close').click();
    await page.getByTestId('csv-btn').click();
    await page.getByTestId('csv-all').check();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('csv-download').click()]);
    const csv = readFileSync(await download.path(), 'utf8');
    expect(csv).toContain('https://bitbucket.org/acme/api/pull-requests/11');
    expect(csv).toContain('https://bitbucket.org/acme/api/pull-requests/13');
  });

  test('a Bitbucket failure is reported but Jira data still updates', async ({ page, request }) => {
    await configureJira(request);
    await configureBitbucket(request);
    await open(page);
    bb.token = 'rotated';
    await page.getByTestId('sync-btn').click();
    await expect(page.getByTestId('toast')).toContainText('Sync sebagian gagal');
    await expect(page.getByTestId('toast')).toContainText('Autentikasi Bitbucket gagal');
    await expect(page.getByTestId('task-row')).toHaveCount(3);
    await expect(page.getByTestId('sync-status')).toHaveText('Sync gagal');
    bb.token = 'bb-token-value-456';
    await page.getByTestId('sync-btn').click();
    await expect(page.getByTestId('toast')).toContainText('Bitbucket: 1 PR');
    await expect(page.getByTestId('sync-status')).not.toHaveText('Sync gagal');
  });
});
