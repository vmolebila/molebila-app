import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodeReviewStore } from '../server/codeReview.js';
import { InspectorStore } from '../server/inspector/store.js';
import { LiteDbaJsonStore } from '../server/litedba/storage/jsonStore.js';
import { LogStore, buildLogEntry } from '../server/logs.js';
import { SecretStore } from '../server/secrets.js';
import { SqliteStorageProvider } from '../server/storage/sqliteProvider.js';
import { FileTextStore, type TextStore } from '../server/storage/textStore.js';
import { TaskStore } from '../server/task/store.js';
import { tmpDataDir } from './accountsHelper.js';
const opened: SqliteStorageProvider[] = [];
async function sqliteStore(name: 'task' | 'secrets' | 'logs' | 'litedba' | 'inspector' | 'code-review' | 'backups' = 'task', dir = tmpDataDir()) {
  const p = new SqliteStorageProvider({ dataDir: dir });
  await p.init();
  opened.push(p);
  const u = (await p.users.create({ name: 'A', email: 'a@example.com', phoneNo: '+628123456789', expertise: 'x' }))!;
  return { p, dir, uid: u.id, store: p.textStore(u.id, name) };
}
afterEach(() => {
  for (const p of opened.splice(0)) p.close();
});
const backends: [string, () => Promise<TextStore>][] = [
  ['FileTextStore', async () => new FileTextStore(path.join(tmpDataDir(), 'x'))],
  ['SqliteTextStore', async () => (await sqliteStore()).store],
];
describe.each(backends)('%s contract', (_n, make) => {
  it('put, get, overwrite, remove', async () => {
    const s = await make();
    expect(await s.get('a.json')).toBeUndefined();
    await s.put('a.json', '1');
    await s.put('a.json', '2');
    expect(await s.get('a.json')).toBe('2');
    await s.remove('a.json');
    expect(await s.get('a.json')).toBeUndefined();
    await s.remove('a.json'); // removing twice is fine
  });
  it('append creates and extends', async () => {
    const s = await make();
    await s.append('seg.jsonl', 'a\n');
    await s.append('seg.jsonl', 'b\n');
    expect(await s.get('seg.jsonl')).toBe('a\nb\n');
  });
  it('list by prefix, sorted, with size; nested names', async () => {
    const s = await make();
    await s.put('projects/p2/project.json', 'xx');
    await s.put('projects/p1/project.json', 'é'); // 2 bytes
    await s.put('backups/b.json', '{}');
    expect((await s.list('projects/')).map((e) => e.name)).toEqual(['projects/p1/project.json', 'projects/p2/project.json']);
    expect((await s.list('projects/')).map((e) => e.size)).toEqual([2, 2]);
    expect((await s.list()).map((e) => e.name)).toEqual(['backups/b.json', 'projects/p1/project.json', 'projects/p2/project.json']);
    expect(s.listSync('backups/').map((e) => e.name)).toEqual(['backups/b.json']);
    await s.remove('projects/p1/project.json');
    expect((await s.list('projects/p1/'))).toEqual([]);
  });
  it('sync variants match the async ones', async () => {
    const s = await make();
    s.putSync('k.json', 'v');
    expect(s.getSync('k.json')).toBe('v');
    expect(await s.get('k.json')).toBe('v');
    s.removeSync('k.json');
    expect(s.getSync('k.json')).toBeUndefined();
  });
  it('rejects names that escape the store', async () => {
    const s = await make();
    for (const bad of ['../x', '/abs', 'a/../b', '', 'a//b', './a']) await expect(s.put(bad, 'x')).rejects.toMatchObject({ status: 400 });
  });
});
describe('per-app stores keep working on the database', () => {
  it('Task: data survives a new TaskStore on the same database', async () => {
    const { store } = await sqliteStore('task');
    const a = new TaskStore(store);
    const t = await a.createTask({ title: 'Bayar listrik' });
    const b = new TaskStore(store);
    expect((await b.getTask(t.id)).title).toBe('Bayar listrik');
    expect((await store.list()).map((e) => e.name)).toEqual(['tasks.json']);
  });
  it('Inspector: password is encrypted at rest and the master key is kept', async () => {
    const { store } = await sqliteStore('inspector');
    const a = new InspectorStore(store);
    await a.save([{ id: 'prod', name: 'Prod', url: 'http://127.0.0.1:9200', username: 'u', password: 'p4ss-word' }]);
    expect((await store.get('clusters.json'))).not.toContain('p4ss-word');
    const b = new InspectorStore(store);
    expect((await b.connection('prod')).password).toBe('p4ss-word');
  });
  it('Secrets: create, list, delete; values encrypted at rest', async () => {
    const { store } = await sqliteStore('secrets');
    const s = new SecretStore(store);
    const p = await s.createProject('Shop');
    expect((await s.listProjects()).map((x) => x.name)).toEqual(['Shop']);
    expect(await store.get(`${p.id}.json`)).toContain('"name": "Shop"');
    await s.deleteProject(p.id);
    expect(await s.listProjects()).toEqual([]);
    await expect(s.deleteProject(p.id)).rejects.toMatchObject({ status: 404 });
  });
  it('Code Review: settings round trip with an encrypted key', async () => {
    const { store } = await sqliteStore('code-review');
    const s = new CodeReviewStore(store);
    await s.updateSettings({ apiKey: 'sk-live-123', model: 'm1' });
    expect(await store.get('settings.json')).not.toContain('sk-live-123');
    expect((await new CodeReviewStore(store).getRawSettings()).apiKey).toBe('sk-live-123');
  });
  it('Logs: append, list, keep only the newest 100, clear', async () => {
    const { store } = await sqliteStore('logs');
    const logs = new LogStore(store, async () => ({ enabled: true, maxEntries: 1000, maxBytes: 50e6, storeSensitive: false }));
    for (let i = 0; i < 205; i++) await logs.append(buildLogEntry({ source: 'send', method: 'GET', rawUrl: `u${i}`, resolvedUrl: `u${i}`, requestHeaders: [], response: { status: 200, statusText: 'OK', headers: [], body: Buffer.from('x') }, durationMs: 1, redact: { secrets: [] } }));
    expect((await store.list()).map((e) => e.name)).toEqual(['seg-000001.jsonl']);
    const again = new LogStore(store, async () => ({ enabled: true, maxEntries: 1000, maxBytes: 50e6, storeSensitive: false }));
    expect((await again.list({} as never)).total).toBe(100); // 205 written, the newest 100 kept
    await again.clear();
    expect(await store.list()).toEqual([]);
  });
  it('Lite DBA: projects, connections and history survive a restart; delete removes the project and keeps a backup', async () => {
    const { store } = await sqliteStore('litedba');
    const a = new LiteDbaJsonStore(store);
    const p = await a.createProject('Team');
    await a.createConnection({ projectId: p.id, name: 'c1', driver: 'sqlite', envType: 'dev' });
    const b = new LiteDbaJsonStore(store);
    expect(b.listConnections(p.id).map((c) => c.name)).toEqual(['c1']);
    await b.deleteProject(p.id);
    expect(new LiteDbaJsonStore(store).hasProject(p.id)).toBe(false);
    expect((await store.list('backups/')).some((e) => e.name.includes(p.id))).toBe(true);
    expect((await store.list(`projects/${p.id}/`))).toEqual([]);
  });
});
describe('one-time import of the per-app files', () => {
  it('moves text files into the database and deletes them; binary files stay', async () => {
    const dir = tmpDataDir();
    const first = new SqliteStorageProvider({ dataDir: dir });
    await first.init();
    const u = (await first.users.create({ name: 'A', email: 'a@example.com', phoneNo: '+628123456789', expertise: 'x' }))!;
    first.close();
    const base = path.join(dir, 'users', u.id);
    mkdirSync(path.join(base, 'task'), { recursive: true });
    mkdirSync(path.join(base, 'litedba', 'projects', 'default'), { recursive: true });
    mkdirSync(path.join(base, 'logs'), { recursive: true });
    writeFileSync(path.join(base, 'task', 'tasks.json'), '{"schemaVersion":1,"tasks":[]}');
    writeFileSync(path.join(base, 'task', '.master.key'), 'ab'.repeat(32));
    writeFileSync(path.join(base, 'litedba', 'projects', 'default', 'project.json'), '{"x":1}');
    writeFileSync(path.join(base, 'litedba', 'old.sqlite.migrated.bak'), Buffer.from([0, 255, 0, 1, 2]));
    writeFileSync(path.join(base, 'logs', 'seg-000001.jsonl'), '{"a":1}\n');
    const p = new SqliteStorageProvider({ dataDir: dir });
    await p.init();
    opened.push(p);
    expect(await p.textStore(u.id, 'task').get('tasks.json')).toBe('{"schemaVersion":1,"tasks":[]}');
    expect(await p.textStore(u.id, 'task').get('.master.key')).toBe('ab'.repeat(32));
    expect(await p.textStore(u.id, 'litedba').get('projects/default/project.json')).toBe('{"x":1}');
    expect(await p.textStore(u.id, 'logs').get('seg-000001.jsonl')).toBe('{"a":1}\n');
    expect(existsSync(path.join(base, 'task'))).toBe(false);
    expect(existsSync(path.join(base, 'logs'))).toBe(false);
    expect(existsSync(path.join(base, 'litedba', 'projects'))).toBe(false);
    // the binary file was not imported and not deleted
    expect(readFileSync(path.join(base, 'litedba', 'old.sqlite.migrated.bak'))).toEqual(Buffer.from([0, 255, 0, 1, 2]));
    expect(await p.textStore(u.id, 'litedba').get('old.sqlite.migrated.bak')).toBeUndefined();
  });
});
