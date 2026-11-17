import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { createApp } from '../server/app.js';
import {
  BUNDLE_VERSION,
  canonicalJson,
  checksumOf,
  computeTarget,
  isSafeEntryName,
  makeBundle,
  parseImport,
  planImport,
  readZip,
  stripSecrets,
  type DataState,
} from '../server/data.js';
import { defaults } from '../server/settings.js';

const fx = (n: string) => readFileSync(path.join(__dirname, 'fixtures', n));
const SECRET = 'dummy-secret-123';
const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const b64 = (s: string | Buffer | Uint8Array) => Buffer.from(s as any).toString('base64');

// ---------- unit ----------

const col = (id: string, name: string, extra: object = {}) => ({ info: { _postman_id: id, name, schema: SCHEMA }, item: [], ...extra });
const env = (id: string, name: string, values: object[] = []) => ({ id, name, values, _postman_variable_scope: 'environment' });
const state = (over: Partial<DataState> = {}): DataState => ({
  collections: [],
  environments: [],
  globals: { id: 'globals', name: 'Globals', values: [], _postman_variable_scope: 'globals' },
  settings: defaults(),
  workspace: null,
  logs: [],
  ...over,
});

describe('bundle (unit)', () => {
  it('canonical JSON is key-order independent; checksum detects changes', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: undefined }] })).toBe('{"a":[{"d":2}],"b":1}');
    expect(checksumOf({ a: 1, b: 2 })).toBe(checksumOf({ b: 2, a: 1 }));
    expect(checksumOf({ a: 1 })).not.toBe(checksumOf({ a: 2 }));
    expect(checksumOf({})).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
  it('makeBundle shape, includes and secret stripping', () => {
    const st = state({ environments: [env('e1', 'E', [{ key: 'tok', value: SECRET, type: 'secret' }, { key: 'u', value: 'x' }])], globals: { id: 'globals', name: 'Globals', values: [{ key: 'gs', value: SECRET, type: 'secret' }], _postman_variable_scope: 'globals' } });
    const b = makeBundle(st, ['environments', 'globals', 'logs'], false);
    expect(b).toMatchObject({ format: 'molebila-backup', version: BUNDLE_VERSION, app: { name: 'molebila' }, includes: ['environments', 'globals', 'logs'], secretsIncluded: false });
    expect(b.checksum).toBe(checksumOf(b.data));
    expect(JSON.stringify(b)).not.toContain(SECRET);
    expect(b.data.environments![0].values).toEqual([{ key: 'tok', value: '', type: 'secret' }, { key: 'u', value: 'x' }]);
    expect(makeBundle(st, ['environments'], true).data.environments![0].values[0].value).toBe(SECRET);
    expect(b.data.collections).toBeUndefined();
  });
  it('stripSecrets also scrubs logs and drafts', () => {
    const s = stripSecrets({ environments: [env('e', 'E', [{ key: 't', value: SECRET, type: 'secret' }])], logs: [{ resolvedUrl: `http://h?x=${SECRET}` } as any] });
    expect(JSON.stringify(s)).not.toContain(SECRET);
  });
});

