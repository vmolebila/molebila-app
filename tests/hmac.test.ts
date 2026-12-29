import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { prepare, signHmac } from '../server/proxy.js';
import { resolveRequest } from '../shared/resolver.js';
import { startMock, type Mock } from './mock.js';
const sig = (secret: string, canonical: string) => createHmac('sha256', secret).update(canonical).digest('hex');
const H = { enabled: true, clientId: 'test-client', secret: 'partner-secret-123', autoTimestamp: false, timestamp: '2026-01-02T03:04:05.678Z' };
describe('HMAC signing (same rules as the hmac-tool)', () => {
  it('GET: canonical is METHOD, path+query, timestamp and an empty body', () => {
    const p = prepare({ method: 'GET', url: 'http://gw.local/api/branch?page=1&size=5', hmac: H });
    expect(p.headers['x-client-id']).toBe('test-client');
    expect(p.headers['x-timestamp']).toBe(H.timestamp);
    expect(p.headers['x-signature']).toBe(sig(H.secret, 'GET\n/api/branch?page=1&size=5\n2026-01-02T03:04:05.678Z\n'));
  });
  it('a body on GET is not sent and not signed', () => {
    const p = prepare({ method: 'GET', url: 'http://gw.local/x', body: { mode: 'raw', raw: '{"a":1}' }, hmac: H });
    expect(p.headers['x-signature']).toBe(sig(H.secret, 'GET\n/x\n2026-01-02T03:04:05.678Z\n'));
  });
  it('JSON body is minified, sent minified and signed as sent', () => {
    const p = prepare({ method: 'POST', url: 'http://gw.local/api/x', body: { mode: 'raw', rawType: 'json', raw: '{\n  "a": 1,\n  "b": [ 2 ]\n}' }, hmac: H });
    expect(p.body!.toString()).toBe('{"a":1,"b":[2]}');
    expect(p.headers['x-signature']).toBe(sig(H.secret, 'POST\n/api/x\n2026-01-02T03:04:05.678Z\n{"a":1,"b":[2]}'));
  });
  it('minify off: the body is sent and signed exactly as typed; invalid JSON is left alone', () => {
    const raw = '{ "a" : 1 }';
    const p = prepare({ method: 'POST', url: 'http://gw.local/x', body: { mode: 'raw', rawType: 'json', raw }, hmac: { ...H, minifyJson: false } });
    expect(p.body!.toString()).toBe(raw);
    expect(p.headers['x-signature']).toBe(sig(H.secret, `POST\n/x\n${H.timestamp}\n${raw}`));
    const bad = prepare({ method: 'POST', url: 'http://gw.local/x', body: { mode: 'raw', rawType: 'json', raw: '{nope' }, hmac: H });
    expect(bad.body!.toString()).toBe('{nope');
  });
  it('CRLF in the signed body becomes LF (the gateway does the same)', () => {
    const p = prepare({ method: 'POST', url: 'http://gw.local/x', body: { mode: 'raw', rawType: 'text', raw: 'a\r\nb' }, hmac: H });
    expect(p.body!.toString()).toBe('a\r\nb');
    expect(p.headers['x-signature']).toBe(sig(H.secret, `POST\n/x\n${H.timestamp}\na\nb`));
  });
  it('multipart: the signature covers the exact bytes that are sent, boundary included', () => {
    const p = prepare({ method: 'POST', url: 'http://gw.local/up', body: { mode: 'formdata', formdata: [{ key: 'description', value: 'hello' }] }, hmac: H });
    const text = p.body!.toString('utf8').replace(/\r\n/g, '\n');
    expect(text).toContain('name="description"');
    expect(p.headers['x-signature']).toBe(sig(H.secret, `POST\n/up\n${H.timestamp}\n${text}`));
    expect(String(p.headers['Content-Type'])).toMatch(/^multipart\/form-data; boundary=----molebila/);
  });
  it('API key in the query is part of the signed path', () => {
    const p = prepare({ method: 'GET', url: 'http://gw.local/x?a=1', auth: { type: 'apikey', key: 'k', value: 'v', in: 'query' }, hmac: H });
    expect(p.headers['x-signature']).toBe(sig(H.secret, 'GET\n/x?a=1&k=v\n2026-01-02T03:04:05.678Z\n'));
  });
  it('auto timestamp is the current UTC ISO time and changes per request', () => {
    const before = Date.now();
    const a = prepare({ method: 'GET', url: 'http://gw.local/x', hmac: { ...H, autoTimestamp: true, timestamp: '1999-01-01T00:00:00.000Z' } });
    const ts = String(a.headers['x-timestamp']);
    expect(ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(ts)).toBeGreaterThanOrEqual(before - 5);
    expect(Date.parse(ts)).toBeLessThanOrEqual(Date.now() + 5);
    const fixed = signHmac({ ...H, autoTimestamp: true }, 'GET', new URL('http://gw.local/x'), undefined, {}, new Date('2030-05-06T07:08:09.010Z'));
    expect(fixed.timestamp).toBe('2030-05-06T07:08:09.010Z');
  });
  it('replaces headers of the same name, keeps the others, and does nothing when off', () => {
    const p = prepare({ method: 'GET', url: 'http://gw.local/x', headers: [{ key: 'X-Signature', value: 'old' }, { key: 'X-Other', value: 'keep' }], hmac: H });
    expect(Object.keys(p.headers).filter((k) => k.toLowerCase() === 'x-signature')).toEqual(['x-signature']);
    expect(p.headers['X-Other']).toBe('keep');
    const off = prepare({ method: 'GET', url: 'http://gw.local/x', hmac: { ...H, enabled: false } });
    expect(off.headers['x-signature']).toBeUndefined();
  });
  it('refuses to send without client id, secret or (manual) timestamp', () => {
    for (const bad of [{ clientId: '' }, { secret: '' }, { timestamp: ' ' }]) {
      expect(() => prepare({ method: 'GET', url: 'http://gw.local/x', hmac: { ...H, ...bad } })).toThrow(/HMAC/);
    }
  });
  it('variables resolve in client id, secret and timestamp', () => {
    const map = new Map<string, any>([['cid', { value: 'c1', scope: 'environment' }], ['sec', { value: 's3', scope: 'environment', secret: true }]]);
    const r = resolveRequest({ hmac: { clientId: '{{cid}}', secret: '{{sec}}', timestamp: 'static' } }, map as never);
    expect(r.request.hmac).toEqual({ clientId: 'c1', secret: 's3', timestamp: 'static' });
  });
});
describe('HMAC through the proxy', () => {
  let mock: Mock;
  const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'mb-hmac-')), 'c');
  const { app, logs } = createApp({ dataDir: dir, staticDir: '/nonexistent' });
  beforeAll(async () => {
    mock = await startMock();
  });
  afterAll(async () => {
    await mock.close();
  });
  it('the server receives the three headers; the log keeps the signature (not a credential) but never the secret', async () => {
    mock.requests.length = 0;
    const r = await request(app).post('/api/proxy').send({ method: 'POST', url: `${mock.url}/echo?q=1`, body: { mode: 'raw', rawType: 'json', raw: '{ "a": 1 }' }, hmac: { ...H, secret: 'super-hmac-secret-zz' } });
    expect(r.body.ok).toBe(true);
    const got = mock.requests.at(-1)!;
    expect(got.headers['x-client-id']).toBe('test-client');
    expect(got.headers['x-timestamp']).toBe(H.timestamp);
    expect(got.headers['x-signature']).toBe(sig('super-hmac-secret-zz', `POST\n/echo?q=1\n${H.timestamp}\n{"a":1}`));
    expect(got.body).toBe('{"a":1}');
    const text = JSON.stringify(await logs.all());
    expect(text).not.toContain('super-hmac-secret-zz');
    expect(text).toContain(got.headers['x-signature']);
  });
  it('a missing secret is reported as HMAC_INVALID and nothing is sent', async () => {
    mock.requests.length = 0;
    const r = await request(app).post('/api/proxy').send({ method: 'GET', url: `${mock.url}/echo`, hmac: { ...H, secret: '' } });
    expect(r.body).toMatchObject({ ok: false, error: { code: 'HMAC_INVALID' } });
    expect(mock.requests).toHaveLength(0);
  });
});
