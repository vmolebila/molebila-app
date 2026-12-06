import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { isWriteSql } from '../server/litedba/drivers/index.js';
import { redactSecrets } from '../server/litedba/storage/vault.js';

describe('LiteDBA Milestone 1', () => {
  let tmpDir: string;
  let sampleDbPath: string;
  let app: ReturnType<typeof createApp>['app'];

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'litedba-test-'));
    sampleDbPath = path.join(tmpDir, 'sample.sqlite');
    const db = new DatabaseSync(sampleDbPath);
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, role TEXT);
      INSERT INTO users (email, role) VALUES ('alice@example.com', 'admin'), ('bob@example.com', 'user');
      CREATE INDEX idx_users_email ON users(email);
    `);
    db.close();

    const created = createApp({ dataDir: path.join(tmpDir, 'collections') });
    app = created.app;
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('detects write vs read-only SQL statements', () => {
    expect(isWriteSql('SELECT * FROM users')).toBe(false);
    expect(isWriteSql('-- comment\nEXPLAIN SELECT 1')).toBe(false);
    expect(isWriteSql('PRAGMA table_info(users)')).toBe(false);
    expect(isWriteSql('INSERT INTO users VALUES (3, "c", "u")')).toBe(true);
    expect(isWriteSql('UPDATE users SET role = "admin"')).toBe(true);
    expect(isWriteSql('WITH d AS (SELECT 1) DELETE FROM users')).toBe(true);
  });

  it('redacts secrets from error messages and URLs', () => {
    const msg = redactSecrets('Failed connecting to postgres://admin:s3cr3tPass@localhost:5432/db', {
      password: 's3cr3tPass',
    });
    expect(msg).not.toContain('s3cr3tPass');
    expect(msg).toContain('***');
  });

  it('manages connections, lazy navigator, SQL execution, guards, scripts, and history', async () => {
    // Create folder
    const folderRes = await request(app)
      .post('/api/litedba/folders')
      .set('Host', '127.0.0.1')
      .send({ name: 'Local DBs' })
      .expect(201);
    const folderId = folderRes.body.folder.id;

    // Create SQLite Prod connection with secret password
    const createRes = await request(app)
      .post('/api/litedba/connections')
      .set('Host', '127.0.0.1')
      .send({
        name: 'Sample SQLite Prod',
        driver: 'sqlite',
        folderId,
        envType: 'prod',
        database: sampleDbPath,
        password: 'never-leaked-password',
      })
      .expect(201);

    const connId = createRes.body.connection.id;
    expect(createRes.body.connection.confirmBeforeWrite).toBe(true);
    expect(createRes.body.connection.hasPassword).toBe(true);
    expect(JSON.stringify(createRes.body)).not.toContain('never-leaked-password');

    // Test connection
    const testRes = await request(app)
      .post(`/api/litedba/connections/${connId}/test`)
      .set('Host', '127.0.0.1')
      .expect(200);
    expect(testRes.body.ok).toBe(true);
    expect(testRes.body.serverVersion).toContain('SQLite');

    // Lazy navigator: databases -> schemas -> tables & indexes
    const dbsRes = await request(app)
      .get(`/api/litedba/connections/${connId}/navigator?level=databases`)
      .set('Host', '127.0.0.1')
      .expect(200);
    expect(dbsRes.body.nodes[0].name).toBe('main');

    const tablesRes = await request(app)
      .get(`/api/litedba/connections/${connId}/navigator?level=items&database=main&schema=main&category=tables`)
      .set('Host', '127.0.0.1')
      .expect(200);
    expect(tablesRes.body.nodes.map((n: { name: string }) => n.name)).toContain('users');

    // Autocomplete schema
    const acRes = await request(app)
      .get(`/api/litedba/connections/${connId}/autocomplete`)
      .set('Host', '127.0.0.1')
      .expect(200);
    expect(acRes.body.tables).toContain('users');
    expect(acRes.body.columnsByTable.users).toEqual(['id', 'email', 'role']);

    // Run SELECT query
    const selectRes = await request(app)
      .post('/api/litedba/query')
      .set('Host', '127.0.0.1')
      .send({ connectionId: connId, sql: 'SELECT email, role FROM users ORDER BY id' })
      .expect(200);
    expect(selectRes.body.rowCount).toBe(2);
    expect(selectRes.body.rows[0].email).toBe('alice@example.com');

    // Run EXPLAIN
    const explainRes = await request(app)
      .post('/api/litedba/query')
      .set('Host', '127.0.0.1')
      .send({ connectionId: connId, sql: 'SELECT * FROM users', explain: true })
      .expect(200);
    expect(explainRes.body.explainPlan).toBeTruthy();

    // Prod confirm-before-write guard (409 without confirmProdWrite)
    const guardRes = await request(app)
      .post('/api/litedba/query')
      .set('Host', '127.0.0.1')
      .send({ connectionId: connId, sql: "INSERT INTO users (email, role) VALUES ('carol@example.com', 'user')" })
      .expect(409);
    expect(guardRes.body.requiresConfirmation).toBe(true);

    // Confirmed write succeeds
    const writeRes = await request(app)
      .post('/api/litedba/query')
      .set('Host', '127.0.0.1')
      .send({
        connectionId: connId,
        sql: "INSERT INTO users (email, role) VALUES ('carol@example.com', 'user')",
        confirmProdWrite: true,
      })
      .expect(200);
    expect(writeRes.body.affectedRows).toBe(1);

    // Enable Read-Only mode -> blocks writes with 403
    await request(app)
      .put(`/api/litedba/connections/${connId}`)
      .set('Host', '127.0.0.1')
      .send({ readOnly: true })
      .expect(200);

    await request(app)
      .post('/api/litedba/query')
      .set('Host', '127.0.0.1')
      .send({
        connectionId: connId,
        sql: "DELETE FROM users WHERE email = 'carol@example.com'",
        confirmProdWrite: true,
      })
      .expect(403);

    // Save script & check history
    const scriptRes = await request(app)
      .post('/api/litedba/scripts')
      .set('Host', '127.0.0.1')
      .send({ name: 'List Users', connectionId: connId, sql: 'SELECT * FROM users;' })
      .expect(201);
    expect(scriptRes.body.script.name).toBe('List Users');

    const histRes = await request(app)
      .get('/api/litedba/history')
      .set('Host', '127.0.0.1')
      .expect(200);
    expect(histRes.body.history.length).toBeGreaterThanOrEqual(3);

    // Duplicate & delete connection
    const dupRes = await request(app)
      .post(`/api/litedba/connections/${connId}/duplicate`)
      .set('Host', '127.0.0.1')
      .expect(201);
    expect(dupRes.body.connection.name).toBe('Sample SQLite Prod (Copy)');

    await request(app)
      .delete(`/api/litedba/connections/${dupRes.body.connection.id}`)
      .set('Host', '127.0.0.1')
      .expect(200);
  });
});
