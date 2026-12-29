import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

type Json = Record<string, any>;

async function reset(request: APIRequestContext) {
  const boot = (await (await request.get('/api/task/bootstrap')).json()) as Json;
  for (const t of boot.tasks.filter((x: Json) => !x.parentId)) await request.delete(`/api/task/tasks/${t.id}`);
  for (const p of boot.structure.projects.filter((x: Json) => x.id !== 'p_default')) await request.delete(`/api/task/structure/projects/${p.id}`);
  for (const l of boot.structure.lists.filter((x: Json) => x.id !== 'l_inbox')) await request.delete(`/api/task/structure/lists/${l.id}`);
  await request.put('/api/task/statuses', {
    data: {
      statuses: [
        { id: 'st_todo', name: 'To Do', category: 'todo' },
        { id: 'st_doing', name: 'Doing', category: 'doing' },
        { id: 'st_done', name: 'Done', category: 'done' },
      ],
      replacements: Object.fromEntries(boot.statuses.filter((s: Json) => !s.id.startsWith('st_') || !['st_todo', 'st_doing', 'st_done'].includes(s.id)).map((s: Json) => [s.id, 'st_todo'])),
    },
  });
  await request.delete('/api/task/notifications');
  await request.put('/api/task/settings', { data: { general: { periodStartDay: 1 } } });
}
const seed = async (request: APIRequestContext, input: Json): Promise<Json> => (await (await request.post('/api/task/tasks', { data: input })).json()) as Json;
const tasksOf = async (request: APIRequestContext): Promise<Json[]> => ((await (await request.get('/api/task/bootstrap')).json()) as Json).tasks;
const open = async (page: Page) => {
  await page.goto('/task');
  await expect(page.getByTestId('task-page')).toBeVisible();
};

