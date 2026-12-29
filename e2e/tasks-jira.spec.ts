import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { adfDoc, newMockState, startMockJira, type MockIssue, type MockJiraState } from '../tests/helpers/mockJira';

type Json = Record<string, any>;

let state: MockJiraState;
let jiraUrl = '';
let stopMock: () => Promise<void> = async () => {};

const STATUSES = [
  { id: '1', name: 'Backlog', category: 'new' as const },
  { id: '2', name: 'In Review', category: 'indeterminate' as const },
  { id: '3', name: 'Selesai', category: 'done' as const },
];
const issue = (n: number, o: Partial<MockIssue> = {}): MockIssue => ({
  key: `PRJ-${n}`, summary: `Issue nomor ${n}`, status: { id: '1', name: 'Backlog', category: 'new' }, assignee: { accountId: 'me', displayName: 'Budi Tester' }, ...o,
});
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthDay = (day: number) => {
  const n = new Date();
  return ymd(new Date(n.getFullYear(), n.getMonth(), day));
};

async function wipe(request: APIRequestContext) {
  const boot = (await (await request.get('/api/task/bootstrap')).json()) as Json;
  for (const t of boot.tasks.filter((x: Json) => !x.parentId)) await request.delete(`/api/task/tasks/${t.id}`);
  await request.delete('/api/task/notifications');
}
const tasksOf = async (request: APIRequestContext): Promise<Json[]> => ((await (await request.get('/api/task/bootstrap')).json()) as Json).tasks;
async function configure(request: APIRequestContext, over: Json = {}) {
  const r = await request.put('/api/task/settings', {
    data: { jira: { enabled: true, baseUrl: jiraUrl, email: state.email, token: state.token, autoSync: false, ...over } },
  });
  expect(r.ok(), await r.text()).toBe(true);
}
async function open(page: Page) {
  await page.goto('/task');
  await expect(page.getByTestId('task-page')).toBeVisible();
}
async function syncUi(page: Page) {
  await page.getByTestId('sync-btn').click();
  await expect(page.getByTestId('toast')).toBeVisible();
}

