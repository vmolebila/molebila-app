import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { atomicWriteFile } from '../server/storage/atomic.js';
import { LocalFileStorageProvider } from '../server/storage/localProvider.js';
import { SCHEMA_VERSION } from '../server/storage/migrations.js';
import { tmpDataDir } from './accountsHelper.js';

let dir: string;
let st: LocalFileStorageProvider;
const input = (email = 'Ada@Example.com') => ({ name: 'Ada', email, phoneNo: '+628123456789', expertise: 'Math' });
const col = (name: string, id = 'c1') => ({ info: { _postman_id: id, name, schema: 'x' }, item: [] });

beforeEach(async () => {
  dir = tmpDataDir();
  st = new LocalFileStorageProvider({ dataDir: dir, maxDocBytes: 2000 });
  await st.init();
});

const files = (d: string) => readdirSync(d).sort();

describe('init', () => {
  it('creates the structure and schema-version.json', () => {
    expect(files(dir)).toEqual(['_system', 'users']);
    expect(files(path.join(dir, '_system'))).toEqual(['schema-version.json', 'users-index.json']);
    expect(JSON.parse(readFileSync(path.join(dir, '_system/schema-version.json'), 'utf8')).schemaVersion).toBe(SCHEMA_VERSION);
  });
  it('fails clearly when DATA_DIR is not writable', async () => {
    const ro = path.join(tmpDataDir(), '..', 'ro');
    mkdirSync(ro);
    chmodSync(ro, 0o500);
    const bad = new LocalFileStorageProvider({ dataDir: path.join(ro, 'data') });
    await expect(bad.init()).rejects.toThrow(/not writable/);
    chmodSync(ro, 0o700);
  });
  it('refuses a data folder written by a newer schema', async () => {
    writeFileSync(path.join(dir, '_system/schema-version.json'), JSON.stringify({ schemaVersion: 99 }));
    await expect(new LocalFileStorageProvider({ dataDir: dir }).init()).rejects.toThrow(/schemaVersion 99/);
  });
});

describe('users', () => {
  it('creates folder and default files, indexes the email, never uses the email in paths', async () => {
    const u = (await st.users.create(input()))!;
    expect(u.id).toMatch(/^usr_[a-f0-9]{20}$/);
    expect(u.email).toBe('ada@example.com');
    const ud = path.join(dir, 'users', u.id);
    expect(files(ud)).toEqual(['auth.json', 'collections', 'environments', 'preferences.json', 'profile.json']);
    const walk = (p: string): string[] => readdirSync(p, { withFileTypes: true }).flatMap((e) => [e.name, ...(e.isDirectory() ? walk(path.join(p, e.name)) : [])]);
    expect(walk(dir).join('|')).not.toMatch(/ada|example/i);
    expect(await st.users.findIdByEmail('  ADA@example.com ')).toBe(u.id);
    expect((await st.users.get(u.id))!.name).toBe('Ada');
  });
  it('rejects duplicate emails case-insensitively, also under concurrency', async () => {
    const results = await Promise.all(['a@x.io', 'A@X.io', ' a@x.IO'].map((e) => st.users.create(input(e))));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await st.users.listIds()).toHaveLength(1);
  });
  it('rebuilds the index from disk and self-heals at init', async () => {
    const a = (await st.users.create(input('a@x.io')))!;
    const b = (await st.users.create(input('b@x.io')))!;
    const idx = path.join(dir, '_system/users-index.json');
    writeFileSync(idx, '{ broken');
    expect(await st.users.rebuildIndex()).toBe(2);
    expect(JSON.parse(readFileSync(idx, 'utf8')).emails).toEqual({ 'a@x.io': a.id, 'b@x.io': b.id });
    writeFileSync(idx, JSON.stringify({ schemaVersion: 1, emails: {} }));
    const fresh = new LocalFileStorageProvider({ dataDir: dir });
    await fresh.init();
    expect(await fresh.users.findIdByEmail('b@x.io')).toBe(b.id);
  });
});