test.describe('task menu', () => {
  test.beforeEach(async ({ request }) => {
    await reset(request);
  });

  test('the app switcher opens the Task page', async ({ page }) => {
    await page.goto('/test-api');
    await page.getByTestId('app-switcher-trigger').click();
    await page.getByTestId('switch-task').click();
    await expect(page).toHaveURL(/\/task$/);
    await expect(page.getByTestId('task-page')).toBeVisible();
    await expect(page.getByTestId('empty-state')).toBeVisible();
  });

  test('N opens quick add, task is created, edited in the drawer and survives a reload', async ({ page, request }) => {
    await open(page);
    await page.keyboard.press('n');
    await page.getByTestId('qa-title').fill('Bayar listrik');
    await page.getByTestId('qa-submit').click();
    const row = page.getByTestId('task-row').filter({ hasText: 'Bayar listrik' });
    await expect(row).toHaveCount(1);
    await row.click();
    const drawer = page.getByTestId('task-drawer');
    await expect(drawer).toBeVisible();
    await drawer.getByTestId('drawer-priority').selectOption('high');
    await drawer.getByTestId('drawer-due').fill('2030-01-15');
    await drawer.getByTestId('drawer-label').fill('rumah');
    await drawer.getByTestId('drawer-label').press('Enter');
    await drawer.getByTestId('drawer-desc').fill('Tagihan bulan ini');
    await drawer.getByTestId('drawer-desc').blur();
    await drawer.getByTestId('check-add').fill('Cek meteran');
    await drawer.getByTestId('check-add').press('Enter');
    await drawer.getByTestId('sub-add').fill('Foto meteran');
    await drawer.getByTestId('sub-add').press('Enter');
    await drawer.getByTestId('comment-add').fill('Jangan lupa');
    await drawer.getByTestId('comment-send').click();
    await expect(drawer.getByTestId('comment')).toContainText('Jangan lupa');
    await expect(drawer.getByTestId('subtask-item')).toHaveCount(1);
    await expect(drawer.getByTestId('check-item')).toHaveCount(1);
    const saved = async () => (await tasksOf(request)).find((x) => x.title === 'Bayar listrik')!;
    await expect.poll(async () => ((await saved()).comments.length + (await saved()).checklist.length + (await saved()).labels.length)).toBe(3);
    await expect.poll(async () => (await saved()).description).toBe('Tagihan bulan ini');
    await expect.poll(async () => (await tasksOf(request)).filter((x) => x.parentId).length).toBe(1);
    await page.reload();
    const t = await saved();
    expect(t).toMatchObject({ priority: 'high', dueDate: '2030-01-15', labels: ['rumah'], description: 'Tagihan bulan ini' });
    expect(t.checklist).toHaveLength(1);
    expect(t.comments).toHaveLength(1);
    expect((await tasksOf(request)).filter((x) => x.parentId === t.id)).toHaveLength(1);
    await expect(page.getByTestId('task-row').filter({ hasText: 'Bayar listrik' })).toBeVisible();
  });

  test('kanban: drag changes status, keyboard moves cards, board shows ordered columns', async ({ page, request }) => {
    const a = await seed(request, { title: 'Kartu A' });
    await seed(request, { title: 'Kartu B' });
    await open(page);
    await page.getByTestId('view-board').click();
    const cols = page.getByTestId('kanban-col');
    await expect(cols).toHaveCount(3);
    await expect(cols.nth(0).getByTestId('task-card')).toHaveCount(2);
    await cols.nth(0).getByTestId('task-card').filter({ hasText: 'Kartu A' }).dragTo(cols.nth(1));
    await expect(cols.nth(1).getByTestId('task-card')).toHaveCount(1);
    await expect.poll(async () => (await tasksOf(request)).find((t) => t.id === a.id)!.statusId).toBe('st_doing');
    // keyboard: pick up with Space, move right with ArrowRight, drop with Enter
    const cardB = cols.nth(0).getByTestId('task-card').filter({ hasText: 'Kartu B' });
    await cardB.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('kanban-live')).toContainText('Done');
    await page.keyboard.press('Enter');
    await expect(cols.nth(2).getByTestId('task-card')).toHaveCount(1);
    await expect.poll(async () => (await tasksOf(request)).find((t) => t.title === 'Kartu B')!.statusId).toBe('st_done');
  });

  test('search, filter and group-by narrow the list; filters persist', async ({ page, request }) => {
    await seed(request, { title: 'Deploy produksi', priority: 'highest', labels: ['ops'] });
    await seed(request, { title: 'Baca buku', priority: 'low' });
    await seed(request, { title: 'Beli susu', priority: 'low', labels: ['rumah'] });
    await open(page);
    await expect(page.getByTestId('task-row')).toHaveCount(3);
    await page.keyboard.press('/');
    await expect(page.getByTestId('search')).toBeFocused();
    await page.getByTestId('search').fill('BUKU');
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await expect(page.getByTestId('count')).toContainText('1 dari 3');
    await page.getByTestId('search').fill('');
    await page.getByTestId('filter-toggle').click();
    await page.getByRole('button', { name: 'Tertinggi' }).click();
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await expect(page.getByTestId('task-row')).toContainText('Deploy produksi');
    await page.getByTestId('filter-reset').click();
    await page.getByTestId('group-by').selectOption('priority');
    await expect(page.getByText('Tertinggi').first()).toBeVisible();
    await expect(page.getByTestId('task-row')).toHaveCount(3);
    await page.getByTestId('sort-key').selectOption('title');
    await expect(page.getByTestId('task-row').first()).toContainText('Deploy produksi');
    await page.reload();
    await expect(page.getByTestId('group-by')).toHaveValue('priority');
    await expect(page.getByTestId('sort-key')).toHaveValue('title');
  });

  test('bell: overdue reminder appears outside the task page and on the task page, once', async ({ page, request }) => {
    await seed(request, { title: 'Sudah lewat', dueDate: '2020-01-01' });
    await page.goto('/test-api');
    await expect(page.getByTestId('bell-count')).toHaveText('1');
    await page.reload();
    await expect(page.getByTestId('bell-count')).toHaveText('1');
    await page.getByTestId('bell-btn').click();
    await expect(page.getByTestId('bell-list')).toContainText('Task terlambat');
    await page.getByTestId('bell-list').getByRole('button').first().click();
    await expect(page).toHaveURL(/\/task/);
    await expect(page.getByTestId('task-drawer')).toBeVisible();
    await expect(page.getByTestId('drawer-title')).toHaveValue('Sudah lewat');
    await expect(page.getByTestId('bell-count')).toHaveCount(0);
    // marking it done stops new reminders for it
    await page.getByTestId('drawer-done').click();
    await page.getByTestId('drawer-close').click();
    await page.getByTestId('bell-btn').click();
    await page.getByRole('button', { name: 'Hapus semua' }).click();
    await page.reload();
    await expect(page.getByTestId('bell-count')).toHaveCount(0);
  });

  test('CSV export downloads the filtered tasks with BOM, header and formula guard', async ({ page, request }) => {
    await seed(request, { title: '=HYPERLINK("x")', priority: 'high' });
    await seed(request, { title: 'Biasa saja', priority: 'low' });
    await open(page);
    await page.getByTestId('search').fill('hyperlink');
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await page.getByTestId('csv-btn').click();
    await expect(page.getByTestId('csv-filtered')).toBeChecked();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('csv-download').click()]);
    expect(download.suggestedFilename()).toMatch(/^task-\d{8}-\d{4}\.csv$/);
    const text = readFileSync(await download.path(), 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split('\r\n').filter(Boolean);
    expect(lines[0].startsWith('id,key,title,')).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(text).not.toContain('Biasa saja');
  });

  test('settings: custom status, replacement required when deleting a used one', async ({ page, request }) => {
    await open(page);
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-tab-status').click();
    await page.getByTestId('status-add').click();
    const rows = page.getByTestId('status-row');
    await rows.last().getByLabel('Nama status').fill('Review');
    await rows.last().getByLabel('Kategori status').selectOption('doing');
    await page.getByTestId('s-save-status').click();
    await expect.poll(async () => ((await (await request.get('/api/task/bootstrap')).json()) as Json).statuses.map((s: Json) => s.name)).toContain('Review');
    const review = (((await (await request.get('/api/task/bootstrap')).json()) as Json).statuses as Json[]).find((s) => s.name === 'Review')!;
    await seed(request, { title: 'Sedang review', statusId: review.id });
    await page.reload();
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-tab-status').click();
    await page.getByRole('button', { name: 'Hapus status Review' }).click();
    await page.getByTestId('s-save-status').click();
    await expect(page.getByTestId('status-error')).toContainText('Pilih status pengganti');
    await page.getByLabel('Pengganti untuk Review').selectOption('st_doing');
    await page.getByTestId('s-save-status').click();
    await expect.poll(async () => (await tasksOf(request)).find((t) => t.title === 'Sedang review')!.statusId).toBe('st_doing');
  });

  test('sidebar: create project and list, drop a task on it, delete the group moves tasks to Inbox', async ({ page, request }) => {
    const t = await seed(request, { title: 'Pindah aku' });
    await open(page);
    await page.getByTestId('add-project').click();
    await page.getByTestId('prompt-dialog').getByRole('textbox').fill('Kerja');
    await page.getByTestId('prompt-dialog').getByRole('button', { name: 'Buat' }).click();
    await page.getByRole('button', { name: 'Tambah list di Kerja' }).hover({ force: true });
    await page.getByRole('button', { name: 'Tambah list di Kerja' }).click();
    await page.getByTestId('prompt-dialog').getByRole('textbox').fill('Sprint');
    await page.getByTestId('prompt-dialog').getByRole('button', { name: 'Buat' }).click();
    const target = page.getByTestId('place-list-Sprint');
    await expect(target).toBeVisible();
    await page.getByTestId('task-row').filter({ hasText: 'Pindah aku' }).dragTo(target);
    await expect.poll(async () => (await tasksOf(request)).find((x) => x.id === t.id)!.listId).not.toBe('l_inbox');
    await target.click();
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await page.getByRole('button', { name: 'Hapus Kerja' }).click({ force: true });
    await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Hapus' }).click();
    await expect.poll(async () => (await tasksOf(request)).find((x) => x.id === t.id)!.listId).toBe('l_inbox');
    await expect(page.getByTestId('toast')).toContainText('dipindahkan ke Inbox');
  });

  test('period filter: one date, a range, kinds, the cycle that starts on the 14th, and why each task is listed', async ({ page, request }) => {
    await seed(request, { title: 'Dikerjakan hari ini' });
    await seed(request, { title: 'Rencana jauh', dueDate: '2030-01-15' });
    await open(page);
    const apply = async () => page.getByTestId('period-apply').click();
    const openPanel = async () => page.getByTestId('period-toggle').click();

    // today: both tasks were created today, and the list says why
    await openPanel();
    await page.getByRole('button', { name: 'Hari ini', exact: true }).click();
    await expect(page.getByTestId('task-row')).toHaveCount(2); // nothing is filtered before "Terapkan"
    await apply();
    await expect(page.getByTestId('period-chip')).toContainText('Hari ini');
    await expect(page.getByTestId('task-row')).toHaveCount(2);
    await expect(page.getByTestId('task-row').first().getByTestId('row-hits')).toContainText('Dibuat');
    await expect(page.getByTestId('filter-toggle')).toContainText('(1)');

    // one date in the past: nothing happened
    await openPanel();
    await page.getByTestId('period-day').fill('2020-01-01');
    await expect(page.getByTestId('period-range')).toContainText('1 Jan 2020');
    await apply();
    await expect(page.getByTestId('empty-state')).toContainText('Tidak ada task dengan aktivitas pada 1 Jan 2020');

    // a due date only counts when "Jatuh tempo" is ticked
    await openPanel();
    await page.getByTestId('period-day').fill('2030-01-15');
    await apply();
    await expect(page.getByTestId('task-row')).toHaveCount(0);
    await openPanel();
    for (const k of ['created', 'updated', 'comment', 'commit', 'pr']) await page.getByTestId(`kind-${k}`).uncheck();
    await page.getByTestId('kind-due').check();
    await apply();
    await expect(page.getByTestId('task-row')).toHaveCount(1);
    await expect(page.getByTestId('task-row')).toContainText('Rencana jauh');
    await expect(page.getByTestId('row-hits')).toContainText('Jatuh tempo · 15 Jan');

    // a range: from after to is refused
    await openPanel();
    await page.getByTestId('period-from').fill('2030-02-01');
    await page.getByTestId('period-to').fill('2030-01-01');
    await expect(page.getByTestId('period-error')).toContainText('tidak boleh setelah');
    await expect(page.getByTestId('period-apply')).toBeDisabled();
    await page.getByTestId('period-to').fill('2030-02-10');
    await expect(page.getByTestId('period-apply')).toBeEnabled();
    await apply();
    await expect(page.getByTestId('period-chip')).toContainText('1 Feb 2030 – 10 Feb 2030');

    // it is remembered, and the chip clears it
    await page.reload();
    await expect(page.getByTestId('period-chip')).toContainText('1 Feb 2030');
    await page.getByTestId('period-chip-clear').click();
    await expect(page.getByTestId('period-chip')).toHaveCount(0);
    await expect(page.getByTestId('task-row')).toHaveCount(2);

    // the cycle that starts on the 14th (Pengaturan -> Umum)
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('s-start-day').fill('14');
    await page.getByTestId('s-save-general').click();
    await page.keyboard.press('Escape');
    const now = new Date();
    const startMonth = now.getDate() >= 14 ? now.getMonth() : now.getMonth() - 1;
    const from = new Date(now.getFullYear(), startMonth, 14);
    const to = new Date(now.getFullYear(), startMonth + 1, 13);
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const lab = (d: Date) => `${d.getDate()} ${M[d.getMonth()]} ${d.getFullYear()}`;
    await openPanel();
    await expect(page.getByTestId('period-panel')).toContainText('Periode dimulai tanggal 14');
    await page.getByRole('button', { name: 'Periode ini', exact: true }).click();
    await expect(page.getByTestId('period-range')).toContainText(`${lab(from)} – ${lab(to)}`);
    await apply();
    await expect(page.getByTestId('period-chip')).toContainText(`Periode ini: ${lab(from)} – ${lab(to)}`);
    await expect(page.getByTestId('task-row')).toHaveCount(2); // both were created today, which is inside the current cycle
    await page.reload();
    await expect(page.getByTestId('period-chip')).toContainText('Periode ini'); // a relative choice is saved as such

    // the board shows the same tasks with the reason on the card
    await page.getByTestId('view-board').click();
    await expect(page.getByTestId('task-card')).toHaveCount(2);
    await expect(page.getByTestId('card-hits').first()).toContainText('Aktivitas: Dibuat');
  });
});
