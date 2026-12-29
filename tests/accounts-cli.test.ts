import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../server/cli.js';
import { LocalFileStorageProvider } from '../server/storage/localProvider.js';
import { migrateLegacy } from '../server/legacyMigration.js';
import { tmpDataDir } from './accountsHelper.js';

const person = { name: 'Ada', email: 'ada@example.com', phoneNo: '+628123456789', expertise: 'Math' };
const run = async (dir: string, args: string[]) => {
  const out: string[] = [];
  const code = await runCli(args, { DATA_DIR: dir, STORAGE_PROVIDER: 'local' }, (s) => out.push(s));
  return { code, out: out.join('\n') };
};

/** Builds the pre-accounts layout in `root`. */
function legacyLayout(root: string) {
  mkdirSync(path.join(root, 'collections'), { recursive: true });
  mkdirSync(path.join(root, 'environments'), { recursive: true });
  const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
  writeFileSync(path.join(root, 'collections', 'aaaa-1111.json'), JSON.stringify({ info: { _postman_id: 'aaaa-1111', name: 'Old Col', schema }, item: [] }));
  writeFileSync(path.join(root, 'collections', 'broken.json'), '{nope');
  writeFileSync(path.join(root, 'environments', 'env-1.json'), JSON.stringify({ id: 'env-1', name: 'Prod', values: [{ key: 'a', value: 'b' }] }));
  writeFileSync(path.join(root, 'environments', 'globals.json'), JSON.stringify({ name: 'Globals', values: [{ key: 'g', value: '1' }] }));
  writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ version: 1, general: { autoRevealActiveRequest: false }, logging: { enabled: false, maxEntries: 10, maxBytes: 100000, storeSensitive: false } }));
  writeFileSync(path.join(root, 'workspace.json'), JSON.stringify({ version: 1, savedAt: 1, revision: 4, activeUid: 'x', tabs: [{ uid: 'x', name: 'n', method: 'GET', url: 'http://old', params: [], headers: [], auth: {}, body: {}, timeoutMs: 1, dirty: false, corsOrigin: '' }], environmentId: null, collapsed: [], autoSaveToCollection: false }));
}

describe('CLI', () => {
  it('rebuild-index restores users-index.json from disk', async () => {
    const dir = tmpDataDir();
    const st = new LocalFileStorageProvider({ dataDir: dir });
    await st.init();
    const u = (await st.users.create(person))!;
    writeFileSync(path.join(dir, '_system/users-index.json'), 'garbage');
    const r = await run(dir, ['rebuild-index']);
    expect(r).toMatchObject({ code: 0 });
    expect(r.out).toContain('1 user');
    expect(JSON.parse(readFileSync(path.join(dir, '_system/users-index.json'), 'utf8')).emails).toEqual({ 'ada@example.com': u.id });
  });

  it('export-user then import-user into another user, by email', async () => {
    const dir = tmpDataDir();
    const st = new LocalFileStorageProvider({ dataDir: dir });
    await st.init();
    const a = (await st.users.create(person))!;
    await st.users.create({ ...person, email: 'b@example.com' });
    await st.collections.put(a.id, 'c1', 'Mine', { info: { _postman_id: 'c1', name: 'Mine', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] });
    const zip = path.join(dir, '..', 'out.zip');
    expect((await run(dir, ['export-user', 'ada@example.com', '--out', zip])).code).toBe(0);
    const r = await run(dir, ['import-user', 'B@example.com', zip, '--strategy', 'skip']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).collections.added).toBe(1);
    const b = (await st.users.findIdByEmail('b@example.com'))!;
    expect(await st.collections.exists(b, 'c1')).toBe(true);
  });

  it('reports usage errors', async () => {
    const dir = tmpDataDir();
    expect((await run(dir, [])).code).toBe(1);
    expect((await run(dir, ['nope'])).code).toBe(1);
    await expect(run(dir, ['export-user', 'ghost@example.com', '--out', 'x.zip'])).rejects.toThrow(/No user/);
  });
});

describe('legacy migration', () => {
  it('copies old-format data into a user, leaves originals, and is idempotent', async () => {
    const dir = tmpDataDir();
    legacyLayout(dir);
    const st = new LocalFileStorageProvider({ dataDir: dir });
    await st.init();
    const u = (await st.users.create(person))!;
    const before = readdirSync(path.join(dir, 'collections')).sort();

    const dry = await run(dir, ['migrate-legacy', 'ada@example.com', '--dry-run']);
    expect(dry.code).toBe(0);
    expect(await st.collections.exists(u.id, 'aaaa-1111')).toBe(false);

    const r = await run(dir, ['migrate-legacy', 'ada@example.com']);
    expect(r.code).toBe(0);
    const rep = JSON.parse(r.out);
    expect(rep).toMatchObject({ collections: 1, environments: 1, globals: true, settings: 'applied', workspace: 'copied' });
    expect(rep.warnings.length).toBe(1); // broken.json

    expect(existsSync(path.join(dir, 'users', u.id, 'collections', `old-col--aaaa-1111.json`))).toBe(true);
    expect((await st.environments.get(u.id, 'env-1'))!.name).toBe('Prod');
    expect((await st.environments.getGlobals(u.id))!.values).toEqual([{ key: 'g', value: '1', type: 'default', enabled: true }]);
    expect((await st.preferences.get(u.id))!.logging.enabled).toBe(false);
    expect((await st.workspace.get(u.id))!.revision).toBe(4);
    expect(readdirSync(path.join(dir, 'collections')).sort()).toEqual(before);
    expect(existsSync(path.join(dir, '_system/legacy-migrated.json'))).toBe(true);

    await expect(run(dir, ['migrate-legacy', 'ada@example.com'])).rejects.toThrow(/already migrated/);
    const again = await run(dir, ['migrate-legacy', 'ada@example.com', '--force']);
    expect(JSON.parse(again.out)).toMatchObject({ collections: 0, environments: 0, globals: false, settings: 'kept', workspace: 'kept' });
  });

  it('does not overwrite data the user already has', async () => {
    const dir = tmpDataDir();
    legacyLayout(dir);
    const st = new LocalFileStorageProvider({ dataDir: dir });
    await st.init();
    const u = (await st.users.create(person))!;
    await st.collections.put(u.id, 'aaaa-1111', 'Newer', { info: { _postman_id: 'aaaa-1111', name: 'Newer' }, item: [] });
    const rep = await migrateLegacy(st, u.id, dir);
    expect(rep.collections).toBe(0);
    expect((await st.collections.get(u.id, 'aaaa-1111'))!.info.name).toBe('Newer');
  });

  it('works from a different --from folder', async () => {
    const dir = tmpDataDir();
    const old = path.join(path.dirname(dir), 'old-data');
    legacyLayout(old);
    const st = new LocalFileStorageProvider({ dataDir: dir });
    await st.init();
    await st.users.create(person);
    const r = await run(dir, ['migrate-legacy', 'ada@example.com', '--from', old]);
    expect(JSON.parse(r.out).collections).toBe(1);
  });
});