describe('collections', () => {
  let uid: string;
  beforeEach(async () => {
    uid = (await st.users.create(input()))!.id;
  });
  it('writes <slug>--<id>.json pretty-printed with schemaVersion first', async () => {
    await st.collections.put(uid, 'c1', 'My API', col('My API'));
    const f = path.join(dir, 'users', uid, 'collections', 'my-api--c1.json');
    const text = readFileSync(f, 'utf8');
    expect(text).toBe(`${JSON.stringify({ schemaVersion: 1, id: 'c1', collection: col('My API') }, null, 2)}\n`);
    expect(Object.keys(JSON.parse(text))[0]).toBe('schemaVersion');
    expect((await st.collections.get(uid, 'c1'))!.info.name).toBe('My API');
  });
  it('rename moves the file but the id stays authoritative', async () => {
    await st.collections.put(uid, 'c1', 'Old', col('Old'));
    await st.collections.put(uid, 'c1', 'New Name', col('New Name'));
    expect(files(path.join(dir, 'users', uid, 'collections'))).toEqual(['new-name--c1.json']);
    // a hand-renamed slug still resolves by id
    const d = path.join(dir, 'users', uid, 'collections');
    renameSync(path.join(d, 'new-name--c1.json'), path.join(d, 'whatever--c1.json'));
    expect((await st.collections.get(uid, 'c1'))!.info.name).toBe('New Name');
    await st.collections.delete(uid, 'c1');
    expect(await st.collections.exists(uid, 'c1')).toBe(false);
  });
  it('lists good files and reports corrupt or foreign ones without failing', async () => {
    await st.collections.put(uid, 'c1', 'A', col('A'));
    const d = path.join(dir, 'users', uid, 'collections');
    writeFileSync(path.join(d, 'bad--c2.json'), '{nope');
    writeFileSync(path.join(d, 'notes.json'), '{}');
    writeFileSync(path.join(d, 'mismatch--c3.json'), JSON.stringify({ schemaVersion: 1, id: 'other', collection: {} }));
    writeFileSync(path.join(d, 'future--c4.json'), JSON.stringify({ schemaVersion: 7, id: 'c4', collection: {} }));
    const out = await st.collections.list(uid);
    expect(out.items.map((i) => i.id)).toEqual(['c1']);
    expect(out.warnings).toHaveLength(4);
  });
  it('enforces the size limit and strict ids', async () => {
    await expect(st.collections.put(uid, 'c1', 'Big', { blob: 'x'.repeat(3000) })).rejects.toMatchObject({ status: 413 });
    expect(files(path.join(dir, 'users', uid, 'collections'))).toEqual([]);
    for (const bad of ['../x', 'a/b', '', '..']) {
      await expect(st.collections.put(uid, bad, 'n', {})).rejects.toMatchObject({ status: 400 });
      await expect(st.collections.get(uid, bad)).rejects.toMatchObject({ status: 400 });
    }
    await expect(st.collections.get('../users/usr_x', 'c1')).rejects.toMatchObject({ status: 400 });
  });
  it('users cannot see each other: same id lives in separate folders', async () => {
    const other = (await st.users.create(input('b@x.io')))!.id;
    await st.collections.put(uid, 'c1', 'Mine', col('Mine'));
    expect(await st.collections.get(other, 'c1')).toBeNull();
    expect((await st.collections.list(other)).items).toEqual([]);
  });
});

