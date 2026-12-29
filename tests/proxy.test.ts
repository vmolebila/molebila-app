import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import net from 'node:net';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { startMock, type Mock } from './mock.js';

let mock: Mock;
const { app } = createApp({ dataDir: path.join(mkdtempSync(path.join(os.tmpdir(), 'mb-')), 'c'), staticDir: '/nonexistent' });
const send = (payload: object) => request(app).post('/api/proxy').send(payload);

beforeAll(async () => {
  mock = await startMock();
});
afterAll(async () => {
  await mock.close();
});

describe('proxy: request fidelity', () => {
  it('sends exact method, query, headers and raw JSON body', async () => {
    mock.requests.length = 0;
    const r = await send({
      method: 'PUT',
      url: `${mock.url}/echo?a=1&b=two%20words`,
      headers: [
        { key: 'X-Custom', value: 'hello', enabled: true },
        { key: 'X-Disabled', value: 'no', enabled: false },
      ],
      body: { mode: 'raw', rawType: 'json', raw: '{"x":1}' },
    });
    expect(r.body.ok).toBe(true);
    expect(r.body.status).toBe(200);
    const got = mock.requests.at(-1)!;
    expect(got.method).toBe('PUT');
    expect(got.url).toBe('/echo?a=1&b=two%20words');
    expect(got.headers['x-custom']).toBe('hello');
    expect(got.headers['x-disabled']).toBeUndefined();
    expect(got.headers['content-type']).toBe('application/json');
    expect(got.body).toBe('{"x":1}');
    // response fields
    expect(r.body.statusText).toBe('OK');
    expect(r.body.headers.find((h: any) => h.key.toLowerCase() === 'x-mock').value).toBe('yes');
    expect(JSON.parse(r.body.body).method).toBe('PUT');
    expect(r.body.size).toBe(Buffer.byteLength(r.body.body));
    expect(typeof r.body.timeMs).toBe('number');
  });

  it('encodes urlencoded and form-data bodies', async () => {
    await send({ method: 'POST', url: `${mock.url}/echo`, body: { mode: 'urlencoded', urlencoded: [{ key: 'a b', value: 'c&d' }, { key: 'off', value: '1', enabled: false }] } });
    let got = mock.requests.at(-1)!;
    expect(got.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(got.body).toBe('a%20b=c%26d');

    await send({ method: 'POST', url: `${mock.url}/echo`, body: { mode: 'formdata', formdata: [{ key: 'f', value: 'v1' }] } });
    got = mock.requests.at(-1)!;
    expect(got.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(got.body).toContain('name="f"');
    expect(got.body).toContain('v1');
  });

  it('sends file and json form-data parts', async () => {
    const data = Buffer.from('hello file').toString('base64');
    await send({
      method: 'POST',
      url: `${mock.url}/echo`,
      body: {
        mode: 'formdata',
        formdata: [
          { key: 'meta', value: '{"a":1}', type: 'json' },
          { key: 'doc', value: 'a.pdf', type: 'file', fileMime: 'application/pdf', fileData: data },
        ],
      },
    });
    const got = mock.requests.at(-1)!;
    expect(got.body).toContain('name="meta"\r\nContent-Type: application/json\r\n\r\n{"a":1}');
    expect(got.body).toContain('name="doc"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\nhello file');
  });
  it('rejects a file field without content', async () => {
    const r = await send({ method: 'POST', url: `${mock.url}/echo`, body: { mode: 'formdata', formdata: [{ key: 'doc', value: 'a.pdf', type: 'file' }] } });
    expect(r.body).toMatchObject({ ok: false, error: { code: 'FILE_MISSING' } });
  });
  it('does not send a body for GET even if configured', async () => {
    await send({ method: 'GET', url: `${mock.url}/echo`, body: { mode: 'raw', raw: 'nope' } });
    expect(mock.requests.at(-1)!.body).toBe('');
  });

  it('applies Bearer auth', async () => {
    await send({ url: `${mock.url}/echo`, auth: { type: 'bearer', token: 'tok123' } });
    expect(mock.requests.at(-1)!.headers.authorization).toBe('Bearer tok123');
  });

  it('applies Basic auth', async () => {
    await send({ url: `${mock.url}/echo`, auth: { type: 'basic', username: 'vadli', password: 'p:ss' } });
    expect(mock.requests.at(-1)!.headers.authorization).toBe('Basic ' + Buffer.from('vadli:p:ss').toString('base64'));
  });

  it('applies API key in header and in query', async () => {
    await send({ url: `${mock.url}/echo`, auth: { type: 'apikey', key: 'X-Api-Key', value: 'k1', in: 'header' } });
    expect(mock.requests.at(-1)!.headers['x-api-key']).toBe('k1');
    await send({ url: `${mock.url}/echo?z=9`, auth: { type: 'apikey', key: 'api_key', value: 'k 2', in: 'query' } });
    expect(mock.requests.at(-1)!.url).toBe('/echo?z=9&api_key=k%202');
  });

  it('reports non-2xx status and does not follow it as an error', async () => {
    const r = await send({ url: `${mock.url}/status` });
    expect(r.body.ok).toBe(true);
    expect(r.body.status).toBe(418);
    expect(r.body.statusText).toBe('I am a teapot');
  });
});

describe('proxy: errors', () => {
  it('invalid URL', async () => {
    const r = await send({ url: 'not a url' });
    expect(r.body).toMatchObject({ ok: false, error: { code: 'INVALID_URL' } });
    const r2 = await send({ url: 'ftp://example.com' });
    expect(r2.body.error.code).toBe('INVALID_URL');
    const r3 = await send({ url: '' });
    expect(r3.body.error.code).toBe('INVALID_URL');
  });

  it('connection refused', async () => {
    const free = await new Promise<number>((res) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => res(p));
      });
    });
    const r = await send({ url: `http://127.0.0.1:${free}/` });
    expect(r.body).toMatchObject({ ok: false, error: { code: 'CONNECTION_REFUSED' } });
  });

  it('DNS failure', async () => {
    const r = await send({ url: 'http://nonexistent-host.invalid/' });
    expect(r.body.ok).toBe(false);
    expect(['DNS_FAILURE', 'NETWORK_ERROR']).toContain(r.body.error.code);
    expect(r.body.error.code).toBe('DNS_FAILURE');
  });

  it('timeout', async () => {
    const r = await send({ url: `${mock.url}/slow`, timeoutMs: 200 });
    expect(r.body).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });
  });

  it('oversized response', async () => {
    const r = await send({ url: `${mock.url}/big?n=5000`, maxBytes: 1000 });
    expect(r.body).toMatchObject({ ok: false, error: { code: 'RESPONSE_TOO_LARGE' } });
    const ok = await send({ url: `${mock.url}/big?n=5000`, maxBytes: 6000 });
    expect(ok.body.ok).toBe(true);
    expect(ok.body.size).toBe(5000);
  });

  it('default cap is 10 MB', async () => {
    const r = await send({ url: `${mock.url}/big?n=${10 * 1024 * 1024 + 10}` });
    expect(r.body.error.code).toBe('RESPONSE_TOO_LARGE');
  });
});

describe('api hardening', () => {
  it('rejects foreign Origin and foreign Host', async () => {
    const a = await request(app).post('/api/proxy').set('Origin', 'http://evil.example').send({ url: `${mock.url}/echo` });
    expect(a.status).toBe(403);
    const b = await request(app).post('/api/proxy').set('Host', 'evil.example').send({ url: `${mock.url}/echo` });
    expect(b.status).toBe(403);
  });
  it('health endpoint', async () => {
    const r = await request(app).get('/api/health');
    expect(r.body.ok).toBe(true);
  });
});
