import { expect, test, type Page } from '@playwright/test';
import { workspaceZip } from '../tests/dbeaverFixtures';

const zipFile = () => ({ name: 'workspace.zip', mimeType: 'application/zip', buffer: Buffer.from(workspaceZip()) });

/** Workspace "more" menu (the three dots in the sidebar) -> Import DBeaver. */
async function openImport(page: Page) {
  await page.getByTestId('litedba-project-more').click();
  await page.getByTestId('litedba-import-open').click();
}
/** Every folder starts closed; open them all. */
async function expandAllFolders(page: Page) {
  const closed = page.locator('[data-testid="litedba-folder-toggle"][aria-expanded="false"]');
  for (let i = 0; i < 10 && (await closed.count()) > 0; i++) await closed.first().click();
}
async function uploadAndPreview(page: Page) {
  await openImport(page);
  await page.getByTestId('litedba-import-file').setInputFiles(zipFile());
  await expect(page.getByTestId('litedba-import-preview')).toBeVisible();
}
const projectSection = (page: Page, name: string) => page.getByTestId('litedba-import-project').filter({ hasText: name });

test.afterEach(async ({ request }) => {
  // The Lite DBA store lives for the whole e2e server run; remove what this test imported.
  const { projects } = await (await request.get('/api/litedba/projects')).json();
  for (const p of projects) if (p.source?.kind === 'dbeaver') await request.delete(`/api/litedba/projects/${p.id}`);
});

test('import a DBeaver workspace: preview, import, browse the project, re-import is unchanged', async ({ page }) => {
  await page.goto('/lite-dba');
  await uploadAndPreview(page);

  // Preview: both projects, counts, warnings; nothing written yet.
  await expect(page.getByTestId('litedba-import-project')).toHaveCount(2);
  const shop = projectSection(page, 'Shop');
  await expect(shop).toContainText('new project "Shop"');
  await expect(shop.getByTestId('litedba-import-count-connections')).toHaveText(/Connections\s*5\s*0\s*0/);
  await expect(shop.getByTestId('litedba-import-count-folders')).toHaveText(/Folders\s*3/);
  await expect(shop.getByTestId('litedba-import-count-scripts')).toHaveText(/Scripts\s*2\s*0\s*0/);
  await expect(shop).toContainText('Unsupported driver oracle/oracle_thin');
  await expect(page.getByTestId('litedba-import-preview')).toContainText('Passwords are not imported');
  await expect(page.getByTestId('litedba-import-preview')).toContainText('credentials-config.json');

  await page.getByTestId('litedba-import-confirm').click();
  const result = page.getByTestId('litedba-import-result');
  await expect(result).toContainText(/Shop\s*imported/);
  await expect(result).toContainText(/Analytics\s*imported/);
  await page.getByTestId('litedba-import-done').click();

  // The first imported project is selected and its tree is shown, with nested folders.
  await expect(page.getByTestId('litedba-project-switcher').locator('option:checked')).toHaveText('Shop (DBeaver)');
  await expandAllFolders(page);
  const prod = page.getByTestId('litedba-folder-Prod');
  await expect(prod.getByTestId('litedba-folder-EU')).toContainText('Shop PG (EU)');
  await expect(page.getByTestId('litedba-unsupported-badge')).toHaveText('Unsupported: oracle/oracle_thin');

  // "Password needed" opens the edit dialog with the password field focused and the import notes.
  const pgRow = page.getByTestId('litedba-folder-EU');
  await pgRow.getByTestId('litedba-password-needed').click();
  await expect(page.getByTestId('litedba-conn-password')).toBeFocused();
  await expect(page.getByTestId('litedba-conn-notes')).toContainText('SSH private key again');
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Switching project shows only that project's connections.
  await page.getByTestId('litedba-project-switcher').selectOption({ label: 'Analytics (DBeaver)' });
  await expandAllFolders(page);
  const nav = page.locator('aside').first();
  await expect(nav.getByText('Warehouse', { exact: true })).toBeVisible();
  await expect(nav.getByText('Shop PG (EU)')).toHaveCount(0);

  // Re-import the same file: everything unchanged.
  await uploadAndPreview(page);
  await expect(projectSection(page, 'Shop')).toContainText('update "Shop"');
  await expect(projectSection(page, 'Shop').getByTestId('litedba-import-count-connections')).toHaveText(/Connections\s*0\s*0\s*5/);
  await page.getByTestId('litedba-import-confirm').click();
  await expect(page.getByTestId('litedba-import-result')).toContainText(/Shop\s*unchanged/);
  await page.getByTestId('litedba-import-done').click();
});

test('a file that is not a DBeaver project shows an inline error', async ({ page }) => {
  await page.goto('/lite-dba');
  await openImport(page);
  await page.getByTestId('litedba-import-file').setInputFiles({ name: 'notes.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":1}') });
  await expect(page.getByTestId('litedba-import-error')).toContainText('Not a DBeaver project file: notes.json');
});
