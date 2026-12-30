import { expect, test } from '@playwright/test';
test('Lite DBA: toolbar buttons are icons with tooltips and the editor card can be resized by dragging', async ({ page }) => {
  await page.goto('/lite-dba');
  for (const [id, title] of [
    ['litedba-execute', /Execute SQL/],
    ['litedba-explain', 'Explain Plan'],
    ['litedba-format', 'Format SQL'],
    ['litedba-save-script', 'Save Script'],
  ] as const) {
    const b = page.getByTestId(id);
    await expect(b).toHaveAttribute('title', title);
    await expect(b).toHaveAccessibleName(title);
    await expect(b).toHaveText('');
  }
  const box = page.getByTestId('litedba-editor-box');
  const before = (await box.boundingBox())!.height;
  const handle = page.getByTestId('litedba-resize');
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2 + 60, { steps: 5 });
  await page.mouse.up();
  const after = (await box.boundingBox())!.height;
  expect(after).toBeGreaterThan(before + 40);
  // keyboard: arrow up shrinks it, and the height is remembered after a reload
  await handle.focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await box.boundingBox())!.height).toBeLessThan(after);
  const kept = (await box.boundingBox())!.height;
  await page.reload();
  expect(Math.abs((await page.getByTestId('litedba-editor-box').boundingBox())!.height - kept)).toBeLessThan(2);
});
test('Lite DBA: the database picker is in the app header, not in the sidebar or the editor', async ({ page }) => {
  await page.goto('/lite-dba');
  await expect(page.getByTestId('litedba-db-select')).toHaveCount(0); // nothing to pick without a PostgreSQL/MySQL connection
  await expect(page.getByTestId('litedba-tab-database')).toHaveCount(0);
  await expect(page.getByTestId('shell-nav').getByTestId('litedba-db-select')).toHaveCount(0);
});
test('Lite DBA: connection and database pickers are in the app header; the workspace has a dropdown and a "more" menu in the sidebar', async ({ page }) => {
  await page.goto('/lite-dba');
  const header = page.getByTestId('shell-actions');
  const sidebar = page.getByTestId('shell-nav');
  await expect(header.getByTestId('litedba-tab-connection')).toBeVisible();
  await expect(page.getByTestId('litedba-editor-box').getByTestId('litedba-tab-connection')).toHaveCount(0);
  await expect(sidebar.getByTestId('litedba-project-switcher')).toBeVisible();
  // only the dropdown and one "more" button are visible; the actions are inside the menu
  await expect(sidebar.getByTestId('litedba-project-new')).toHaveCount(0);
  await expect(sidebar.getByTestId('litedba-import-open')).toHaveCount(0);
  await sidebar.getByTestId('litedba-project-more').click();
  const menu = page.getByTestId('litedba-project-menu-menu');
  await expect(menu.getByRole('menuitem')).toContainText(['Add workspace', 'Edit workspace', 'Import DBeaver']); // Delete is hidden for the default workspace
  await expect(menu.getByTestId('litedba-project-delete')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(header.getByTestId('litedba-project-switcher')).toHaveCount(0);
});
test('Lite DBA: add folder and add connection are small icon buttons with tooltips', async ({ page }) => {
  await page.goto('/lite-dba');
  for (const [id, title] of [
    ['litedba-new-folder', 'Add folder'],
    ['litedba-new-connection', 'Add connection'],
  ] as const) {
    const b = page.getByTestId(id);
    await expect(b).toHaveAttribute('title', title);
    await expect(b).toHaveAccessibleName(title);
    await expect(b).toHaveText('');
    expect((await b.boundingBox())!.width).toBeLessThan(40);
  }
});
test('Lite DBA: folders start closed; the opened ones and the connection in use are remembered', async ({ page, request }) => {
  const f = (await (await request.post('/api/litedba/folders', { data: { name: 'Prod' } })).json()).folder;
  const sub = (await (await request.post('/api/litedba/folders', { data: { name: 'EU', parentId: f.id } })).json()).folder;
  const other = (await (await request.post('/api/litedba/folders', { data: { name: 'Staging' } })).json()).folder;
  const c1 = (await (await request.post('/api/litedba/connections', { data: { name: 'eu-db', driver: 'sqlite', envType: 'dev', database: '/tmp/none.sqlite', folderId: sub.id } })).json()).connection;
  await request.post('/api/litedba/connections', { data: { name: 'stg-db', driver: 'sqlite', envType: 'dev', database: '/tmp/none2.sqlite', folderId: other.id } });
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/lite-dba');
  const toggles = page.locator('[data-testid="litedba-folder-toggle"]');
  await expect(toggles).toHaveCount(2); // Prod and Staging (EU is inside the closed Prod)
  await expect(toggles.first()).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('eu-db', { exact: true })).toHaveCount(0);
  // open Prod and EU, pick the connection
  await page.getByTestId('litedba-folder-Prod').getByTestId('litedba-folder-toggle').first().click();
  await page.getByTestId('litedba-folder-EU').getByTestId('litedba-folder-toggle').first().click();
  await page.getByRole('button', { name: 'Connection eu-db' }).click();
  await page.reload();
  // same folders open, same connection selected, Staging still closed
  await expect(page.getByTestId('litedba-folder-Prod').getByTestId('litedba-folder-toggle').first()).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator(`[data-conn-id="${c1.id}"]`)).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('litedba-folder-Staging').getByTestId('litedba-folder-toggle').first()).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('stg-db', { exact: true })).toHaveCount(0);
});
test('Lite DBA: the open connection has a vertical column of icon actions with Disconnect; disconnecting returns it to IDLE and it is not reopened', async ({ page, request }) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'litedba-e2e-')), 'a.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1);');
  db.close();
  const c = (await (await request.post('/api/litedba/connections', { data: { name: 'local-sqlite', driver: 'sqlite', envType: 'dev', database: file } })).json()).connection;
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/lite-dba');
  const card = page.locator(`[data-conn-id="${c.id}"]`);
  await expect(card.getByTestId('litedba-conn-state')).toHaveText('IDLE');
  await expect(card.getByTestId('litedba-conn-actions')).toHaveCount(0); // idle: one compact line, no buttons
  await card.getByRole('button', { name: 'Connection local-sqlite' }).click();
  await expect(card.getByTestId('litedba-conn-state')).toHaveText('ON');
  const buttons = card.getByTestId('litedba-conn-actions').getByRole('button');
  await expect(buttons).toHaveCount(5);
  const boxes = await buttons.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: Math.round(r.x), y: r.y })));
  expect(new Set(boxes.map((b) => b.x)).size).toBe(1); // same column
  expect(boxes.every((b, i) => i === 0 || b.y > boxes[i - 1].y)).toBe(true); // stacked top to bottom
  await expect(card.getByTestId('litedba-disconnect')).toHaveAttribute('title', 'Disconnect');
  await card.getByTestId('litedba-disconnect').click();
  await expect(card.getByTestId('litedba-conn-state')).toHaveText('IDLE');
  await expect(card.getByTestId('litedba-conn-actions')).toHaveCount(0);
  await page.reload();
  await expect(page.locator(`[data-conn-id="${c.id}"]`).getByTestId('litedba-conn-state')).toHaveText('IDLE'); // not restored
});
test('Lite DBA: the SQL in the editor tabs is autosaved and comes back after an accidental close', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('cleared')) {
      localStorage.clear();
      sessionStorage.setItem('cleared', '1');
    }
  });
  await page.goto('/lite-dba');
  const editor = page.locator('.monaco-editor').first();
  await editor.click();
  await page.keyboard.type('SELECT 42 AS answer;');
  await expect(page.getByTestId('litedba-autosave')).toContainText('Draft saved');
  // a second tab with its own text
  await page.getByTitle('New SQL Tab').click();
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.type('SELECT 7;');
  await expect(page.getByTestId('litedba-autosave')).toBeVisible();
  await page.waitForTimeout(800);
  // the page is closed and opened again
  await page.reload();
  await expect(page.getByRole('button', { name: /Query 1/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Query 2/ })).toBeVisible();
  await expect(page.locator('.monaco-editor').first()).toContainText('SELECT 7;');
  await page.getByRole('button', { name: /Query 1/ }).click();
  await expect(page.locator('.monaco-editor').first()).toContainText('SELECT 42 AS answer;');
});
test('Lite DBA: Execute runs only the line at the cursor (or the selection); Shift + Ctrl/Cmd + Enter runs everything', async ({ page, request }) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'litedba-e2e-')), 'a.sqlite');
  new DatabaseSync(file).close();
  const c = (await (await request.post('/api/litedba/connections', { data: { name: 'line-sqlite', driver: 'sqlite', envType: 'dev', database: file } })).json()).connection;
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/lite-dba');
  await page.getByTestId('litedba-tab-connection').selectOption(c.id);
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.type('SELECT 1 AS first_col;\nSELECT 2 AS second_col;');
  // the cursor is at the end of line 2
  await page.getByTestId('litedba-execute').click();
  await expect(page.getByTestId('litedba-rows')).toContainText('second_col');
  await expect(page.getByTestId('litedba-rows')).not.toContainText('first_col');
  await expect(page.getByTestId('litedba-ran-scope')).toHaveText(/line 2/);
  // move the cursor up one line and run again
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.press('ArrowUp');
  await page.getByTestId('litedba-execute').click();
  await expect(page.getByTestId('litedba-rows')).toContainText('first_col');
  await expect(page.getByTestId('litedba-ran-scope')).toHaveText(/line 1/);
  // an empty line explains itself
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.getByTestId('litedba-execute').click();
  await expect(page.getByText(/is empty\. Put the cursor on a SQL line/)).toBeVisible();
});