describe('import detection (unit)', () => {
  const one = (name: string, v: unknown) => parseImport([{ name, data: Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)) }]);
  it('a) bundle: version and checksum handling', () => {
    const b = makeBundle(state({ collections: [col('c1', 'C')] }), ['collections'], false);
    expect(one('b.json', b).collections).toHaveLength(1);
    expect(one('b.json', b).warnings).toEqual([]);
    const tampered = { ...b, data: { ...b.data, collections: [col('c1', 'Changed')] } };
    expect(one('b.json', tampered).warnings.join(' ')).toMatch(/checksum does not match/);
    expect(() => one('b.json', { ...b, version: 99 })).toThrow(/newer molebila/);
  });
  it('b) Postman collections v2.0 and v2.1 (unknown fields kept)', () => {
    const p20 = parseImport([{ name: 'v20.json', data: fx('postman_v20.collection.json') }]);
    expect(p20.collections[0].info.schema).toBe(SCHEMA);
    expect(p20.collections[0]['x-legacy-extra']).toEqual([1, 2, 3]);
    const p21 = parseImport([{ name: 'v21.json', data: fx('sample.postman_collection.json') }]);
    expect(p21.collections[0]['x-unknown-field']).toEqual({ keep: 'me' });
  });
  it('c) environment and globals files', () => {
    const p = parseImport([
      { name: 'env.json', data: fx('sample.postman_environment.json') },
      { name: 'g.json', data: Buffer.from(JSON.stringify({ values: [{ key: 'g', value: '1' }], _postman_variable_scope: 'globals' })) },
    ]);
    expect(p.environments.map((e) => e.name)).toEqual(['Fixture Env']);
    expect(p.globals!.values.map((v: any) => v.key)).toEqual(['g']);
    expect(p.secretsPresent).toBe(true);
  });
  it('d) dump-style: reports recognized and ignored parts', () => {
    const p = parseImport([{ name: 'dump.json', data: fx('postman_dump.json') }]);
    expect(p.collections.map((c) => c.info.name)).toEqual(['Dump v2.1 collection']);
    expect(p.environments.map((e) => e.name)).toEqual(['Dump env']);
    expect(p.globals!.values[0].key).toBe('g_from_dump');
    expect(p.recognized.join('\n')).toMatch(/data dump/);
    expect(p.warnings.join('\n')).toMatch(/v1 collection format is not supported/);
    expect(p.warnings.join('\n')).toMatch(/headerPresets/);
  });
  it('e) ZIP read in memory; unknown/invalid entries become warnings', () => {
    const zip = zipSync({ 'collections/a.json': strToU8(JSON.stringify(col('z1', 'Zipped'))), 'readme.txt': strToU8('hi'), 'bad.json': strToU8('{nope') });
    const p = parseImport([{ name: 'x.zip', data: Buffer.from(zip) }]);
    expect(p.collections.map((c) => c.info.name)).toEqual(['Zipped']);
    expect(p.warnings.join(' ')).toMatch(/bad\.json: not valid JSON/);
  });
  it('pasted JSON and unrecognized content', () => {
    expect(parseImport([], JSON.stringify(col('p', 'Pasted'))).collections).toHaveLength(1);
    expect(one('x.json', { hello: 1 }).warnings[0]).toMatch(/not recognized/);
    expect(one('x.json', 'not json').warnings[0]).toMatch(/not valid JSON/);
  });
});

describe('ZIP safety (unit)', () => {
  it('rejects path traversal / absolute entry names', () => {
    for (const n of ['../x.json', 'a/../../x.json', '/etc/x.json', 'C:\\x.json', '..\\x.json']) expect(isSafeEntryName(n)).toBe(false);
    expect(isSafeEntryName('collections/a.json')).toBe(true);
    const zip = zipSync({ '../evil.json': strToU8('{}') });
    expect(() => readZip(zip)).toThrow(/path traversal/);
  });
  it('rejects more than 500 entries', () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 501; i++) files[`f${i}.json`] = strToU8('{}');
    expect(() => readZip(zipSync(files))).toThrow(/more than 500 entries/);
  });
  it('rejects more than 50 MB uncompressed (zip bomb)', () => {
    const zip = zipSync({ 'big.json': new Uint8Array(51 * 1024 * 1024) }, { level: 9 });
    expect(zip.length).toBeLessThan(1024 * 1024);
    expect(() => readZip(zip)).toThrow(/50 MB uncompressed/);
  });
});

