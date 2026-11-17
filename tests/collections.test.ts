import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'sample.postman_collection.json'), 'utf8'));
const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

let dir: string;
let app: ReturnType<typeof createApp>['app'];
beforeEach(() => {
  dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'mb-col-')), 'collections');
  app = createApp({ dataDir: dir, staticDir: '/nonexistent' }).app;
});

const strip = (c: any) => {
  const x = structuredClone(c);
  delete x.info._postman_id;
  return x;
};

describe('collections', () => {
  it('create -> save request -> file on disk valid -> reload persists', async () => {
    const created = (await request(app).post('/api/collections').send({ name: 'My Col' })).body;
    const id = created.info._postman_id;
    expect(created.info.schema).toBe(SCHEMA);

    const doc = structuredClone(created);
    doc.item.push({ name: 'F', item: [{ name: 'R1', request: { method: 'POST', header: [{ key: 'A', value: 'b' }], url: { raw: 'http://x/y?q=1', query: [{ key: 'q', value: '1' }] }, body: { mode: 'raw', raw: '{}' } } }] });
    doc.variable = [{ key: 'v', value: '1' }];
    const put = await request(app).put(`/api/collections/${id}`).send(doc);
    expect(put.status).toBe(200);

    const file = path.join(dir, `${id}.json`);
    expect(existsSync(file)).toBe(true);
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    expect(onDisk.info.name).toBe('My Col');
    expect(onDisk.item[0].item[0].request.method).toBe('POST');
    expect(onDisk.variable[0]).toEqual({ key: 'v', value: '1' });
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // "reload": brand new app instance over the same dir
    const app2 = createApp({ dataDir: dir, staticDir: '/nonexistent' }).app;
    const list = (await request(app2).get('/api/collections')).body;
    expect(list.collections).toHaveLength(1);
    expect(list.collections[0].item[0].item[0].name).toBe('R1');
  });

  it('rename (via update), duplicate and delete', async () => {
    const c = (await request(app).post('/api/collections').send({ name: 'A' })).body;
    const id = c.info._postman_id;
    c.info.name = 'Renamed';
    expect((await request(app).put(`/api/collections/${id}`).send(c)).body.info.name).toBe('Renamed');
    const dup = (await request(app).post(`/api/collections/${id}/duplicate`)).body;
    expect(dup.info._postman_id).not.toBe(id);
    expect(dup.info.name).toBe('Renamed copy');
    expect((await request(app).get('/api/collections')).body.collections).toHaveLength(2);
    expect((await request(app).delete(`/api/collections/${id}`)).status).toBe(204);
    expect(existsSync(path.join(dir, `${id}.json`))).toBe(false);
    expect((await request(app).get(`/api/collections/${id}`)).status).toBe(404);
    expect((await request(app).delete(`/api/collections/${id}`)).status).toBe(404);
  });

  it('rejects empty name', async () => {
    expect((await request(app).post('/api/collections').send({ name: '  ' })).status).toBe(400);
  });

  it('imports a hand-written Postman v2.1 fixture and preserves unknown fields', async () => {
    const r = await request(app).post('/api/collections/import').send({ data: fixture });
    expect(r.status).toBe(201);
    expect(r.body['x-unknown-field']).toEqual({ keep: 'me' });
    expect(r.body.item[1].event[0].listen).toBe('test');
    expect(r.body.item[0].item[1].request.auth.bearer[0].value).toBe('{{token}}');
    expect(r.body.item[0].item[0].request.url.query).toHaveLength(2);
    expect(r.body.info._postman_id).toBe('11111111-2222-3333-4444-555555555555');
    const onDisk = JSON.parse(readFileSync(path.join(dir, '11111111-2222-3333-4444-555555555555.json'), 'utf8'));
    expect(onDisk['x-unknown-field']).toEqual({ keep: 'me' });
  });

  it('assigns a new id when the id already exists', async () => {
    const a = (await request(app).post('/api/collections/import').send({ data: fixture })).body;
    const b = (await request(app).post('/api/collections/import').send({ data: JSON.stringify(fixture) })).body;
    expect(a.info._postman_id).not.toBe(b.info._postman_id);
    expect((await request(app).get('/api/collections')).body.collections).toHaveLength(2);
  });

  it('accepts Postman v2.0 and upgrades schema', async () => {
    const v20 = { info: { name: 'Old', schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json' }, item: [{ name: 'r', request: { method: 'GET', url: 'http://x' } }] };
    const r = await request(app).post('/api/collections/import').send({ data: v20 });
    expect(r.status).toBe(201);
    expect(r.body.info.schema).toBe(SCHEMA);
    expect(r.body.info._postman_id).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['not json string', 'this is {not json'],
    ['array', []],
    ['no info', { item: [] }],
    ['wrong schema', { info: { name: 'x', schema: 'https://example.com/other' }, item: [] }],
    ['v1 collection', { id: 'x', name: 'old', requests: [] }],
    ['bad item', { info: { name: 'x', schema: SCHEMA }, item: [{ name: 'nothing' }] }],
    ['item not array', { info: { name: 'x', schema: SCHEMA }, item: {} }],
  ])('rejects invalid import: %s with a friendly error', async (_n, data) => {
    const r = await request(app).post('/api/collections/import').send({ data });
    expect(r.status).toBe(400);
    expect(typeof r.body.error).toBe('string');
    expect(r.body.error.length).toBeGreaterThan(10);
  });

  it('export -> import round trip is lossless', async () => {
    const imported = (await request(app).post('/api/collections/import').send({ data: fixture })).body;
    const exp = await request(app).get(`/api/collections/${imported.info._postman_id}/export`);
    expect(exp.status).toBe(200);
    expect(exp.headers['content-disposition']).toMatch(/attachment; filename="Fixture_API\.postman_collection\.json"/);
    const exported = JSON.parse(exp.text);
    expect(exported.info.schema).toBe(SCHEMA);
    const again = (await request(app).post('/api/collections/import').send({ data: exp.text })).body;
    expect(again.info._postman_id).not.toBe(imported.info._postman_id); // conflict -> new id
    expect(strip(again)).toEqual(strip(exported));
    // and fixture content survives (besides generated item ids)
    const noIds = (c: any) => JSON.parse(JSON.stringify(c, (k, v) => (k === 'id' ? undefined : v)));
    expect(noIds(strip(exported))).toEqual(noIds(strip(fixture)));
  });

  it('blocks path traversal in ids', async () => {
    writeFileSync(path.join(path.dirname(dir), 'secret.json'), '{"keep":true}');
    for (const bad of ['..%2Fsecret', '..%2F..%2Fetc%2Fpasswd', '%2e%2e%2fsecret', 'a%2Fb', '..', 'x.json', 'a b']) {
      for (const m of ['get', 'put', 'delete'] as const) {
        const r = await request(app)[m](`/api/collections/${bad}`).send({});
        expect([400, 404]).toContain(r.status);
      }
      expect((await request(app).get(`/api/collections/${bad}/export`)).status).toBeGreaterThanOrEqual(400);
      expect((await request(app).post(`/api/collections/${bad}/duplicate`)).status).toBeGreaterThanOrEqual(400);
    }
    expect(existsSync(path.join(path.dirname(dir), 'secret.json'))).toBe(true);
  });

  it('import ignores a malicious _postman_id (no traversal)', async () => {
    const evil = structuredClone(fixture);
    evil.info._postman_id = '../../evil';
    const r = await request(app).post('/api/collections/import').send({ data: evil });
    expect(r.status).toBe(201);
    expect(r.body.info._postman_id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(existsSync(path.join(dir, '..', '..', 'evil.json'))).toBe(false);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('a corrupted file does not crash the app: skipped with a warning', async () => {
    const good = (await request(app).post('/api/collections').send({ name: 'Good' })).body;
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'broken.json'), '{ this is not json');
    writeFileSync(path.join(dir, 'wrongshape.json'), '{"hello":"world"}');
    writeFileSync(path.join(dir, 'bad name.json'), '{}');
    const r = await request(app).get('/api/collections');
    expect(r.status).toBe(200);
    expect(r.body.collections.map((c: any) => c.info._postman_id)).toEqual([good.info._postman_id]);
    expect(r.body.warnings).toHaveLength(3);
    expect(r.body.warnings.join('\n')).toMatch(/broken\.json/);
    const g = await request(app).get('/api/collections/broken');
    expect(g.status).toBe(422);
    expect((await request(app).get('/api/health')).status).toBe(200);
  });

  it('listing an absent data dir returns empty', async () => {
    const r = await request(app).get('/api/collections');
    expect(r.body).toEqual({ collections: [], warnings: [] });
  });
});
