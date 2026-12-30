import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
describe('Lite DBA: listing the databases of an unsaved connection form', () => {
  let dir: string;
  let app: ReturnType<typeof createApp>['app'];
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'litedba-db-'));
    app = createApp({ dataDir: path.join(dir, 'collections') }).app;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const post = (body: object) => request(app).post('/api/litedba/connections/databases').set('Host', '127.0.0.1').send(body);
  it('SQLite has a single file, so there is nothing to choose', async () => {
    const r = await post({ driver: 'sqlite', name: 'x', database: '/tmp/x.sqlite' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/PostgreSQL and MySQL/);
  });
  it('an unreachable server gives a readable error and never echoes the password', async () => {
    // a port that nothing listens on
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    const r = await post({ driver: 'postgresql', name: 'x', host: '127.0.0.1', port, database: 'postgres', username: 'u', password: 'super-secret-pw', ssl: { mode: 'disable' } });
    expect(r.status).toBe(400);
    expect(typeof r.body.error).toBe('string');
    expect(r.body.error).toMatch(/ECONNREFUSED|connect/i);
    expect(JSON.stringify(r.body)).not.toContain('super-secret-pw');
  });
  it('the unsaved form and the stored connection use the same test route (regression)', async () => {
    const file = path.join(dir, 'new.sqlite');
    new DatabaseSync(file).close();
    const r = await request(app).post('/api/litedba/connections/test').set('Host', '127.0.0.1').send({ driver: 'sqlite', name: 'x', database: file });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });
});
