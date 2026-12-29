import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { createApp } from '../server/app.js';
import { LiteDbaJsonStore } from '../server/litedba/storage/jsonStore.js';
import { CredentialVault } from '../server/litedba/storage/vault.js';

const SCHEMA = readFileSync(path.join(__dirname, 'fixtures', 'litedba', 'legacy-schema.sql'), 'utf8');
const FAKE = 'fake-pass-migrate-1';
let dir: string;
beforeEach(() => {
  dir = workspaceTmp('litedba-mig-');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Build a database exactly like the former SQLite store would have left it. */
function legacyDb(base: string, extra?: (db: DatabaseSync) => void) {
  const enc = new CredentialVault(base).encrypt({ password: FAKE });
  const db = new DatabaseSync(path.join(base, 'litedba.sqlite'));
  db.exec(SCHEMA);
  db.prepare('INSERT INTO projects VALUES (?,?,?,?,?)').run('default', 'Default Workspace', JSON.stringify({ defaultRowLimit: 500, autoRefreshSec: 5 }), 10, 11);
  db.prepare('INSERT INTO folders VALUES (?,?,?,?,?)').run('f1', 'default', null, 'Prod', 0);
  db.prepare(
    `INSERT INTO connections (id, project_id, folder_id, name, driver, original_driver, env_type, color, confirm_before_write, read_only, host, port, database_name, username,
     ssl_json, ssh_json, properties_json, disabled, raw_json, secrets_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run('c1', 'default', 'f1', 'Main PG', 'postgresql', null, 'prod', '#ef4444', 1, 0, 'db.local', 5432, 'app', 'admin',
    JSON.stringify({ mode: 'require' }), JSON.stringify({ enabled: true, host: 'bastion', port: 22, username: 'u', authMethod: 'password' }), null, 0, null, enc, 100, 200);
  db.prepare('INSERT INTO saved_scripts VALUES (?,?,?,?,?,?,?,?)').run('s1', 'default', '', 'List', 'c1', 'select 1', 300, 400);
  db.prepare('INSERT INTO query_history VALUES (?,?,?,?,?,?,?,?,?,?)').run('h1', 'default', 'c1', 'Main PG', 'select 1', 5, 1, 'ok', null, 500);
  extra?.(db);
  db.close();
}

describe('LiteDBA SQLite -> JSON migration', () => {
  it('copies every row with the same ids, timestamps and encrypted secrets, then renames the SQLite file', async () => {
    legacyDb(dir);
    const s = new LiteDbaJsonStore(dir);
    expect(s.warning).toBeUndefined();
    const [c] = s.listConnections();
    expect(c).toMatchObject({ id: 'c1', folderId: 'f1', name: 'Main PG', envType: 'prod', host: 'db.local', port: 5432, database: 'app', username: 'admin', createdAt: 100, updatedAt: 200, confirmBeforeWrite: true });
    expect(c.ssl).toEqual({ mode: 'require' });
    expect(c.ssh?.host).toBe('bastion');
    expect(c.hasPassword).toBe(true);
    expect(s.getConnectionWithSecrets('c1')!.secrets.password).toBe(FAKE);
    expect(s.listFolders()[0]).toMatchObject({ id: 'f1', name: 'Prod' });
    expect(s.listScripts()[0]).toMatchObject({ id: 's1', connectionId: 'c1', createdAt: 300 });
    expect(s.listHistory()[0]).toMatchObject({ id: 'h1', executedAt: 500 });
    expect(s.getProject('default')).toMatchObject({ createdAt: 10, updatedAt: 11 });
    expect(existsSync(path.join(dir, 'litedba.sqlite'))).toBe(false);
    expect(existsSync(path.join(dir, 'litedba.sqlite.migrated.bak'))).toBe(true);
    expect(readFileSync(path.join(dir, 'projects', 'default', 'project.json'), 'utf8')).not.toContain(FAKE);
    // Runs once: a second start does not touch the backup.
    const again = new LiteDbaJsonStore(dir);
    expect(again.listConnections()).toHaveLength(1);
  });

  it('works through the HTTP API with unchanged routes', async () => {
    const litedba = path.join(dir, 'litedba');
    mkdirSync(litedba, { recursive: true });
    legacyDb(litedba);
    const { app } = createApp({ dataDir: path.join(dir, 'collections') });
    const res = await request(app).get('/api/litedba/connections').set('Host', '127.0.0.1').expect(200);
    expect(res.body.connections.map((c: { id: string }) => c.id)).toEqual(['c1']);
    expect(JSON.stringify(res.body)).not.toContain(FAKE);
  });

  it('a failed migration leaves the SQLite file untouched and starts empty with a warning', async () => {
    // A project id that is not a safe file name makes the copy fail after some files were written.
    legacyDb(dir, (db) => db.prepare('INSERT INTO projects VALUES (?,?,?,?,?)').run('../escape', 'Bad', '{}', 20, 20));
    const before = readFileSync(path.join(dir, 'litedba.sqlite'));
    const s = new LiteDbaJsonStore(dir);
    expect(s.warning).toMatch(/migration .* failed/i);
    expect(s.listConnections()).toEqual([]);
    expect(readFileSync(path.join(dir, 'litedba.sqlite')).equals(before)).toBe(true);
    expect(existsSync(path.join(dir, 'projects'))).toBe(false);
    // Nothing was written, so the next start retries.
    const again = new LiteDbaJsonStore(dir);
    expect(again.warning).toMatch(/failed/);
  });
});
