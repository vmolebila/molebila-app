import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalFileStorageProvider } from '../server/storage/localProvider.js';
import { SqliteStorageProvider } from '../server/storage/sqliteProvider.js';
import { makeApp, person, signUp, tmpDataDir } from './accountsHelper.js';
const opened: SqliteStorageProvider[] = [];
async function open(dir = tmpDataDir(), maxDocBytes?: number) {
  const p = new SqliteStorageProvider({ dataDir: dir, maxDocBytes });
  await p.init();
  opened.push(p);
  return { p, dir };
}
afterEach(() => {
  for (const p of opened.splice(0)) p.close();
});
const col = (id: string, name: string) => ({ info: { _postman_id: id, name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] });
const ada = { name: 'Ada', email: 'Ada@Example.com', phoneNo: '+628123456789', expertise: 'Math' };
describe('SqliteStorageProvider', () => {
  it('stores everything in one molebila.db file', async () => {
    const { p, dir } = await open();
    const u = (await p.users.create(ada))!;
    await p.collections.put(u.id, 'c1', 'One', col('c1', 'One'));
    expect(existsSync(path.join(dir, 'molebila.db'))).toBe(true);
    expect(existsSync(path.join(dir, 'users'))).toBe(false);
    expect(existsSync(path.join(dir, '_system'))).toBe(false);
  });
  it('creates users with a normalized unique email', async () => {
    const { p } = await open();
    const u = (await p.users.create(ada))!;
    expect(u).toMatchObject({ email: 'ada@example.com', name: 'Ada' });
    expect(await p.users.create({ ...ada, email: ' ADA@example.com ' })).toBeNull();
    expect(await p.users.findIdByEmail('ADA@EXAMPLE.COM')).toBe(u.id);
    expect(await p.users.get(u.id)).toEqual(u);
    expect(await p.users.listIds()).toEqual([u.id]);
    expect(await p.users.rebuildIndex()).toBe(1);
    expect(await p.preferences.get(u.id)).toEqual({});
  });
  it('keeps data after reopening the database', async () => {
    const { p, dir } = await open();
    const u = (await p.users.create(ada))!;
    await p.collections.put(u.id, 'c1', 'One', col('c1', 'One'));
    await p.workspace.put(u.id, { tabs: [1] });
    await p.preferences.put(u.id, { a: 1 });
    p.close();
    const { p: again } = await open(dir);
    expect((await again.collections.get(u.id, 'c1'))?.info.name).toBe('One');
    expect(await again.workspace.get(u.id)).toEqual({ tabs: [1] });
    expect(await again.preferences.get(u.id)).toEqual({ a: 1 });
  });
  it('collections and environments: put, get, list, exists, delete, and per-user isolation', async () => {
    const { p } = await open();
    const a = (await p.users.create(ada))!;
    const b = (await p.users.create({ ...ada, email: 'b@example.com' }))!;
    await p.collections.put(a.id, 'c1', 'One', col('c1', 'One'));
    await p.collections.put(a.id, 'c1', 'Renamed', col('c1', 'Renamed'));
    await p.environments.put(a.id, 'e1', 'Env', { id: 'e1', name: 'Env', values: [] });
    expect((await p.collections.list(a.id)).items.map((i) => i.id)).toEqual(['c1']);
    expect((await p.collections.get(a.id, 'c1'))?.info.name).toBe('Renamed');
    expect(await p.collections.get(b.id, 'c1')).toBeNull();
    expect(await p.collections.exists(b.id, 'c1')).toBe(false);
    expect((await p.environments.list(a.id)).items).toHaveLength(1);
    expect(await p.environments.list(b.id)).toEqual({ items: [], warnings: [] });
    expect(await p.collections.delete(b.id, 'c1')).toBe(false);
    expect(await p.collections.delete(a.id, 'c1')).toBe(true);
    expect(await p.collections.exists(a.id, 'c1')).toBe(false);
    await p.environments.putGlobals(a.id, { name: 'Globals', values: [{ key: 'g', value: '1' }] });
    expect((await p.environments.getGlobals(a.id))?.values).toHaveLength(1);
    expect(await p.environments.getGlobals(b.id)).toBeNull();
    await p.workspace.put(a.id, { x: 1 });
    await p.workspace.clear(a.id);
    expect(await p.workspace.get(a.id)).toBeNull();
  });
  it('rejects invalid ids and documents over the size limit', async () => {
    const { p } = await open(tmpDataDir(), 1024);
    const u = (await p.users.create(ada))!;
    await expect(p.collections.put(u.id, '../x', 'x', {})).rejects.toMatchObject({ status: 400 });
    await expect(p.collections.get('usr_nope', 'c1')).rejects.toMatchObject({ status: 400 });
    await expect(p.collections.put(u.id, 'big', 'Big', { pad: 'x'.repeat(2000) })).rejects.toMatchObject({ status: 413 });
    expect(await p.collections.exists(u.id, 'big')).toBe(false);
  });
  it('auth state: read-modify-write is serialized per user', async () => {
    const { p } = await open();
    const u = (await p.users.create(ada))!;
    await Promise.all(Array.from({ length: 20 }, () => p.auth.update(u.id, (s) => void (s.sessionsValidAfter += 1))));
    expect((await p.auth.get(u.id)).sessionsValidAfter).toBe(20);
  });
  it('applyBatch is all or nothing', async () => {
    const { p } = await open();
    const u = (await p.users.create(ada))!;
    await p.collections.put(u.id, 'keep', 'Keep', col('keep', 'Keep'));
    await expect(
      p.applyBatch(u.id, [
        { kind: 'collection', op: 'delete', id: 'keep' },
        { kind: 'collection', op: 'put', id: 'new', name: 'New', doc: col('new', 'New') },
        { kind: 'collection', op: 'put', id: 'bad/id', name: 'Bad', doc: {} },
      ]),
    ).rejects.toBeTruthy();
    expect(await p.collections.exists(u.id, 'keep')).toBe(true);
    expect(await p.collections.exists(u.id, 'new')).toBe(false);
    await p.applyBatch(u.id, [
      { kind: 'collection', op: 'delete', id: 'keep' },
      { kind: 'collection', op: 'put', id: 'new', name: 'New', doc: col('new', 'New') },
      { kind: 'preferences', op: 'put', doc: { logging: { enabled: false } } },
      { kind: 'globals', op: 'put', doc: { name: 'Globals', values: [] } },
    ]);
    expect((await p.collections.list(u.id)).items.map((i) => i.id)).toEqual(['new']);
    expect(await p.preferences.get(u.id)).toEqual({ logging: { enabled: false } });
  });
});
describe('one-time import of the old JSON files', () => {
  async function seed(dir: string) {
    const local = new LocalFileStorageProvider({ dataDir: dir });
    await local.init();
    const u1 = (await local.users.create(ada))!;
    const u2 = (await local.users.create({ ...ada, email: 'b@example.com', name: 'Bob' }))!;
    await local.collections.put(u1.id, 'c1', 'One', col('c1', 'One'));
    await local.collections.put(u1.id, 'c2', 'Two', col('c2', 'Two'));
    await local.environments.put(u1.id, 'e1', 'Prod', { id: 'e1', name: 'Prod', values: [{ key: 'a', value: 'b' }] });
    await local.environments.putGlobals(u1.id, { name: 'Globals', values: [{ key: 'g', value: '1' }] });
    await local.preferences.put(u1.id, { logging: { enabled: false } });
    await local.workspace.put(u1.id, { tabs: [{ uid: 't' }] });
    await local.collections.put(u2.id, 'c9', 'Nine', col('c9', 'Nine'));
    // data that is not stored in the database yet must survive
    mkdirSync(path.join(dir, 'users', u1.id, 'task'), { recursive: true });
    writeFileSync(path.join(dir, 'users', u1.id, 'task', 'keep.json'), '{}');
    return { u1, u2 };
  }
  it('copies users, documents, preferences, workspace and globals, then deletes those JSON files', async () => {
    const dir = tmpDataDir();
    const { u1, u2 } = await seed(dir);
    const { p } = await open(dir);
    expect(await p.users.get(u1.id)).toEqual(u1);
    expect(await p.users.findIdByEmail('b@example.com')).toBe(u2.id);
    expect((await p.collections.list(u1.id)).items.map((i) => i.id).sort()).toEqual(['c1', 'c2']);
    expect((await p.environments.get(u1.id, 'e1'))?.values).toEqual([{ key: 'a', value: 'b' }]);
    expect((await p.environments.getGlobals(u1.id))?.values).toEqual([{ key: 'g', value: '1' }]);
    expect(await p.preferences.get(u1.id)).toEqual({ logging: { enabled: false } });
    expect(await p.workspace.get(u1.id)).toEqual({ tabs: [{ uid: 't' }] });
    expect((await p.collections.get(u2.id, 'c9'))?.info.name).toBe('Nine');
    // old files are gone; the per-app file moved into the database too
    expect(existsSync(path.join(dir, '_system'))).toBe(false);
    expect(existsSync(path.join(dir, 'users'))).toBe(false);
    expect(await p.textStore(u1.id, 'task').get('keep.json')).toBe('{}');
    expect(await p.textStore(u2.id, 'task').get('keep.json')).toBeUndefined();
  });
  it('is idempotent: a second start imports nothing and changes nothing', async () => {
    const dir = tmpDataDir();
    const { u1 } = await seed(dir);
    const first = await open(dir);
    first.p.close();
    const { p } = await open(dir);
    expect(await p.users.listIds()).toHaveLength(2);
    expect((await p.collections.list(u1.id)).items).toHaveLength(2);
  });
  it('keeps a corrupt file on disk, imports the rest, and keeps the user files that were not imported cleanly', async () => {
    const dir = tmpDataDir();
    const { u1 } = await seed(dir);
    writeFileSync(path.join(dir, 'users', u1.id, 'collections', 'bad--bad1.json'), '{nope');
    const { p } = await open(dir);
    expect((await p.collections.list(u1.id)).items.map((i) => i.id).sort()).toEqual(['c1', 'c2']);
    expect(existsSync(path.join(dir, 'users', u1.id, 'collections', 'bad--bad1.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'users', u1.id, 'profile.json'))).toBe(false);
  });
});
describe('API on the SQLite provider (default)', () => {
  it('registers, creates a collection and keeps it in the database, not in files', async () => {
    const ctx = await makeApp();
    expect(ctx.config.storageProvider).toBe('sqlite');
    const u = await signUp(ctx, person());
    const res = await ctx.http.post('/api/collections').set('Authorization', `Bearer ${u.token}`).send({ name: 'Mine' });
    expect(res.status).toBe(201);
    const list = await ctx.http.get('/api/collections').set('Authorization', `Bearer ${u.token}`);
    expect(list.body.collections.map((c: any) => c.info.name)).toEqual(['Mine']);
    expect(existsSync(path.join(ctx.dir, 'molebila.db'))).toBe(true);
    // no collection or profile files; users/<id>/ only holds data that is not in the database yet
    const dirs = existsSync(path.join(ctx.dir, 'users')) ? readdirSync(path.join(ctx.dir, 'users')) : [];
    for (const d of dirs) expect(readdirSync(path.join(ctx.dir, 'users', d))).not.toEqual(expect.arrayContaining(['profile.json']));
    for (const d of dirs) expect(existsSync(path.join(ctx.dir, 'users', d, 'collections'))).toBe(false);
  });
});
