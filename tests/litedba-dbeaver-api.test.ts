import { readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { createApp } from '../server/app.js';
import { importRoutes } from '../server/litedba/import/dbeaver/routes.js';
import { LiteDbaJsonStore } from '../server/litedba/storage/jsonStore.js';
import { dbpArchive, FAKE_SECRETS, readTree, upload, workspaceZip } from './dbeaverFixtures.js';
import express from 'express';

let dir: string;
let app: ReturnType<typeof createApp>['app'];
const H = { Host: '127.0.0.1' };
const files = () => [upload('workspace.zip', workspaceZip())];
const preview = (f = files()) => request(app).post('/api/litedba/import/dbeaver/preview').set(H).send({ files: f });
const commit = (planHash: string, include: string[], f = files()) => request(app).post('/api/litedba/import/dbeaver/commit').set(H).send({ files: f, planHash, include });
const litedbaDir = () => path.join(dir, 'litedba');
const allStored = () => {
  const root = path.join(litedbaDir(), 'projects');
  return existsSync(root) ? readdirSync(root).map((p) => readFileSync(path.join(root, p, 'project.json'), 'utf8')).join('\n') : '';
};
const noSecrets = (s: string) => FAKE_SECRETS.forEach((x) => expect(s).not.toContain(x));

beforeEach(() => {
  dir = workspaceTmp('litedba-import-');
  app = createApp({ dataDir: path.join(dir, 'collections') }).app;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function importAll() {
  const p = await preview().expect(200);
  const r = await commit(p.body.planHash, p.body.projects.map((x: { dbeaverName: string }) => x.dbeaverName)).expect(200);
  return { plan: p.body, results: r.body.results };
}
const projectsList = async () => (await request(app).get('/api/litedba/projects').set(H).expect(200)).body.projects;
const connsOf = async (projectId: string) => (await request(app).get(`/api/litedba/connections?projectId=${projectId}`).set(H).expect(200)).body.connections;

describe('DBeaver import API', () => {
  it('preview writes nothing and reports counts, warnings and ignored files', async () => {
    const before = allStored();
    const res = await preview().expect(200);
    expect(allStored()).toBe(before);
    const shop = res.body.projects.find((p: { dbeaverName: string }) => p.dbeaverName === 'Shop');
    expect(shop.target).toEqual({ kind: 'new', name: 'Shop' });
    expect(shop.connections.create).toHaveLength(5);
    expect(shop.folders.create).toEqual(['Local', 'Prod', 'Prod/EU']);
    expect(shop.scripts.create.map((s: { detail: string }) => s.detail)).toEqual(['hello.sql', 'reports/daily.sql']);
    expect(shop.warnings.join('\n')).toMatch(/Unsupported driver oracle\/oracle_thin/);
    expect(res.body.ignored.join('\n')).toMatch(/credentials-config\.json/);
    noSecrets(JSON.stringify(res.body));
  });

  it('commit creates one Lite DBA project per DBeaver project with folders, connections and linked scripts', async () => {
    const { results } = await importAll();
    expect(results.map((r: { status: string }) => r.status)).toEqual(['imported', 'imported']);
    const projects = await projectsList();
    const shop = projects.find((p: { name: string }) => p.name === 'Shop');
    expect(shop.source).toMatchObject({ kind: 'dbeaver', projectName: 'Shop' });
    const conns = await connsOf(shop.id);
    expect(conns).toHaveLength(5);
    const pg = conns.find((c: { name: string }) => c.name === 'Shop PG (EU)');
    expect(pg).toMatchObject({ driver: 'postgresql', hasPassword: false, readOnly: true, envType: 'prod', source: { dbeaverId: 'postgres-jdbc-shop-main' } });
    const folders = (await request(app).get(`/api/litedba/folders?projectId=${shop.id}`).set(H)).body.folders;
    const eu = folders.find((f: { name: string }) => f.name === 'EU');
    const prod = folders.find((f: { name: string }) => f.name === 'Prod');
    expect(eu.parentId).toBe(prod.id);
    expect(pg.folderId).toBe(eu.id);
    const scripts = (await request(app).get(`/api/litedba/scripts?projectId=${shop.id}`).set(H)).body.scripts;
    const daily = scripts.find((s: { name: string }) => s.name === 'daily');
    expect(daily).toMatchObject({ folderPath: 'reports', connectionId: pg.id, source: { path: 'reports/daily.sql' } });
    // Unsupported connections cannot be queried.
    const ora = conns.find((c: { name: string }) => c.name === 'Legacy Oracle');
    expect(ora).toMatchObject({ driver: 'unsupported', disabled: true });
    await request(app).post('/api/litedba/query').set(H).send({ connectionId: ora.id, sql: 'select 1' }).expect(400);
    // The default project is untouched.
    expect(await connsOf('default')).toEqual([]);
    noSecrets(allStored());
  });

  it('re-import updates by DBeaver id, keeps the Lite DBA id, local secrets and username, and keeps connections missing from the file', async () => {
    await importAll();
    const shop = (await projectsList()).find((p: { name: string }) => p.name === 'Shop');
    const pg = (await connsOf(shop.id)).find((c: { name: string }) => c.name === 'Shop PG (EU)');
    await request(app).put(`/api/litedba/connections/${pg.id}`).set(H).send({ password: 'local-typed-pass', username: 'me', host: 'changed.local' }).expect(200);
    const local = (await request(app).post('/api/litedba/connections').set(H).send({ projectId: shop.id, name: 'Mine', driver: 'sqlite', envType: 'dev' }).expect(201)).body.connection;
    const p2 = await preview().expect(200);
    const shopPlan = p2.body.projects.find((p: { dbeaverName: string }) => p.dbeaverName === 'Shop');
    expect(shopPlan.target).toEqual({ kind: 'existing', id: shop.id, name: 'Shop' });
    expect(shopPlan.connections.update.map((c: { name: string }) => c.name)).toEqual(['Shop PG (EU)']);
    expect(shopPlan.connections.unchanged).toHaveLength(4);
    expect(shopPlan.connections.keptNotInFile.map((c: { name: string }) => c.name)).toEqual(['Mine']);
    await commit(p2.body.planHash, ['Shop']).expect(200);
    const after = await connsOf(shop.id);
    const pg2 = after.find((c: { id: string }) => c.id === pg.id);
    expect(pg2).toMatchObject({ host: 'pg.eu.internal', username: 'me', hasPassword: true });
    expect(after.some((c: { id: string }) => c.id === local.id)).toBe(true);
    expect(readdirSync(path.join(litedbaDir(), 'backups')).some((b) => b.startsWith(shop.id) && b.includes('dbeaver-import'))).toBe(true);
  });

  it('importing the same file twice reports unchanged and writes nothing', async () => {
    await importAll();
    const before = allStored();
    const p = await preview().expect(200);
    for (const proj of p.body.projects) {
      expect(proj.connections.create.length + proj.connections.update.length + proj.folders.create.length + proj.scripts.create.length + proj.scripts.update.length).toBe(0);
    }
    const r = await commit(p.body.planHash, ['Shop', 'Analytics']).expect(200);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(['unchanged', 'unchanged']);
    expect(allStored()).toBe(before);
  });

  it('a changed script is reported and overwritten on re-import', async () => {
    await importAll();
    const tree = readTree('Shop', 'Shop/');
    tree['Shop/Scripts/hello.sql'] = strToU8('SELECT 2;\n');
    const f = [upload('shop.zip', zipSync(tree))];
    const p = await preview(f).expect(200);
    expect(p.body.projects[0].scripts.update.map((s: { name: string }) => s.name)).toEqual(['hello']);
    expect(p.body.projects[0].warnings.join()).toMatch(/Overwrites 1 script/);
    await commit(p.body.planHash, ['Shop'], f).expect(200);
    const shop = (await projectsList()).find((x: { name: string }) => x.name === 'Shop');
    const scripts = (await request(app).get(`/api/litedba/scripts?projectId=${shop.id}`).set(H)).body.scripts;
    expect(scripts.find((s: { name: string }) => s.name === 'hello').sql).toBe('SELECT 2;\n');
  });

  it('deselected projects are skipped; a stale planHash is refused with 409', async () => {
    const p = await preview().expect(200);
    const r = await commit(p.body.planHash, ['Analytics']).expect(200);
    expect(r.body.results).toEqual([expect.objectContaining({ dbeaverName: 'Shop', status: 'skipped' }), expect.objectContaining({ dbeaverName: 'Analytics', status: 'imported' })]);
    // Analytics now exists, so the old plan no longer matches.
    await commit(p.body.planHash, ['Shop']).expect(409);
    expect((await projectsList()).map((x: { name: string }) => x.name).sort()).toEqual(['Analytics', 'Default Workspace']);
  });

  it('imports a .dbp export', async () => {
    const f = [upload('shop.dbp', dbpArchive())];
    const p = await preview(f).expect(200);
    expect(p.body.projects[0].dbeaverName).toBe('Shop & Co');
    await commit(p.body.planHash, ['Shop & Co'], f).expect(200);
    expect((await projectsList()).some((x: { name: string }) => x.name === 'Shop & Co')).toBe(true);
  });

  it('bad input -> 400, oversize -> 413, non-local host -> 403', async () => {
    await preview([upload('x.json', '{"a":1}')]).expect(400);
    await request(app).post('/api/litedba/import/dbeaver/commit').set(H).send({ files: files() }).expect(400);
    const big = 'A'.repeat(26 * 1024 * 1024);
    await request(app).post('/api/litedba/import/dbeaver/preview').set(H).send({ files: [{ name: 'big.json', base64: big }] }).expect(413);
    const res = await request(app).post('/api/litedba/import/dbeaver/preview').set('Host', 'evil.example').send({ files: files() });
    expect(res.status).toBe(403);
  });

  it('per-project all-or-nothing: one failing project does not undo or half-write the other', async () => {
    const store = new LiteDbaJsonStore(path.join(dir, 'iso'), {
      writeFile: async (name, text) => {
        if (text.includes('"projectName": "Shop"')) throw new Error('disk full');
        const { FileTextStore } = await import('../server/storage/textStore.js');
        await new FileTextStore(path.join(dir, 'iso')).put(name, text);
      },
    });
    const a = express().use(express.json({ limit: '36mb' })).use('/i', importRoutes(store)).use((err: { status?: number; message: string }, _q: express.Request, s: express.Response, _n: express.NextFunction) => void s.status(err.status ?? 500).json({ error: err.message }));
    const p = await request(a).post('/i/preview').send({ files: files() }).expect(200);
    const r = await request(a).post('/i/commit').send({ files: files(), planHash: p.body.planHash, include: ['Shop', 'Analytics'] }).expect(200);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(['failed', 'imported']);
    expect(r.body.results[0].error).toBe('disk full');
    expect(store.listProjects().map((x) => x.name).sort()).toEqual(['Analytics', 'Default Workspace']);
    expect(existsSync(path.join(dir, 'iso', 'projects')) && readdirSync(path.join(dir, 'iso', 'projects')).length).toBe(1);
  });

  it('project routes: create, rename, scope, delete; default undeletable; unknown project 404', async () => {
    const p = (await request(app).post('/api/litedba/projects').set(H).send({ name: 'Team' }).expect(201)).body.project;
    await request(app).put(`/api/litedba/projects/${p.id}`).set(H).send({ name: 'Team X' }).expect(200);
    await request(app).post('/api/litedba/folders').set(H).send({ name: 'F', projectId: p.id }).expect(201);
    expect((await request(app).get('/api/litedba/folders').set(H)).body.folders).toEqual([]);
    await request(app).get('/api/litedba/connections?projectId=nope').set(H).expect(404);
    await request(app).delete('/api/litedba/projects/default').set(H).expect(400);
    await request(app).delete(`/api/litedba/projects/${p.id}`).set(H).expect(200);
    expect((await projectsList()).map((x: { id: string }) => x.id)).toEqual(['default']);
  });
});