describe('strategies (unit)', () => {
  const existing = state({ collections: [col('c1', 'One'), col('c2', 'Two')], environments: [env('e1', 'Env')] });
  const incoming = () => parseImport([], JSON.stringify(makeBundle(state({ collections: [col('c1', 'One changed'), col('c3', 'Two')], environments: [env('e1', 'Env', [{ key: 'k', value: 'v' }])] }), ['collections', 'environments'], true)));
  it('merge: keeps existing, adds imported with new ids on id conflict', () => {
    const { target, stats } = computeTarget(existing, incoming(), { strategy: 'merge' });
    expect(target.collections.map((c) => c.info.name).sort()).toEqual(['One', 'One changed', 'Two', 'Two']);
    expect(target.collections.find((c) => c.info.name === 'One changed')!.info._postman_id).not.toBe('c1');
    expect(target.environments).toHaveLength(2);
    expect(stats.renamedIds).toBe(2);
  });
  it('overwrite: replaces same id, adds others', () => {
    const { target, affectedCollectionIds } = computeTarget(existing, incoming(), { strategy: 'overwrite' });
    expect(target.collections.map((c) => `${c.info._postman_id}:${c.info.name}`).sort()).toEqual(['c1:One changed', 'c2:Two', 'c3:Two']);
    expect(target.environments[0].values).toHaveLength(1);
    expect(affectedCollectionIds).toEqual(['c1']);
  });
  it('replace: only the imported items of included types remain', () => {
    const { target, affectedCollectionIds } = computeTarget(existing, incoming(), { strategy: 'replace' });
    expect(target.collections.map((c) => c.info._postman_id).sort()).toEqual(['c1', 'c3']);
    expect(affectedCollectionIds.sort()).toEqual(['c1', 'c2']);
  });
  it('identical items are skipped; plan marks New / Conflict', () => {
    const p = parseImport([], JSON.stringify(col('c1', 'One')));
    expect(computeTarget(existing, p, { strategy: 'merge' }).target.collections).toHaveLength(2);
    const plan = planImport(incoming(), existing);
    expect(plan.items.map((i) => [i.name, i.status, i.conflictBy])).toEqual([
      ['One changed', 'conflict', 'id'],
      ['Two', 'conflict', 'name'],
      ['Env', 'conflict', 'id'],
    ]);
  });
});

// ---------- integration ----------

let root: string;
let app: ReturnType<typeof createApp>['app'];
const mk = (hooks?: { failAfterWrites?: number }) => createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent', dataHooks: hooks }).app;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'mb-data-'));
  app = mk();
});

async function seed() {
  const c = (await request(app).post('/api/collections/import').send({ data: JSON.parse(fx('sample.postman_collection.json').toString()) })).body;
  const e = (await request(app).post('/api/environments').send({ name: 'Dev', values: [{ key: 'base_url', value: 'http://127.0.0.1:9' }, { key: 'token', value: SECRET, type: 'secret' }] })).body;
  await request(app).put('/api/globals').send({ values: [{ key: 'g', value: '1', enabled: true }, { key: 'gs', value: SECRET, type: 'secret', enabled: true }] });
  await request(app).put('/api/settings').send({ general: { autoSaveToCollection: true }, logging: { maxEntries: 123 } });
  return { c, e };
}
const snapshotState = async (a = app) => ({
  collections: (await request(a).get('/api/collections')).body.collections,
  environments: (await request(a).get('/api/environments')).body.environments,
  globals: (await request(a).get('/api/globals')).body,
  settings: (await request(a).get('/api/settings')).body,
});
const exportFile = async (q = 'secrets=1') => {
  const r = await request(app).get(`/api/data/export?${q}`).buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  return { res: r, buf: r.body as Buffer };
};
const files = (...f: [string, Buffer | string][]) => f.map(([name, d]) => ({ name, base64: b64(d) }));
const listAll = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? listAll(path.join(dir, d.name)).map((x) => `${d.name}/${x}`) : [`${d.name}:${statSync(path.join(dir, d.name)).mtimeMs}:${statSync(path.join(dir, d.name)).size}`])) : []);

