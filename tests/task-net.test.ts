import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { NetError, safeGetJson } from '../server/task/net.js';
import { checkBaseUrl, sameOrigin } from '../shared/taskNet.js';

describe('checkBaseUrl (R12.1)', () => {
  it('allows Atlassian Cloud over https, normalizes, and refuses everything else for Jira', () => {
    expect(checkBaseUrl('jira', 'https://acme.atlassian.net/')).toMatchObject({ ok: true, url: 'https://acme.atlassian.net' });
    for (const bad of ['http://acme.atlassian.net', 'https://evil.com', 'https://acme.atlassian.net.evil.com', 'https://atlassian.net', 'ftp://acme.atlassian.net', 'https://user:pw@acme.atlassian.net', 'https://acme.atlassian.net/?a=1', 'not a url', '', 42]) {
      expect(checkBaseUrl('jira', bad).ok, String(bad)).toBe(false);
    }
  });
  it('Bitbucket only api.bitbucket.org; loopback is allowed for local mocks, nothing private otherwise', () => {
    expect(checkBaseUrl('bitbucket', 'https://api.bitbucket.org/2.0')).toMatchObject({ ok: true, url: 'https://api.bitbucket.org/2.0' });
    expect(checkBaseUrl('bitbucket', 'https://bitbucket.org').ok).toBe(false);
    expect(checkBaseUrl('jira', 'http://127.0.0.1:9999')).toMatchObject({ ok: true, loopback: true });
    expect(checkBaseUrl('jira', 'http://localhost:1')).toMatchObject({ ok: true });
    for (const bad of ['http://10.0.0.5', 'http://192.168.1.1', 'http://169.254.169.254', 'http://0.0.0.0', 'http://example.com']) expect(checkBaseUrl('jira', bad).ok, bad).toBe(false);
  });
  it('sameOrigin compares scheme, host and port', () => {
    expect(sameOrigin('http://127.0.0.1:1/a', 'http://127.0.0.1:1/b')).toBe(true);
    expect(sameOrigin('http://127.0.0.1:1/a', 'http://127.0.0.1:2/a')).toBe(false);
  });
});

describe('safeGetJson', () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  });
  async function serve(handler: http.RequestListener): Promise<string> {
    const s = http.createServer(handler);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  }
  const opts = (baseUrl: string, extra = {}) => ({ kind: 'jira' as const, baseUrl, headers: {}, ...extra });

  it('sends only GET with the given headers and parses JSON', async () => {
    const seen: { method?: string; auth?: string }[] = [];
    const base = await serve((req, res) => {
      seen.push({ method: req.method, auth: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json').end('{"a":1}');
    });
    const r = await safeGetJson(`${base}/x`, opts(base, { headers: { Authorization: 'Basic abc' } }));
    expect(r).toMatchObject({ status: 200, json: { a: 1 } });
    expect(seen).toEqual([{ method: 'GET', auth: 'Basic abc' }]);
  });
  it('refuses a host outside the allow-list before connecting', async () => {
    await expect(safeGetJson('https://evil.com/x', opts('https://evil.com'))).rejects.toMatchObject({ code: 'blocked' });
    const base = await serve((_q, res) => res.end('{}'));
    await expect(safeGetJson('https://evil.com/x', opts(base))).rejects.toMatchObject({ code: 'blocked' });
  });
  it('follows same-origin redirects and blocks cross-origin ones', async () => {
    const other = await serve((_q, res) => res.end('{"leak":true}'));
    const base = await serve((req, res) => {
      if (req.url === '/a') return void res.writeHead(302, { Location: '/b' }).end();
      if (req.url === '/b') return void res.end('{"ok":true}');
      if (req.url === '/out') return void res.writeHead(302, { Location: `${other}/x` }).end();
      if (req.url === '/loop') return void res.writeHead(302, { Location: '/loop' }).end();
      res.statusCode = 404;
      res.end();
    });
    expect((await safeGetJson(`${base}/a`, opts(base))).json).toEqual({ ok: true });
    await expect(safeGetJson(`${base}/out`, opts(base))).rejects.toMatchObject({ code: 'blocked' });
    await expect(safeGetJson(`${base}/loop`, opts(base))).rejects.toMatchObject({ code: 'redirect' });
  });
  it('caps the response size and the wait time, and reports bad JSON', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/big') return void res.end('x'.repeat(5000));
      if (req.url === '/slow') return void setTimeout(() => res.end('{}'), 500);
      res.end('<html>');
    });
    await expect(safeGetJson(`${base}/big`, opts(base, { maxBytes: 1000 }))).rejects.toMatchObject({ code: 'too-large' });
    await expect(safeGetJson(`${base}/slow`, opts(base, { timeoutMs: 100 }))).rejects.toMatchObject({ code: 'timeout' });
    await expect(safeGetJson(`${base}/html`, opts(base))).rejects.toMatchObject({ code: 'bad-json' });
  });
  it('reports a closed port as a plain network error without details', async () => {
    const err = (await safeGetJson('http://127.0.0.1:1/x', opts('http://127.0.0.1:1')).catch((e) => e)) as NetError;
    expect(err.code).toBe('network');
    expect(err.message).toBe('Tidak dapat terhubung ke server.');
  });
  it('reads Retry-After', async () => {
    const base = await serve((_q, res) => void res.writeHead(429, { 'Retry-After': '7' }).end('{}'));
    expect(await safeGetJson(`${base}/x`, opts(base))).toMatchObject({ status: 429, retryAfterSec: 7 });
  });
});