describe('atomic write and locking', () => {
  it('leaves the old file intact and no temp file when the write fails', async () => {
    const d = tmpDataDir();
    mkdirSync(d, { recursive: true });
    const f = path.join(d, 'x.json');
    await atomicWriteFile(f, 'old');
    const target = path.join(d, 'dir.json');
    mkdirSync(target); // rename onto a directory fails
    await expect(atomicWriteFile(target, 'new')).rejects.toThrow();
    expect(readFileSync(f, 'utf8')).toBe('old');
    expect(files(d).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
  it('replaces content atomically (never a partial file)', async () => {
    const d = tmpDataDir();
    const f = path.join(d, 'a.json');
    await atomicWriteFile(f, 'v0');
    const big = (n: number) => JSON.stringify({ n, pad: 'y'.repeat(200_000) });
    await atomicWriteFile(f, big(0));
    let bad = 0;
    const reader = (async () => {
      for (let i = 0; i < 60; i++) {
        try { JSON.parse(readFileSync(f, 'utf8')); } catch { bad++; }
        await new Promise((r) => setImmediate(r));
      }
    })();
    await Promise.all([reader, ...Array.from({ length: 20 }, (_, i) => atomicWriteFile(f, big(i)))]);
    expect(bad).toBe(0);
    expect(files(d).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
  it('serializes concurrent read-modify-write on auth.json (no lost updates)', async () => {
    const uid = (await st.users.create(input()))!.id;
    await Promise.all(Array.from({ length: 25 }, () => st.auth.update(uid, (s) => { s.sessionsValidAfter += 1; })));
    expect((await st.auth.get(uid)).sessionsValidAfter).toBe(25);
    expect(files(path.join(dir, 'users', uid)).filter((n) => n.includes('tmp'))).toEqual([]);
  });
  it('does not write when the update callback throws', async () => {
    const uid = (await st.users.create(input()))!.id;
    await expect(st.auth.update(uid, (s) => { s.sessionsValidAfter = 5; throw new Error('boom'); })).rejects.toThrow('boom');
    expect((await st.auth.get(uid)).sessionsValidAfter).toBe(0);
  });
});

describe('applyBatch (all or nothing)', () => {
  it('applies puts, replaces and deletes together and cleans staging', async () => {
    const uid = (await st.users.create(input()))!.id;
    await st.collections.put(uid, 'c1', 'One', col('One'));
    await st.collections.put(uid, 'c2', 'Two', col('Two', 'c2'));
    await st.applyBatch(uid, [
      { kind: 'collection', op: 'put', id: 'c1', name: 'One v2', doc: col('One v2') },
      { kind: 'collection', op: 'delete', id: 'c2' },
      { kind: 'environment', op: 'put', id: 'e1', name: 'Dev', doc: { id: 'e1', name: 'Dev', values: [] } },
      { kind: 'globals', op: 'put', doc: { values: [] } },
      { kind: 'preferences', op: 'put', doc: { version: 1 } },
    ]);
    expect(files(path.join(dir, 'users', uid, 'collections'))).toEqual(['one-v2--c1.json']);
    expect(await st.environments.exists(uid, 'e1')).toBe(true);
    expect(await st.environments.getGlobals(uid)).toEqual({ values: [] });
    expect(await st.preferences.get(uid)).toEqual({ version: 1 });
    expect(files(path.join(dir, 'users', uid)).filter((n) => n.startsWith('.staging'))).toEqual([]);
  });
  it('writes nothing if any op is invalid (size limit) and rolls back a failed commit', async () => {
    const uid = (await st.users.create(input()))!.id;
    await st.collections.put(uid, 'c1', 'One', col('One'));
    await expect(
      st.applyBatch(uid, [
        { kind: 'collection', op: 'put', id: 'c1', name: 'Changed', doc: col('Changed') },
        { kind: 'collection', op: 'put', id: 'c9', name: 'Huge', doc: { blob: 'x'.repeat(5000) } },
      ]),
    ).rejects.toMatchObject({ status: 413 });
    expect((await st.collections.get(uid, 'c1'))!.info.name).toBe('One');
    expect(await st.collections.exists(uid, 'c9')).toBe(false);

    // Force a commit-phase failure: the environments folder is read-only, so the second op fails
    // after the first one already replaced c1. The rollback must restore c1.
    const envDir = path.join(dir, 'users', uid, 'environments');
    chmodSync(envDir, 0o500);
    try {
      await expect(
        st.applyBatch(uid, [
          { kind: 'collection', op: 'put', id: 'c1', name: 'One', doc: col('Changed again') },
          { kind: 'collection', op: 'put', id: 'c7', name: 'New', doc: col('New', 'c7') },
          { kind: 'environment', op: 'put', id: 'e7', name: 'Env', doc: { id: 'e7', name: 'Env', values: [] } },
        ]),
      ).rejects.toThrow();
    } finally {
      chmodSync(envDir, 0o700);
    }
    const d = path.join(dir, 'users', uid, 'collections');
    expect((await st.collections.get(uid, 'c1'))!.info.name).toBe('One');
    expect(files(d)).toEqual(['one--c1.json']);
    expect(files(path.join(dir, 'users', uid)).filter((n) => n.startsWith('.staging'))).toEqual([]);
  });
});

describe('preferences, workspace, globals', () => {
  it('round-trip through envelopes with schemaVersion', async () => {
    const uid = (await st.users.create(input()))!.id;
    await st.preferences.put(uid, { general: { a: 1 } });
    await st.workspace.put(uid, { revision: 3 });
    expect(JSON.parse(readFileSync(path.join(dir, 'users', uid, 'preferences.json'), 'utf8'))).toEqual({ schemaVersion: 1, settings: { general: { a: 1 } } });
    expect(await st.workspace.get(uid)).toEqual({ revision: 3 });
    await st.workspace.clear(uid);
    expect(await st.workspace.get(uid)).toBeNull();
  });
});
