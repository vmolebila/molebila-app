import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { MOCK_ALLOWED_ORIGIN, startMock, type Mock } from './mock.js';

let mock: Mock;
const root = mkdtempSync(path.join(os.tmpdir(), 'mb-vars-'));
const { app } = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' });
let envA: string;
let envB: string;
let colId: string;

beforeAll(async () => {
  mock = await startMock();
  envA = (await request(app).post('/api/environments').send({
    name: 'A',
    values: [
      { key: 'base_url', value: mock.url, enabled: true },
      { key: 'token', value: 'tokA', type: 'secret', enabled: true },
      { key: 'path', value: 'echo', enabled: true },
      { key: 'full', value: '{{base_url}}/{{path}}', enabled: true },
    ],
  })).body.id;
  envB = (await request(app).post('/api/environments').send({
    name: 'B',
    values: [
      { key: 'base_url', value: mock.url, enabled: true },
      { key: 'token', value: 'tokB', enabled: true },
      { key: 'path', value: 'echo', enabled: true },
    ],
  })).body.id;
  await request(app).put('/api/globals').send({ values: [{ key: 'g', value: 'glob', enabled: true }, { key: 'token', value: 'tokG', enabled: true }] });
  const col = (await request(app).post('/api/collections').send({ name: 'C' })).body;
  col.variable = [{ key: 'colvar', value: 'fromcol' }, { key: 'token', value: 'tokC' }];
  colId = (await request(app).put(`/api/collections/${col.info._postman_id}`).send(col)).body.info._postman_id;
});
afterAll(async () => {
  await mock.close();
});

const send = (payload: object) => request(app).post('/api/proxy').send(payload).then((r) => r.body);

describe('proxy resolves variables server-side', () => {
  it('URL, query, headers (name+value), raw body, bearer', async () => {
    const r = await send({
      environmentId: envA,
      collectionId: colId,
      method: 'POST',
      url: '{{full}}?q={{token}}&g={{g}}&c={{colvar}}',
      headers: [{ key: 'X-{{path}}', value: 'v={{token}}' }],
      auth: { type: 'bearer', token: '{{token}}' },
      body: { mode: 'raw', rawType: 'json', raw: '{"t":"{{token}}"}' },
    });
    expect(r.ok).toBe(true);
    const got = mock.requests.at(-1)!;
    expect(got.url).toBe('/echo?q=tokA&g=glob&c=fromcol');
    expect(got.headers['x-echo']).toBe('v=tokA');
    expect(got.headers.authorization).toBe('Bearer tokA');
    expect(got.body).toBe('{"t":"tokA"}');
    expect(r.resolution).toEqual({ unresolved: [], cycles: [], tooDeep: [] });
  });

  it('basic and api key auth, urlencoded and form-data', async () => {
    await send({ environmentId: envA, url: '{{base_url}}/echo', auth: { type: 'basic', username: '{{path}}', password: '{{token}}' } });
    expect(mock.requests.at(-1)!.headers.authorization).toBe('Basic ' + Buffer.from('echo:tokA').toString('base64'));
    await send({ environmentId: envA, url: '{{base_url}}/echo', auth: { type: 'apikey', key: 'X-{{path}}-Key', value: '{{token}}', in: 'header' } });
    expect(mock.requests.at(-1)!.headers['x-echo-key']).toBe('tokA');
    await send({ environmentId: envA, url: '{{base_url}}/echo', auth: { type: 'apikey', key: 'k', value: '{{token}}', in: 'query' } });
    expect(mock.requests.at(-1)!.url).toBe('/echo?k=tokA');
    await send({ environmentId: envA, method: 'POST', url: '{{base_url}}/echo', body: { mode: 'urlencoded', urlencoded: [{ key: '{{path}}', value: '{{token}}' }] } });
    expect(mock.requests.at(-1)!.body).toBe('echo=tokA');
    await send({ environmentId: envA, method: 'POST', url: '{{base_url}}/echo', body: { mode: 'formdata', formdata: [{ key: 'f', value: '{{token}}' }] } });
    expect(mock.requests.at(-1)!.body).toContain('tokA');
  });

  it('switching environment changes what the server receives; precedence env > collection > globals', async () => {
    await send({ environmentId: envB, collectionId: colId, url: '{{base_url}}/echo?t={{token}}' });
    expect(mock.requests.at(-1)!.url).toBe('/echo?t=tokB');
    // no environment: collection wins over globals
    await send({ collectionId: colId, url: `${mock.url}/echo?t={{token}}` });
    expect(mock.requests.at(-1)!.url).toBe('/echo?t=tokC');
    // neither environment nor collection: globals
    await send({ url: `${mock.url}/echo?t={{token}}` });
    expect(mock.requests.at(-1)!.url).toBe('/echo?t=tokG');
    // unknown environment id is ignored safely
    await send({ environmentId: '../../etc', url: `${mock.url}/echo?t={{token}}` });
    expect(mock.requests.at(-1)!.url).toBe('/echo?t=tokG');
  });

  it('reports unresolved variables but still sends', async () => {
    const r = await send({ environmentId: envA, url: '{{base_url}}/echo?x={{nope}}', headers: [{ key: 'X-A', value: '{{alsoNope}}' }] });
    expect(r.ok).toBe(true);
    expect(r.resolution.unresolved).toEqual(['alsoNope', 'nope']);
    expect(mock.requests.at(-1)!.url).toBe('/echo?x={{nope}}');
  });

  it('unresolved variable in the host gives INVALID_URL with resolution info', async () => {
    const r = await send({ url: '{{missing_base}}/x' });
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe('INVALID_URL');
    expect(r.resolution.unresolved).toEqual(['missing_base']);
  });
});

describe('cors-check resolves variables with the same resolver', () => {
  it('uses resolved URL and headers', async () => {
    mock.requests.length = 0;
    const r = await request(app)
      .post('/api/cors-check')
      .send({ environmentId: envA, method: 'GET', url: '{{base_url}}/cors/wildcard?t={{token}}', origin: MOCK_ALLOWED_ORIGIN, headers: [{ key: 'X-Custom', value: '{{token}}' }] });
    expect(r.body.ok).toBe(true);
    expect(r.body.url).toBe(`${mock.url}/cors/wildcard?t=tokA`);
    expect(mock.requests.map((x) => [x.method, x.url])).toEqual([
      ['OPTIONS', '/cors/wildcard?t=tokA'],
      ['GET', '/cors/wildcard?t=tokA'],
    ]);
    expect(mock.requests[1].headers['x-custom']).toBe('tokA');
    expect(r.body.resolution.unresolved).toEqual([]);
  });
});