test.describe('task: Jira sync (mock server on 127.0.0.1)', () => {
  test.beforeAll(async ({ request }) => {
    state = newMockState({ projectStatuses: { PRJ: STATUSES } });
    const srv = await startMockJira(state);
    jiraUrl = srv.url;
    stopMock = srv.close;
  });
  test.afterAll(async ({ request }) => {
    await request.put('/api/task/settings', { data: { jira: { enabled: false, token: null } } });
    await wipe(request);
    await stopMock();
  });
  test.beforeEach(async ({ request }) => {
    await wipe(request);
    state.token = 'mock-token-value-123';
    state.issues = [
      issue(1, { priority: 'High', duedate: monthDay(12), labels: ['be'], description: adfDoc('Perbaiki login'), status: { id: '2', name: 'In Review', category: 'indeterminate' } }),
      issue(2),
      issue(3, { status: { id: '3', name: 'Selesai', category: 'done' } }),
    ];
    state.comments = { 'PRJ-1': [{ id: '77', author: 'Siti', created: '2025-02-01T10:00:00.000+0000', text: 'Sudah saya cek' }] };
    state.requests.length = 0;
    delete state.failSearch;
  });

  test('configure in Settings, test the connection, sync, and see Jira tasks', async ({ page, request }) => {
    await request.put('/api/task/settings', { data: { jira: { enabled: false, baseUrl: '', email: '', token: null } } });
    await open(page);
    await expect(page.getByTestId('sync-btn')).toHaveCount(0);
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-tab-jira').click();
    await expect(page.getByTestId('settings-tab-jira')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('settings-tab-umum')).toHaveAttribute('aria-selected', 'false');
    await page.getByTestId('jira-enabled').check();
    await page.getByTestId('jira-url').fill(jiraUrl);
    await page.getByTestId('jira-email').fill(state.email);
    await page.getByTestId('jira-token').fill(state.token);
    await expect(page.getByTestId('jira-token')).toHaveAttribute('type', 'password');
    await page.getByTestId('jira-test').click();
    await expect(page.getByTestId('jira-msg')).toHaveText('Terhubung sebagai Budi Tester.');
    // after saving, the field is empty again and the token is never in the page
    await expect(page.getByTestId('jira-token')).toHaveValue('');
    await expect(page.getByTestId('jira-settings')).toContainText('Token tersimpan');
    expect(await page.content()).not.toContain(state.token);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('mock-token');
    const saved = JSON.stringify(await (await request.get('/api/task/bootstrap')).json());
    expect(saved).not.toContain(state.token);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sync-btn')).toBeVisible();
    await syncUi(page);
    await expect(page.getByTestId('toast')).toContainText('3 baru');
    await expect(page.getByTestId('task-row')).toHaveCount(3);
    const row = page.getByTestId('task-row').filter({ hasText: 'PRJ-1' });
    await expect(row).toContainText('Issue nomor 1');
    await expect(row).toContainText('In Review');
    await expect(row).toContainText('Budi Tester');
    await expect(row.getByTestId('priority')).toContainText('High');
    await expect(row.getByRole('checkbox')).toBeDisabled();
    await expect(page.getByTestId('sync-status')).toContainText('Sync');
    expect(state.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  test('removing the token switches sync off; typing a new token brings it back', async ({ page, request }) => {
    await configure(request);
    await request.post('/api/task/jira/sync');
    await open(page);
    await expect(page.getByTestId('sync-btn')).toBeVisible();
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-tab-jira').click();
    await page.getByTestId('jira-token-clear').click();
    await expect(page.getByTestId('jira-msg')).toContainText('Token Jira dihapus');
    await expect(page.getByTestId('jira-token-clear')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sync-btn')).toHaveCount(0);
    expect(((await (await request.get('/api/task/settings')).json()) as Json).jira).toMatchObject({ enabled: false, hasToken: false });
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-tab-jira').click();
    await page.getByTestId('jira-enabled').check();
    await page.getByTestId('jira-save').click();
    await expect(page.getByTestId('jira-msg')).toContainText('Lengkapi URL, email, dan token Jira');
    await page.getByTestId('jira-token').fill(state.token);
    await page.getByTestId('jira-save').click();
    await expect(page.getByTestId('jira-msg')).toHaveText('Pengaturan Jira disimpan.');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sync-btn')).toBeVisible();
  });

  test('Jira task drawer is read-only for Jira fields, keeps local note, loads Jira comments lazily', async ({ page, request }) => {
    await configure(request);
    await request.post('/api/task/jira/sync');
    await open(page);
    await page.getByTestId('task-row').filter({ hasText: 'PRJ-1' }).click();
    const d = page.getByTestId('task-drawer');
    await expect(d.getByTestId('drawer-key')).toHaveText('PRJ-1');
    await expect(d.getByTestId('drawer-title')).toBeDisabled();
    await expect(d.getByTestId('drawer-status')).toHaveCount(0);
    await expect(d.getByTestId('drawer-priority')).toHaveCount(0);
    await expect(d.getByTestId('drawer-due')).toHaveCount(0);
    await expect(d.getByRole('link', { name: /Buka di Jira/ })).toHaveAttribute('href', `${jiraUrl}/browse/PRJ-1`);
    await expect(d.getByText('Perbaiki login')).toBeVisible();
    await expect(d.getByTestId('comment')).toContainText('Sudah saya cek');
    await expect(d.getByTestId('comment').getByText('ubah')).toHaveCount(0);
    await d.getByTestId('drawer-note').fill('catatan pribadi');
    await d.getByTestId('drawer-note').blur();
    await d.getByTestId('drawer-label').fill('lokal');
    await d.getByTestId('drawer-label').press('Enter');
    await expect.poll(async () => (await tasksOf(request)).find((t) => t.jira?.key === 'PRJ-1')!.note).toBe('catatan pribadi');
    // a second sync keeps the local data and shows updated Jira data
    state.issues[0] = issue(1, { summary: 'Judul dari Jira berubah', status: { id: '3', name: 'Selesai', category: 'done' } });
    await page.getByTestId('drawer-close').click();
    await syncUi(page);
    const t = (await tasksOf(request)).find((x) => x.jira?.key === 'PRJ-1')!;
    expect(t).toMatchObject({ title: 'Judul dari Jira berubah', note: 'catatan pribadi', labels: ['lokal'], statusId: 'jira:PRJ:3' });
  });

  test('board: Jira project columns follow the workflow; Jira cards cannot change column', async ({ page, request }) => {
    await configure(request);
    await request.post('/api/task/jira/sync');
    await open(page);
    await page.getByTestId('view-board').click();
    await page.getByTestId('board-scope').selectOption('jira:PRJ');
    const cols = page.getByTestId('kanban-col');
    await expect(cols).toHaveCount(3);
    await expect(cols.nth(0)).toContainText('Backlog');
    await expect(cols.nth(1)).toContainText('In Review');
    await expect(cols.nth(2)).toContainText('Selesai');
    await expect(cols.nth(1).getByTestId('task-card')).toHaveCount(1);
    await cols.nth(1).getByTestId('task-card').dragTo(cols.nth(2));
    await expect(page.getByTestId('toast')).toContainText('tidak bisa diubah');
    await expect(cols.nth(1).getByTestId('task-card')).toHaveCount(1);
    expect((await tasksOf(request)).find((t) => t.jira?.key === 'PRJ-1')!.statusId).toBe('jira:PRJ:2');
    // category scope groups Jira and local tasks together
    await request.post('/api/task/tasks', { data: { title: 'Tugas lokal', statusId: 'st_doing' } });
    await page.reload();
    await page.getByTestId('view-board').click();
    await page.getByTestId('board-scope').selectOption('all');
    await expect(page.getByTestId('kanban-col').nth(1).getByTestId('task-card')).toHaveCount(2);
  });

  test('calendar shows due dates, local tasks move by drag, Jira tasks stay put', async ({ page, request }) => {
    await configure(request);
    await request.post('/api/task/jira/sync');
    const local = await (await request.post('/api/task/tasks', { data: { title: 'Rapat lokal', dueDate: monthDay(10) } })).json();
    await request.post('/api/task/tasks', { data: { title: 'Tanpa tanggal lokal' } });
    await open(page);
    await page.getByTestId('view-calendar').click();
    await expect(page.getByTestId('view-calendar')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('view-list')).toHaveAttribute('aria-selected', 'false');
    const day = (n: number) => page.locator(`[data-testid=cal-day][data-date="${monthDay(n)}"]`);
    await expect(day(10).getByTestId('cal-chip')).toContainText('Rapat lokal');
    await expect(day(12).getByTestId('cal-chip')).toContainText('PRJ-1');
    await expect(day(12).getByTestId('cal-chip')).toHaveAttribute('draggable', 'false');
    await expect(page.getByTestId('cal-undated')).toContainText('Tanpa tanggal lokal');
    await day(10).getByTestId('cal-chip').dragTo(day(20));
    await expect.poll(async () => (await tasksOf(request)).find((t) => t.id === local.id)!.dueDate).toBe(monthDay(20));
    await expect(day(20).getByTestId('cal-chip')).toContainText('Rapat lokal');
    // dropping a Jira chip on another day is refused
    await day(12).getByTestId('cal-chip').dragTo(day(15), { force: true });
    expect((await tasksOf(request)).find((t) => t.jira?.key === 'PRJ-1')!.dueDate).toBe(monthDay(12));
    await page.getByTestId('cal-next').click();
    await expect(page.getByTestId('cal-title')).not.toContainText(String(new Date().getFullYear() - 1));
    await page.getByTestId('cal-today').click();
    await expect(day(10)).toBeVisible();
  });

  test('errors keep the data: bad token shows a message, tasks stay', async ({ page, request }) => {
    await configure(request);
    await request.post('/api/task/jira/sync');
    await open(page);
    await expect(page.getByTestId('task-row')).toHaveCount(3);
    state.token = 'rotated';
    await page.getByTestId('sync-btn').click();
    await expect(page.getByTestId('toast')).toContainText('Autentikasi Jira gagal');
    await expect(page.getByTestId('sync-status')).toHaveText('Sync gagal');
    await expect(page.getByTestId('task-row')).toHaveCount(3);
  });

  test('issues that leave Jira are archived and marked, and come back when they return', async ({ page, request }) => {
    await configure(request);
    await request.post('/api/task/jira/sync');
    state.issues = state.issues.filter((i) => i.key !== 'PRJ-2');
    await open(page);
    await syncUi(page);
    await expect(page.getByTestId('toast')).toContainText('1 diarsipkan');
    await expect(page.getByTestId('task-row')).toHaveCount(2);
    await page.getByTestId('filter-toggle').click();
    await page.getByLabel('Arsip', { exact: true }).selectOption('only');
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await page.getByTestId('task-row').click();
    await expect(page.getByTestId('task-drawer')).toContainText('Tidak lagi di Jira');
    state.issues.push(issue(2));
    await page.getByTestId('drawer-close').click();
    await syncUi(page);
    await expect(page.getByTestId('toast')).toContainText('1 dipulihkan');
  });

  test('sync creates bell notifications for new Jira tasks and status changes, once', async ({ page, request }) => {
    await configure(request);
    await request.post('/api/task/jira/sync');
    state.issues[1] = issue(2, { status: { id: '2', name: 'In Review', category: 'indeterminate' } });
    await request.post('/api/task/jira/sync');
    await request.post('/api/task/jira/sync');
    // exactly one notification per event, however often the sync runs (due-date reminders may add more)
    const jiraKeys = async () => ((await (await request.get('/api/task/notifications')).json()) as Json).items.filter((n: Json) => n.kind.startsWith('jira-')).map((n: Json) => n.key).sort();
    expect(await jiraKeys()).toEqual(['jira-assigned:PRJ-1', 'jira-assigned:PRJ-2', 'jira-assigned:PRJ-3', 'jira-status:PRJ-2:jira:PRJ:2']);
    await page.goto('/test-api');
    await expect(page.getByTestId('bell-count')).toBeVisible();
    await page.getByTestId('bell-btn').click();
    await expect(page.getByTestId('bell-list')).toContainText('Task Jira baru');
    await expect(page.getByTestId('bell-list')).toContainText('PRJ-2: Backlog → In Review');
  });

  test('auto sync: opens the page, syncs on its own when stale', async ({ page, request }) => {
    await configure(request, { autoSync: true, intervalMin: 5 });
    // The last sync is recent, so move the page clock 10 minutes ahead to make the data stale.
    await page.clock.setFixedTime(new Date(Date.now() + 10 * 60_000));
    await open(page);
    await expect(page.getByTestId('task-row')).toHaveCount(3, { timeout: 15_000 });
  });

  test('period filter uses the dates Jira reports (created, updated), not the time of the sync', async ({ page, request }) => {
    state.issues = [
      issue(1, { created: '2026-03-05T12:00:00.000+0000', updated: '2026-03-20T12:00:00.000+0000' }),
      issue(2, { created: '2026-03-06T12:00:00.000+0000', updated: '2026-03-07T12:00:00.000+0000' }),
      issue(3, { created: '2026-01-10T12:00:00.000+0000', updated: '2026-01-11T12:00:00.000+0000' }),
    ];
    await configure(request);
    await request.post('/api/task/jira/sync');
    await open(page);
    const applyRange = async (from: string, to: string) => {
      await page.getByTestId('period-toggle').click();
      await page.getByTestId('period-from').fill(from);
      await page.getByTestId('period-to').fill(to);
      await page.getByTestId('period-apply').click();
    };
    await applyRange('2026-03-15', '2026-03-31');
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await expect(page.getByTestId('task-row')).toContainText('PRJ-1');
    await expect(page.getByTestId('row-hits')).toContainText('Diubah · 20 Mar');
    await applyRange('2026-03-01', '2026-03-31');
    await expect(page.getByTestId('task-row')).toHaveCount(2);
    await applyRange('2026-03-06', '2026-03-06');
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await expect(page.getByTestId('row-hits')).toContainText('Dibuat · 6 Mar');
    await applyRange('2026-12-01', '2026-12-31'); // the sync itself happened today, which must not count
    await expect(page.getByTestId('task-row')).toHaveCount(0);
    await expect(page.getByTestId('empty-state')).toContainText('Tidak ada task dengan aktivitas');
  });
});
