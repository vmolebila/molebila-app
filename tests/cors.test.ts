import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { MOCK_ALLOWED_ORIGIN, startMock, type Mock } from './mock.js';

let mock: Mock;
const { app } = createApp({ dataDir: path.join(mkdtempSync(path.join(os.tmpdir(), 'mb-')), 'c'), staticDir: '/nonexistent' });
const check = (payload: object) => request(app).post('/api/cors-check').send(payload).then((r) => r.body);
const st = (b: any, id: string) => b.checks.find((c: any) => c.id === id)?.status;

beforeAll(async () => {
  mock = await startMock();
});
afterAll(async () => {
  await mock.close();
});

describe('cors-check', () => {
  it('no CORS -> disabled', async () => {
    const b = await check({ method: 'GET', url: `${mock.url}/cors/none`, origin: MOCK_ALLOWED_ORIGIN });
    expect(b.ok).toBe(true);
    expect(b.overall).toBe('disabled');
    expect(b.summary).toBe('CORS not enabled');
    expect(st(b, 'enabled')).toBe('FAIL');
    expect(st(b, 'origin')).toBe('FAIL');
    expect(b.note).toMatch(/simulated server-side/);
  });

  it('wildcard * -> enabled (GET sends real request too)', async () => {
    mock.requests.length = 0;
    const b = await check({ method: 'GET', url: `${mock.url}/cors/wildcard`, origin: MOCK_ALLOWED_ORIGIN });
    expect(b.overall).toBe('enabled');
    expect(st(b, 'enabled')).toBe('PASS');
    expect(st(b, 'origin')).toBe('PASS');
    expect(st(b, 'credentials')).toBe('PASS');
    expect(b.actual).not.toBeNull();
    const methods = mock.requests.map((r) => r.method);
    expect(methods).toEqual(['OPTIONS', 'GET']);
    expect(mock.requests[0].headers.origin).toBe(MOCK_ALLOWED_ORIGIN);
    expect(mock.requests[0].headers['access-control-request-method']).toBe('GET');
    expect(mock.requests[1].headers.origin).toBe(MOCK_ALLOWED_ORIGIN);
  });

  it('specific origin allowed -> enabled; other origin -> partial/disabled', async () => {
    const ok = await check({ method: 'GET', url: `${mock.url}/cors/specific`, origin: MOCK_ALLOWED_ORIGIN });
    expect(ok.overall).toBe('enabled');
    expect(st(ok, 'vary')).toBe('PASS');
    expect(st(ok, 'credentials')).toBe('PASS');
    const bad = await check({ method: 'GET', url: `${mock.url}/cors/specific`, origin: 'http://other.test' });
    expect(bad.overall).toBe('disabled');
    expect(st(bad, 'origin')).toBe('FAIL');
  });

  it('wildcard + credentials -> credentials FAIL, partially enabled', async () => {
    const b = await check({ method: 'GET', url: `${mock.url}/cors/creds-wildcard`, origin: MOCK_ALLOWED_ORIGIN });
    expect(st(b, 'credentials')).toBe('FAIL');
    expect(b.overall).toBe('partial');
    expect(b.summary).toBe('CORS partially enabled');
  });

  it('preflight rejected (no ACAO) -> disabled; rejected with ACAO -> partial', async () => {
    const a = await check({ method: 'PUT', url: `${mock.url}/cors/preflight-rejected`, origin: MOCK_ALLOWED_ORIGIN, headers: [{ key: 'Content-Type', value: 'application/json' }] });
    expect(a.overall).toBe('disabled');
    expect(st(a, 'preflight')).toBe('FAIL');
    const b = await check({ method: 'PUT', url: `${mock.url}/cors/preflight-rejected-acao`, origin: MOCK_ALLOWED_ORIGIN });
    expect(b.overall).toBe('partial');
    expect(st(b, 'preflight')).toBe('FAIL');
    expect(st(b, 'method')).toBe('FAIL');
  });

  it('POST/PUT/PATCH/DELETE: preflight only, real request not sent', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      mock.requests.length = 0;
      const b = await check({ method, url: `${mock.url}/cors/wildcard`, origin: MOCK_ALLOWED_ORIGIN, headers: [{ key: 'X-Custom', value: '1' }], body: { mode: 'raw', rawType: 'json', raw: '{}' } });
      expect(mock.requests.map((r) => r.method)).toEqual(['OPTIONS']);
      expect(b.actual).toBeNull();
      expect(b.actualSkipped).toMatch(/NOT sent/);
      expect(b.overall).toBe('enabled');
      expect(st(b, 'method')).toBe('PASS');
      expect(st(b, 'headers')).toBe('PASS');
    }
  });

  it('sends only non-safelisted headers in Access-Control-Request-Headers', async () => {
    mock.requests.length = 0;
    await check({
      method: 'POST',
      url: `${mock.url}/cors/wildcard`,
      origin: MOCK_ALLOWED_ORIGIN,
      headers: [
        { key: 'Accept', value: 'text/html' },
        { key: 'X-Custom', value: '1' },
        { key: 'User-Agent', value: 'x' },
      ],
      auth: { type: 'bearer', token: 't' },
      body: { mode: 'raw', rawType: 'json', raw: '{}' },
    });
    expect(mock.requests[0].headers['access-control-request-headers']).toBe('authorization,content-type,x-custom');
    expect(mock.requests[0].body).toBe('');
  });

  it('flags disallowed method and headers', async () => {
    const b = await check({ method: 'DELETE', url: `${mock.url}/cors/limited`, origin: MOCK_ALLOWED_ORIGIN, headers: [{ key: 'X-Custom', value: '1' }] });
    expect(st(b, 'method')).toBe('FAIL');
    expect(st(b, 'headers')).toBe('FAIL');
    expect(b.overall).toBe('partial');
  });

  it('defaults origin to this app origin', async () => {
    const b = await check({ method: 'GET', url: `${mock.url}/cors/wildcard` });
    expect(b.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('reports connection errors', async () => {
    const b = await check({ method: 'GET', url: 'http://127.0.0.1:1/' });
    expect(b.ok).toBe(false);
    expect(b.error.code).toBe('CONNECTION_REFUSED');
    const c = await check({ method: 'GET', url: 'nope' });
    expect(c.error.code).toBe('INVALID_URL');
  });
});
