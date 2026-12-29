import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createSingleUserApp } from '../server/singleUser.js';
import { tmpDataDir } from './accountsHelper.js';
const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const opened: { storage: { close(): void } }[] = [];
async function start(dir: string) {
  const built = await createSingleUserApp({ dataRoot: dir, staticDir: '/nonexistent' });
  opened.push(built);
  return { ...built, http: request(built.app) };
}
afterEach(() => {
  for (const o of opened.splice(0)) o.storage.close();
});
describe('single-user app on SQLite', () => {
  it('works without a login and keeps data in molebila.db', async () => {
    const dir = tmpDataDir();
    const a = await start(dir);
    expect((await a.http.get('/api/health')).body.ok).toBe(true);
    expect((await a.http.get('/api/auth/me')).status).toBe(404); // the UI treats this as "no login"
    const created = await a.http.post('/api/collections').send({ name: 'Mine' });
    expect(created.status).toBe(201);
    await a.http.post('/api/environments').send({ name: 'Env', values: [{ key: 'k', value: 'v' }] }).expect(201);
    await a.http.put('/api/workspace').send({}).catch(() => undefined);
    expect(existsSync(path.join(dir, 'molebila.db'))).toBe(true);
    expect(existsSync(path.join(dir, 'collections'))).toBe(false);
    a.storage.close();
    opened.pop();
    const b = await start(dir);
    expect((await b.http.get('/api/collections')).body.collections.map((c: any) => c.info.name)).toEqual(['Mine']);
    expect((await b.http.get('/api/environments')).body.environments.map((e: any) => e.name)).toEqual(['Env']);
  });
  it('imports the old single-user folders once, then deletes them', async () => {
    const dir = tmpDataDir();
    mkdirSync(path.join(dir, 'collections'), { recursive: true });
    mkdirSync(path.join(dir, 'environments'), { recursive: true });
    mkdirSync(path.join(dir, 'task'), { recursive: true });
    mkdirSync(path.join(dir, 'logs'), { recursive: true });
    writeFileSync(path.join(dir, 'collections', 'aaaa-1111.json'), JSON.stringify({ info: { _postman_id: 'aaaa-1111', name: 'Old Col', schema }, item: [] }));
    writeFileSync(path.join(dir, 'environments', 'env-1.json'), JSON.stringify({ id: 'env-1', name: 'Prod', values: [{ key: 'a', value: 'b' }] }));
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ version: 1, general: { autoRevealActiveRequest: false }, logging: { enabled: false, maxEntries: 10, maxBytes: 100000, storeSensitive: false } }));
    writeFileSync(path.join(dir, 'task', 'tasks.json'), '{"schemaVersion":1,"tasks":[]}');
    writeFileSync(path.join(dir, 'logs', 'seg-000001.jsonl'), '');
    const a = await start(dir);
    expect((await a.http.get('/api/collections')).body.collections.map((c: any) => c.info.name)).toEqual(['Old Col']);
    expect((await a.http.get('/api/environments')).body.environments.map((e: any) => e.name)).toEqual(['Prod']);
    expect((await a.http.get('/api/settings')).body.general.autoRevealActiveRequest).toBe(false);
    expect(await a.storage.textStore(a.userId, 'task').get('tasks.json')).toBe('{"schemaVersion":1,"tasks":[]}');
    for (const f of ['collections', 'environments', 'task', 'logs', 'settings.json']) expect(existsSync(path.join(dir, f))).toBe(false);
  });
  it('keeps old files that cannot be copied', async () => {
    const dir = tmpDataDir();
    mkdirSync(path.join(dir, 'collections'), { recursive: true });
    writeFileSync(path.join(dir, 'collections', 'aaaa-1111.json'), JSON.stringify({ info: { _postman_id: 'aaaa-1111', name: 'Ok', schema }, item: [] }));
    writeFileSync(path.join(dir, 'collections', 'broken.json'), '{nope');
    const a = await start(dir);
    expect((await a.http.get('/api/collections')).body.collections).toHaveLength(1);
    expect(existsSync(path.join(dir, 'collections', 'broken.json'))).toBe(true);
  });
});