describe('data export/import (integration)', () => {
  it('export -> wipe data dir -> import -> deep-equal collections, environments, globals (+settings)', async () => {
    await seed();
    const before = await snapshotState();
    const { res, buf } = await exportFile('secrets=1');
    expect(res.headers['content-disposition']).toMatch(/filename="molebila-backup-\d{8}-\d{6}\.json"/);
    const bundle = JSON.parse(buf.toString());
    expect(buf.toString()).toContain('\n  "format": "molebila-backup"'); // pretty-printed
    expect(bundle.includes).toEqual(['collections', 'environments', 'globals', 'settings']);
    rmSync(root, { recursive: true, force: true });
    app = mk();
    expect((await request(app).get('/api/collections')).body.collections).toEqual([]);
    const r = await request(app).post('/api/data/import/apply').send({ files: files(['backup.json', buf]), strategy: 'merge' });
    expect(r.status).toBe(200);
    const after = await snapshotState();
    expect(after.collections).toEqual(before.collections);
    expect(after.environments).toEqual(before.environments);
    expect(after.globals).toEqual(before.globals);
    expect(after.settings).toEqual(before.settings);
    expect(after.collections[0]['x-unknown-field']).toEqual({ keep: 'me' });
  });

  it('with secrets OFF no dummy secret appears anywhere in the export (even with logs and drafts)', async () => {
    await seed();
    await request(app).put('/api/settings').send({ logging: { storeSensitive: true } });
    await request(app).post('/api/proxy').send({ url: `http://127.0.0.1:1/?token=${SECRET}` }); // logged in plain text
    await request(app).put('/api/workspace').send({ snapshot: { version: 1, savedAt: 1, revision: 0, activeUid: 't', tabs: [{ uid: 't', method: 'GET', url: `http://x/${SECRET}` }], environmentId: null, collapsed: [], autoSaveToCollection: false }, baseRevision: 0 });
    const { buf } = await exportFile('include=collections,environments,globals,settings,workspace,logs');
    const text = buf.toString();
    expect(text).not.toContain(SECRET);
    const b = JSON.parse(text);
    expect(b.secretsIncluded).toBe(false);
    expect(b.data.environments[0].values.find((v: any) => v.key === 'token')).toMatchObject({ value: '', type: 'secret' });
    expect(b.data.logs).toHaveLength(1);
    const zip = await exportFile('format=zip');
    expect(Buffer.from(zip.buf).includes(Buffer.from(SECRET))).toBe(false);
  });

  it('preview writes NOTHING to disk and reports New/Conflict, warnings, secrets', async () => {
    await seed();
    const before = listAll(root);
    const r = await request(app).post('/api/data/import/preview').send({ files: files(['dump.json', fx('postman_dump.json')], ['c.json', fx('sample.postman_collection.json')]) });
    expect(r.status).toBe(200);
    expect(r.body.counts.collections).toEqual({ total: 2, new: 1, conflict: 1 });
    expect(r.body.counts.environments).toEqual({ total: 1, new: 1, conflict: 0 });
    expect(r.body.secretsPresent).toBe(true);
    expect(r.body.warnings.join(' ')).toMatch(/v1 collection/);
    expect(listAll(root)).toEqual(before);
  });

  it('Postman v2.0/v2.1, environment and dump fixtures import', async () => {
    const r = await request(app).post('/api/data/import/apply').send({
      files: files(['v20.json', fx('postman_v20.collection.json')], ['v21.json', fx('sample.postman_collection.json')], ['env.json', fx('sample.postman_environment.json')], ['dump.json', fx('postman_dump.json')]),
      strategy: 'merge',
    });
    expect(r.status).toBe(200);
    const s = await snapshotState();
    expect(s.collections.map((c: any) => c.info.name).sort()).toEqual(['Dump v2.1 collection', 'Fixture API', 'Legacy v2.0 API']);
    expect(s.collections.find((c: any) => c.info.name === 'Legacy v2.0 API')['x-legacy-extra']).toEqual([1, 2, 3]);
    expect(s.environments.map((e: any) => e.name).sort()).toEqual(['Dump env', 'Fixture Env']);
    expect(s.environments.find((e: any) => e.name === 'Fixture Env').color).toBe('#FF6C37');
    expect(s.globals.values.map((v: any) => v.key)).toEqual(['g_from_dump']);
  });

  it('Overwrite and Replace create a pre-import snapshot; Replace requires typing REPLACE', async () => {
    await seed();
    const bundle = (await exportFile('secrets=1')).buf;
    expect((await request(app).post('/api/data/import/apply').send({ files: files(['b.json', bundle]), strategy: 'replace' })).status).toBe(400);
    expect((await request(app).post('/api/data/import/apply').send({ files: files(['b.json', bundle]), strategy: 'replace', confirm: 'replace' })).status).toBe(400);
    const r1 = await request(app).post('/api/data/import/apply').send({ files: files(['b.json', bundle]), strategy: 'overwrite' });
    expect(r1.body.snapshot).toMatch(/^pre-import-\d{8}-\d{6}-\d{3}$/);
    const r2 = await request(app).post('/api/data/import/apply').send({ files: files(['c.json', fx('postman_v20.collection.json')]), strategy: 'replace', confirm: 'REPLACE' });
    expect(r2.status).toBe(200);
    expect((await request(app).get('/api/collections')).body.collections.map((c: any) => c.info.name)).toEqual(['Legacy v2.0 API']);
    expect((await request(app).get('/api/environments')).body.environments).toHaveLength(1); // environments not in the file: untouched
    const backups = (await request(app).get('/api/data/backups')).body.backups;
    expect(backups).toHaveLength(2);
    const snap = JSON.parse(readFileSync(path.join(root, 'backups', `${r2.body.snapshot}.json`), 'utf8'));
    expect(snap.data.collections.map((c: any) => c.info.name)).toEqual(['Fixture API']);
    // restore the snapshot taken before the replace
    const restored = await request(app).post(`/api/data/backups/${r2.body.snapshot}/restore`).send({ confirm: 'REPLACE' });
    expect(restored.status).toBe(200);
    expect((await request(app).get('/api/collections')).body.collections.map((c: any) => c.info.name)).toEqual(['Fixture API']);
    // download + delete
    const dl = await request(app).get(`/api/data/backups/${r2.body.snapshot}/download`);
    expect(dl.headers['content-disposition']).toMatch(/pre-import-/);
    expect((await request(app).delete(`/api/data/backups/${r2.body.snapshot}`)).status).toBe(204);
    expect((await request(app).get(`/api/data/backups/..%2F..%2Fsettings/download`)).status).toBe(400);
  });

  it('keeps only the newest 10 pre-import snapshots', async () => {
    await seed();
    const bundle = (await exportFile('secrets=1')).buf;
    for (let i = 0; i < 12; i++) await request(app).post('/api/data/import/apply').send({ files: files(['b.json', bundle]), strategy: 'overwrite' });
    expect((await request(app).get('/api/data/backups')).body.backups).toHaveLength(10);
  });

  it('an injected mid-apply failure rolls everything back', async () => {
    await seed();
    const before = await snapshotState();
    const failing = mk({ failAfterWrites: 2 });
    const r = await request(failing).post('/api/data/import/apply').send({
      files: files(['v20.json', fx('postman_v20.collection.json')], ['env.json', fx('sample.postman_environment.json')], ['dump.json', fx('postman_dump.json')]),
      strategy: 'replace',
      confirm: 'REPLACE',
    });
    expect(r.status).toBe(500);
    expect(r.body.error).toMatch(/rolled back/);
    const after = await snapshotState(mk());
    expect(after.collections).toEqual(before.collections);
    expect(after.environments).toEqual(before.environments);
    expect(after.globals).toEqual(before.globals);
    expect(after.settings).toEqual(before.settings);
  });

  it('friendly errors: invalid/corrupted files, nothing importable, newer version, oversized upload', async () => {
    let r = await request(app).post('/api/data/import/apply').send({ files: files(['x.json', '{broken']), strategy: 'merge' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Nothing importable/);
    r = await request(app).post('/api/data/import/preview').send({ files: files(['x.json', '{broken']) });
    expect(r.body.warnings[0]).toMatch(/not valid JSON/);
    r = await request(app).post('/api/data/import/preview').send({ text: JSON.stringify({ format: 'molebila-backup', version: 2, data: {} }) });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/newer molebila/);
    r = await request(app).post('/api/data/import/preview').send({ files: files(['evil.zip', Buffer.from(zipSync({ '../../evil.json': strToU8('{}') }))]) });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/path traversal/);
    r = await request(app).post('/api/data/import/preview').send({});
    expect(r.status).toBe(400);
    r = await request(app).post('/api/data/import/preview').send({ files: files(['big.json', Buffer.alloc(51 * 1024 * 1024, 32)]) });
    expect(r.status).toBe(413);
  });

  it('path-traversal ids in imported items are replaced by safe ids', async () => {
    const c = col('../../evil', 'Evil');
    const e = env('../../evil-env', 'EvilEnv');
    const r = await request(app).post('/api/data/import/apply').send({ text: JSON.stringify({ collections: [c], environments: [e] }), strategy: 'overwrite' });
    expect(r.status).toBe(200);
    const s = await snapshotState();
    expect(s.collections[0].info._postman_id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(s.environments[0].id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(existsSync(path.join(root, '..', 'evil.json'))).toBe(false);
  });

  it('ZIP export -> import round trip', async () => {
    await seed();
    const before = await snapshotState();
    const zip = (await exportFile('format=zip&secrets=1')).buf;
    rmSync(root, { recursive: true, force: true });
    app = mk();
    const r = await request(app).post('/api/data/import/apply').send({ files: files(['postman.zip', zip]), strategy: 'merge' });
    expect(r.status).toBe(200);
    const after = await snapshotState();
    expect(after.collections).toEqual(before.collections);
    expect(after.environments).toEqual(before.environments);
    expect(after.globals.values).toEqual(before.globals.values);
  });

  it('logs merge by id and workspace drafts only replace when asked', async () => {
    const entry = { id: 'log-1', timestamp: new Date().toISOString(), source: 'send', method: 'GET', rawUrl: 'x', resolvedUrl: 'http://x', authType: 'none', request: { headers: [] }, durationMs: 1, redacted: false };
    const ws = { version: 1, savedAt: 5, revision: 0, activeUid: 't', tabs: [{ uid: 't', method: 'GET', url: 'http://imported' }], environmentId: null, collapsed: [], autoSaveToCollection: false };
    const b = makeBundle(state({ logs: [entry as any], workspace: ws as any }), ['logs', 'workspace'], true);
    await request(app).post('/api/data/import/apply').send({ text: JSON.stringify(b), strategy: 'merge' });
    await request(app).post('/api/data/import/apply').send({ text: JSON.stringify(b), strategy: 'merge' });
    expect((await request(app).get('/api/logs')).body.total).toBe(1);
    expect((await request(app).get('/api/workspace')).body.snapshot).toBeNull();
    await request(app).post('/api/data/import/apply').send({ text: JSON.stringify(b), strategy: 'merge', replaceWorkspace: true });
    expect((await request(app).get('/api/workspace')).body.snapshot.tabs[0].url).toBe('http://imported');
  });

  it('summary counts', async () => {
    await seed();
    expect((await request(app).get('/api/data/summary')).body).toMatchObject({ collections: 1, environments: 1, globals: 2, settings: 1, workspace: 0, logs: 0 });
  });
});

void writeFileSync;
