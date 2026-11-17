import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'sample.postman_environment.json'), 'utf8'));

let root: string;
let envDir: string;
let app: ReturnType<typeof createApp>['app'];
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'mb-env-'));
  envDir = path.join(root, 'environments');
  app = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' }).app;
});

const strip = (e: any) => {
  const x = structuredClone(e);
  delete x.id;
  delete x._postman_exported_at;
  delete x._postman_exported_using;
  return x;
};

describe('environments CRUD', () => {
  it('create -> update -> file on disk in Postman format -> reload persists', async () => {
    const created = await request(app).post('/api/environments').send({ name: 'Dev' });
    expect(created.status).toBe(201);
    const env = created.body;
    expect(env).toMatchObject({ name: 'Dev', values: [], _postman_variable_scope: 'environment' });
    env.values = [
      { key: 'base_url', value: 'http://127.0.0.1:1', type: 'default', enabled: true },
      { key: 'token', value: 's3', type: 'secret', enabled: true },
    ];
    const put = await request(app).put(`/api/environments/${env.id}`).send(env);
    expect(put.status).toBe(200);
    const file = path.join(envDir, `${env.id}.json`);
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    expect(onDisk).toMatchObject({ id: env.id, name: 'Dev', _postman_variable_scope: 'environment' });
    expect(onDisk.values).toEqual(env.values);
    expect(readdirSync(envDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    const app2 = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' }).app;
    const list = (await request(app2).get('/api/environments')).body;
    expect(list.environments.map((e: any) => e.name)).toEqual(['Dev']);
    expect(list.environments[0].values[1].type).toBe('secret');
  });

  it('rename, duplicate, delete', async () => {
    const env = (await request(app).post('/api/environments').send({ name: 'A' })).body;
    const renamed = (await request(app).put(`/api/environments/${env.id}`).send({ ...env, name: 'B' })).body;
    expect(renamed.name).toBe('B');
    const dup = (await request(app).post(`/api/environments/${env.id}/duplicate`)).body;
    expect(dup.id).not.toBe(env.id);
    expect(dup.name).toBe('B copy');
    expect((await request(app).get('/api/environments')).body.environments).toHaveLength(2);
    expect((await request(app).delete(`/api/environments/${env.id}`)).status).toBe(204);
    expect(existsSync(path.join(envDir, `${env.id}.json`))).toBe(false);
    expect((await request(app).get(`/api/environments/${env.id}`)).status).toBe(404);
  });

  it('validates input', async () => {
    expect((await request(app).post('/api/environments').send({ name: '' })).status).toBe(400);
    const env = (await request(app).post('/api/environments').send({ name: 'A' })).body;
    expect((await request(app).put(`/api/environments/${env.id}`).send({ name: 'A', values: 'nope' })).status).toBe(400);
    expect((await request(app).put(`/api/environments/${env.id}`).send({ name: 'A', values: [{ value: 1 }] })).status).toBe(400);
  });

  it('globals get/put/export', async () => {
    const g0 = (await request(app).get('/api/globals')).body;
    expect(g0).toMatchObject({ id: 'globals', values: [], _postman_variable_scope: 'globals' });
    const put = await request(app).put('/api/globals').send({ values: [{ key: 'g', value: '1', enabled: true }] });
    expect(put.status).toBe(200);
    const onDisk = JSON.parse(readFileSync(path.join(envDir, 'globals.json'), 'utf8'));
    expect(onDisk).toMatchObject({ id: 'globals', _postman_variable_scope: 'globals', values: [{ key: 'g', value: '1', type: 'default', enabled: true }] });
    // globals never appear as a regular environment
    expect((await request(app).get('/api/environments')).body.environments).toEqual([]);
    expect((await request(app).get('/api/environments/globals')).status).toBe(400);
    const exp = await request(app).get('/api/globals/export');
    expect(exp.headers['content-disposition']).toMatch(/postman_globals\.json/);
  });
});

describe('environment import/export', () => {
  it('imports a Postman environment fixture (types normalised, unknown fields kept)', async () => {
    const r = await request(app).post('/api/environments/import').send({ data: fixture });
    expect(r.status).toBe(201);
    expect(r.body.id).toBe(fixture.id);
    expect(r.body.color).toBe('#FF6C37');
    expect(r.body.values.map((v: any) => [v.key, v.type, v.enabled])).toEqual([
      ['base_url', 'default', true],
      ['token', 'secret', true],
      ['legacy', 'default', true],
      ['unused', 'default', false],
    ]);
  });

  it('assigns a new id on conflict and accepts pasted strings', async () => {
    const a = (await request(app).post('/api/environments/import').send({ data: fixture })).body;
    const b = (await request(app).post('/api/environments/import').send({ data: JSON.stringify(fixture) })).body;
    expect(b.id).not.toBe(a.id);
    expect(b.id).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('export -> import round trip is equal', async () => {
    const imported = (await request(app).post('/api/environments/import').send({ data: fixture })).body;
    const exp = await request(app).get(`/api/environments/${imported.id}/export`);
    expect(exp.status).toBe(200);
    expect(exp.headers['content-disposition']).toMatch(/filename="Fixture_Env\.postman_environment\.json"/);
    const exported = JSON.parse(exp.text);
    expect(exported._postman_variable_scope).toBe('environment');
    expect(exported._postman_exported_using).toBe('molebila/1.0');
    const again = (await request(app).post('/api/environments/import').send({ data: exp.text })).body;
    expect(strip(again)).toEqual(strip(exported));
    expect(strip(again)).toEqual(strip(imported));
  });

  it('imports a globals file as an environment', async () => {
    const r = await request(app).post('/api/environments/import').send({ data: { id: 'g', values: [{ key: 'k', value: 'v' }], _postman_variable_scope: 'globals' } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: 'Imported globals', _postman_variable_scope: 'environment' });
  });

  it.each([
    ['not json', '{nope'],
    ['array', []],
    ['no values', { name: 'x' }],
    ['collection file', { info: { name: 'c', schema: 'x' }, item: [] }],
    ['bad scope', { name: 'x', values: [], _postman_variable_scope: 'collection' }],
    ['bad variable', { name: 'x', values: ['str'] }],
  ])('rejects invalid import: %s with a friendly error', async (_n, data) => {
    const r = await request(app).post('/api/environments/import').send({ data });
    expect(r.status).toBe(400);
    expect(r.body.error.length).toBeGreaterThan(10);
  });

  it('import ignores a malicious id', async () => {
    const r = await request(app).post('/api/environments/import').send({ data: { ...fixture, id: '../../evil' } });
    expect(r.status).toBe(201);
    expect(r.body.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(existsSync(path.join(root, 'evil.json'))).toBe(false);
    const g = await request(app).post('/api/environments/import').send({ data: { ...fixture, id: 'globals' } });
    expect(g.body.id).not.toBe('globals');
  });
});

describe('environment robustness', () => {
  it('blocks path traversal in ids', async () => {
    mkdirSync(envDir, { recursive: true });
    writeFileSync(path.join(root, 'secret.json'), '{"name":"s","values":[]}');
    for (const bad of ['..%2Fsecret', '%2e%2e%2fsecret', 'a%2Fb', '..', 'x.json', 'a b', 'globals']) {
      for (const m of ['get', 'put', 'delete'] as const) {
        const r = await request(app)[m](`/api/environments/${bad}`).send({ name: 'x', values: [] });
        expect([400, 404]).toContain(r.status);
      }
      expect((await request(app).get(`/api/environments/${bad}/export`)).status).toBeGreaterThanOrEqual(400);
      expect((await request(app).post(`/api/environments/${bad}/duplicate`)).status).toBeGreaterThanOrEqual(400);
    }
    expect(readFileSync(path.join(root, 'secret.json'), 'utf8')).toBe('{"name":"s","values":[]}');
  });

  it('corrupted environment files are skipped with a warning; corrupted globals are ignored', async () => {
    const good = (await request(app).post('/api/environments').send({ name: 'Good' })).body;
    writeFileSync(path.join(envDir, 'broken.json'), '{ not json');
    writeFileSync(path.join(envDir, 'shape.json'), '{"name":"x","values":"no"}');
    writeFileSync(path.join(envDir, 'globals.json'), '[[[');
    const r = await request(app).get('/api/environments');
    expect(r.status).toBe(200);
    expect(r.body.environments.map((e: any) => e.id)).toEqual([good.id]);
    expect(r.body.warnings).toHaveLength(2);
    expect((await request(app).get('/api/environments/broken')).status).toBe(422);
    const g = await request(app).get('/api/globals');
    expect(g.status).toBe(200);
    expect(g.body.values).toEqual([]);
    expect(g.body.warning).toMatch(/ignored/);
  });
});
