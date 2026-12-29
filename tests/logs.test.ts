import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { BODY_LIMIT, LogStore, buildLogEntry, matchesFilters, statusClass, truncateText, type LogEntry } from '../server/logs.js';
import { MASK, redactEntry, redactUrl, scrubSecrets, isSensitiveHeader } from '../server/redact.js';
import { DEFAULT_LOGGING, LIMITS, MAX_LOG_ENTRIES } from '../server/settings.js';
import { MOCK_ALLOWED_ORIGIN, startMock, type Mock } from './mock.js';

const SECRET = 'dummy-secret-123';

describe('redaction (unit)', () => {
  it('sensitive header names', () => {
    for (const h of ['Authorization', 'proxy-authorization', 'Cookie', 'Set-Cookie', 'X-API-Key', 'X-Auth-Token', 'client-secret', 'my-api-key']) expect(isSensitiveHeader(h)).toBe(true);
    expect(isSensitiveHeader('Content-Type')).toBe(false);
    expect(isSensitiveHeader('X-Custom', ['x-custom'])).toBe(true);
  });
  it('sensitive query keys and URL user-info password', () => {
    expect(redactUrl('http://h/p?api_key=1&apikey=2&token=3&access_token=4&key=5&secret=6&password=7&page=2')).toBe(
      `http://h/p?api_key=${MASK}&apikey=${MASK}&token=${MASK}&access_token=${MASK}&key=${MASK}&secret=${MASK}&password=${MASK}&page=2`,
    );
    expect(redactUrl('http://u:pw@h/p#x?token=1')).toBe(`http://u:${MASK}@h/p#x?token=1`);
    expect(redactUrl('{{base}}/p?Token={{t}}&my=1', ['my'])).toBe(`{{base}}/p?Token=${MASK}&my=${MASK}`);
  });
  it('secret values anywhere (plain, URL-encoded, form-encoded)', () => {
    expect(scrubSecrets(`a ${SECRET} b`, [SECRET])).toBe(`a ${MASK} b`);
    expect(scrubSecrets('x=dummy%20secret&y=dummy+secret', ['dummy secret'])).toBe(`x=${MASK}&y=${MASK}`);
    expect(scrubSecrets('nothing', [''])).toBe('nothing');
  });
  it('whole entry: url, headers (incl. Basic password), bodies, draft, error message', () => {
    const e = buildLogEntry({
      source: 'send',
      method: 'POST',
      rawUrl: '{{base}}/p?q={{tok}}',
      resolvedUrl: `http://h/p?q=${SECRET}&token=abc`,
      requestHeaders: [{ key: 'Authorization', value: 'Basic ZHVtbXk6cGFzcw==' }, { key: 'X-Echo', value: `v-${SECRET}` }],
      requestBody: `{"s":"${SECRET}"}`,
      response: { status: 200, statusText: 'OK', headers: [{ key: 'Set-Cookie', value: 'sid=1' }], body: Buffer.from(`echo ${SECRET}`) },
      error: undefined,
      durationMs: 3,
      draft: { url: '{{base}}', headers: [{ key: 'X-Lit', value: SECRET }], body: { raw: SECRET, urlencoded: [{ key: 'k', value: SECRET }], formdata: [] } },
      redact: { secrets: [SECRET] },
    });
    const { entry, redacted } = redactEntry(e, { secrets: [SECRET] });
    expect(redacted).toBe(true);
    expect(JSON.stringify(entry)).not.toContain(SECRET);
    expect(entry.request.headers[0].value).toBe(MASK);
    expect(entry.resolvedUrl).toBe(`http://h/p?q=${MASK}&token=${MASK}`);
    expect(entry.response!.headers[0].value).toBe(MASK);
    expect(entry.response!.body).toBe(`echo ${MASK}`);
  });
});

describe('redaction keeps {{variable}} refs in the re-open draft (regression)', () => {
  it('sensitive header holding only {{token}} stays raw in draft, masked in what was sent', () => {
    const e = { request: { headers: [{ key: 'X-Token', value: SECRET }] }, draft: { headers: [{ key: 'X-Token', value: '{{token}}' }, { key: 'Authorization', value: 'Bearer literal' }] } };
    const { entry } = redactEntry(e, { secrets: [SECRET] });
    expect(entry.request.headers[0].value).toBe(MASK);
    expect(entry.draft.headers[0].value).toBe('{{token}}');
    expect(entry.draft.headers[1].value).toBe(MASK);
  });
});

describe('entry building (unit)', () => {
  it('truncates bodies at 256 KB with a flag', () => {
    const big = 'a'.repeat(BODY_LIMIT + 10);
    expect(truncateText(big)).toMatchObject({ truncated: true });
    expect(truncateText(big).text.length).toBe(BODY_LIMIT);
    const e = buildLogEntry({ source: 'send', method: 'POST', rawUrl: 'x', resolvedUrl: 'x', requestHeaders: [], requestBody: big, response: { status: 200, statusText: 'OK', headers: [], body: Buffer.from(big) }, durationMs: 1, redact: { secrets: [] } });
    expect(e.request.bodyTruncated).toBe(true);
    expect(e.response!.truncated).toBe(true);
    expect(e.response!.size).toBe(BODY_LIMIT + 10);
  });
  it('binary responses keep metadata only', () => {
    const e = buildLogEntry({ source: 'send', method: 'GET', rawUrl: 'x', resolvedUrl: 'x', requestHeaders: [], response: { status: 200, statusText: 'OK', headers: [{ key: 'Content-Type', value: 'image/png' }], body: Buffer.from([0xff, 0xd8, 0x00, 0x9f]) }, durationMs: 1, redact: { secrets: [] } });
    expect(e.response).toEqual({ headers: [{ key: 'Content-Type', value: 'image/png' }], binary: true, contentType: 'image/png', size: 4 });
  });
  it('filters', () => {
    const base = { id: 'a', timestamp: '2026-01-01T00:00:00.000Z', source: 'send', method: 'GET', rawUrl: '{{b}}/x', resolvedUrl: 'http://h/x', authType: 'none', request: { headers: [], body: 'hello body' }, durationMs: 1, redacted: false, environmentName: 'Dev' } as unknown as LogEntry;
    const ok = { ...base, status: 201 };
    const err = { ...base, error: { code: 'TIMEOUT', message: 't' } };
    expect(statusClass(ok)).toBe('2xx');
    expect(statusClass(err)).toBe('error');
    expect(matchesFilters(ok, { q: 'HELLO' })).toBe(true);
    expect(matchesFilters(ok, { q: 'nope' })).toBe(false);
    expect(matchesFilters(ok, { method: 'post' })).toBe(false);
    expect(matchesFilters(ok, { status: '2xx', source: 'send', environment: 'Dev' })).toBe(true);
    expect(matchesFilters(err, { status: 'error' })).toBe(true);
    expect(matchesFilters(ok, { environment: '__none__' })).toBe(false);
    expect(matchesFilters(ok, { since: Date.parse(base.timestamp) })).toBe(false);
  });
});

describe('request log keeps only the newest 100 entries', () => {
  const mk = (i: number): LogEntry => ({ id: `id-${i}`, timestamp: new Date(1700000000000 + i * 1000).toISOString(), source: 'send', method: 'GET', rawUrl: 'x', resolvedUrl: `http://h/${i}`, authType: 'none', request: { headers: [] }, durationMs: 1, redacted: false });
  it('is 100 by default and the setting cannot be raised above it', () => {
    expect(DEFAULT_LOGGING.maxEntries).toBe(100);
    expect(LIMITS.maxEntries).toEqual([1, 100]);
  });
  it('every new entry triggers the check and deletes the oldest ones first, even if the setting says more', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-logs-'));
    const s = new LogStore(dir, async () => ({ ...DEFAULT_LOGGING, maxEntries: 5000 }));
    for (let i = 0; i < 100; i++) await s.append(mk(i));
    expect((await s.all()).length).toBe(100);
    await s.append(mk(100));
    const ids = (await s.all()).map((e) => e.id);
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe('id-1'); // id-0 (the oldest) was removed
    expect(ids.at(-1)).toBe('id-100');
    for (let i = 101; i < 130; i++) await s.append(mk(i));
    s.reset(); // read it back from disk
    const kept = (await s.all()).map((e) => e.id);
    expect(kept).toHaveLength(100);
    expect(kept[0]).toBe('id-30');
    expect(kept.at(-1)).toBe('id-129');
  });
  it('a log that is already over the limit (older version) shrinks to 100 on the next request', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-logs-'));
    const big = new LogStore(dir, async () => ({ ...DEFAULT_LOGGING, maxEntries: 100 }));
    // simulate old data: write 150 lines straight into a segment
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path.join(dir, 'seg-000001.jsonl'), Array.from({ length: 150 }, (_, i) => JSON.stringify(mk(i))).join('\n') + '\n');
    expect((await big.all()).length).toBe(150);
    await big.append(mk(150));
    const ids = (await big.all()).map((e) => e.id);
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe('id-51');
  });
});
describe('LogStore retention and corruption (unit)', () => {
  const mk = (i: number): LogEntry => ({ id: `id-${i}`, timestamp: new Date(1700000000000 + i * 1000).toISOString(), source: 'send', method: 'GET', rawUrl: 'x', resolvedUrl: `http://h/${i}`, authType: 'none', request: { headers: [] }, durationMs: 1, redacted: false });
  it('prunes oldest first by count and by size, across segments', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-logs-'));
    let settings = { ...DEFAULT_LOGGING, maxEntries: 3 };
    const s = new LogStore(dir, async () => settings);
    for (let i = 0; i < 5; i++) await s.append(mk(i));
    expect((await s.all()).map((e) => e.id)).toEqual(['id-2', 'id-3', 'id-4']);
    settings = { ...settings, maxEntries: 500, maxBytes: 64 * 1024 };
    const big = { ...mk(9), request: { headers: [], body: 'x'.repeat(40 * 1024) } };
    await s.append(big);
    await s.append({ ...big, id: 'id-10', timestamp: new Date(1700000099000).toISOString() });
    expect((await s.all()).map((e) => e.id)).toEqual(['id-10']);
    s.reset();
    expect((await s.all()).map((e) => e.id)).toEqual(['id-10']); // on disk too
  });
  it('keeps one segment (the cap is below the segment size) and skips corrupted lines with a warning', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-logs-'));
    const s = new LogStore(dir, async () => ({ ...DEFAULT_LOGGING }));
    for (let i = 0; i < 205; i++) await s.append(mk(i));
    expect(readdirSync(dir).sort()).toEqual(['seg-000001.jsonl']);
    appendFileSync(path.join(dir, 'seg-000001.jsonl'), '{"broken": tru');
    s.reset();
    const r = await s.list({});
    expect(r.total).toBe(MAX_LOG_ENTRIES); // 205 were written, only the newest 100 are kept
    expect(r.warnings[0]).toMatch(/corrupted line/);
    await s.append(mk(300)); // starts on a fresh line after the torn write
    s.reset();
    expect((await s.list({})).total).toBe(MAX_LOG_ENTRIES);
  });
  it('disabled logging writes nothing', async () => {
    const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'mb-logs-')), 'logs');
    const s = new LogStore(dir, async () => ({ ...DEFAULT_LOGGING, enabled: false }));
    expect(await s.append(mk(1))).toBe(false);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('/api/logs integration', () => {
  let mock: Mock;
  let root: string;
  let ctx: ReturnType<typeof createApp>;
  const app = () => ctx.app;
  beforeAll(async () => {
    mock = await startMock();
  });
  afterAll(async () => {
    await mock.close();
  });
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'mb-logapi-'));
    ctx = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' });
  });
  const logsOnDisk = () => {
    const dir = path.join(root, 'logs');
    return existsSync(dir) ? readdirSync(dir).map((f) => readFileSync(path.join(dir, f), 'utf8')).join('') : '';
  };

  it('real values are stored by default (the Logs panel hides them behind an eye); redaction is opt-in', async () => {
    const env = (await request(app()).post('/api/environments').send({ name: 'Dev', values: [{ key: 'base', value: mock.url }, { key: 'tok', value: SECRET, type: 'secret' }] })).body;
    await request(app()).delete('/api/logs');
    await request(app()).post('/api/proxy').send({ environmentId: env.id, method: 'GET', url: '{{base}}/echo?q={{tok}}', headers: [{ key: 'X-Signature', value: '{{tok}}' }], auth: { type: 'bearer', token: 'bearer-real-1' } });
    const list = (await request(app()).get('/api/logs')).body;
    const e = (await request(app()).get(`/api/logs/${list.items[0].id}`)).body;
    expect(e.redacted).toBe(false);
    expect(e.resolvedUrl).toBe(`${mock.url}/echo?q=${SECRET}`);
    expect(JSON.stringify(e.request.headers)).toContain('Bearer bearer-real-1');
    expect(JSON.stringify(e.request.headers)).toContain(SECRET);
  });
  it('proxy request is logged with correct fields; redacted when "store sensitive" is off; nothing outside data/logs', async () => {
    await request(app()).put('/api/settings').send({ logging: { storeSensitive: false } });
    const env = (await request(app()).post('/api/environments').send({ name: 'Dev', values: [{ key: 'base', value: mock.url }, { key: 'tok', value: SECRET, type: 'secret' }] })).body;
    const before = readdirSync(root).sort();
    const r = await request(app())
      .post('/api/proxy')
      .send({
        environmentId: env.id,
        meta: { requestName: 'My req', collectionId: 'c1', itemId: 'i1' },
        method: 'POST',
        url: '{{base}}/echo?q={{tok}}',
        headers: [{ key: 'X-Echo', value: '{{tok}}' }],
        auth: { type: 'basic', username: 'dummy-user', password: 'dummy-pass-9' },
        body: { mode: 'raw', rawType: 'json', raw: '{"t":"{{tok}}"}' },
      });
    expect(r.body.ok).toBe(true);
    const list = (await request(app()).get('/api/logs')).body;
    expect(list.total).toBe(1);
    const s = list.items[0];
    expect(s).toMatchObject({ source: 'send', method: 'POST', status: 200, statusText: 'OK', requestName: 'My req', collectionId: 'c1', environmentName: 'Dev', authType: 'basic', redacted: true });
    expect(s.rawUrl).toBe(`{{base}}/echo?q={{tok}}`);
    expect(s.resolvedUrl).toBe(`${mock.url}/echo?q=${MASK}`);
    expect(s.sizeBytes).toBe(r.body.size);
    expect(typeof s.durationMs).toBe('number');
    const full = (await request(app()).get(`/api/logs/${s.id}`)).body;
    expect(full.request.headers.find((h: any) => h.key === 'Authorization').value).toBe(MASK);
    expect(full.request.headers.find((h: any) => h.key === 'X-Echo').value).toBe(MASK);
    expect(full.request.body).toBe(`{"t":"${MASK}"}`);
    expect(full.response.body).toContain('"method":"POST"');
    expect(full.response.headers.some((h: any) => h.key.toLowerCase() === 'x-mock')).toBe(true);
    expect(full.draft).toMatchObject({ method: 'POST', url: '{{base}}/echo?q={{tok}}', auth: { type: 'basic', password: '' } });
    const disk = logsOnDisk();
    expect(disk).not.toContain(SECRET);
    expect(disk).not.toContain('dummy-pass-9');
    expect(disk).not.toContain(Buffer.from('dummy-user:dummy-pass-9').toString('base64'));
    // only logs/ (and environments/) were added to the data root
    expect(readdirSync(root).sort().filter((n) => !before.includes(n))).toEqual(['logs']);
  });

  it('"Store sensitive values in log" ON keeps plain text', async () => {
    await request(app()).put('/api/settings').send({ logging: { storeSensitive: true } });
    await request(app()).post('/api/proxy').send({ url: `${mock.url}/echo?token=${SECRET}` });
    expect(logsOnDisk()).toContain(SECRET);
  });

  it('failures are logged with error codes', async () => {
    await request(app()).post('/api/proxy').send({ url: 'not a url' });
    await request(app()).post('/api/proxy').send({ url: 'http://127.0.0.1:1/' });
    await request(app()).post('/api/proxy').send({ url: `${mock.url}/slow`, timeoutMs: 100 });
    await request(app()).post('/api/proxy').send({ url: `${mock.url}/big?n=5000`, maxBytes: 1000 });
    const items = (await request(app()).get('/api/logs')).body.items;
    expect(items.map((i: any) => i.error?.code)).toEqual(['RESPONSE_TOO_LARGE', 'TIMEOUT', 'CONNECTION_REFUSED', 'INVALID_URL']);
    expect((await request(app()).get('/api/logs?status=error')).body.total).toBe(4);
  });

  it('CORS check logs the preflight and (for GET) the actual request', async () => {
    await request(app()).post('/api/cors-check').send({ method: 'GET', url: `${mock.url}/cors/wildcard`, origin: MOCK_ALLOWED_ORIGIN });
    let items = (await request(app()).get('/api/logs')).body.items;
    expect(items.map((i: any) => [i.source, i.method])).toEqual([['cors-actual', 'GET'], ['cors-preflight', 'OPTIONS']]);
    await request(app()).delete('/api/logs');
    await request(app()).post('/api/cors-check').send({ method: 'PUT', url: `${mock.url}/cors/wildcard`, origin: MOCK_ALLOWED_ORIGIN });
    items = (await request(app()).get('/api/logs')).body.items;
    expect(items.map((i: any) => i.source)).toEqual(['cors-preflight']);
    const pre = (await request(app()).get(`/api/logs/${items[0].id}`)).body;
    expect(pre.request.headers.find((h: any) => h.key === 'Access-Control-Request-Method').value).toBe('PUT');
  });

  it('persists across a server restart; corrupted line skipped', async () => {
    await request(app()).post('/api/proxy').send({ url: `${mock.url}/echo?a=1` });
    const dir = path.join(root, 'logs');
    appendFileSync(path.join(dir, readdirSync(dir)[0]), 'garbage line\n');
    const again = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' }).app;
    const r = (await request(again).get('/api/logs')).body;
    expect(r.total).toBe(1);
    expect(r.items[0].resolvedUrl).toBe(`${mock.url}/echo?a=1`);
    expect(r.warnings.join(' ')).toMatch(/corrupted/);
  });

  it('pagination, filters, delete one, clear all, export, invalid ids', async () => {
    for (let i = 0; i < 55; i++) await request(app()).post('/api/proxy').send({ method: i % 2 ? 'POST' : 'GET', url: `${mock.url}/echo?i=${i}` });
    const p1 = (await request(app()).get('/api/logs')).body;
    expect(p1.items).toHaveLength(50);
    expect(p1.total).toBe(55);
    expect(p1.items[0].resolvedUrl).toBe(`${mock.url}/echo?i=54`); // newest first
    const p2 = (await request(app()).get(`/api/logs?cursor=${p1.nextCursor}`)).body;
    expect(p2.items).toHaveLength(5);
    expect(p2.nextCursor).toBeNull();
    expect((await request(app()).get('/api/logs?method=POST')).body.total).toBe(27);
    expect((await request(app()).get('/api/logs?q=i%3D7')).body.total).toBe(1);
    const id = p1.items[0].id;
    expect((await request(app()).delete(`/api/logs/${id}`)).status).toBe(204);
    expect((await request(app()).get(`/api/logs/${id}`)).status).toBe(404);
    expect((await request(app()).get('/api/logs/..%2F..%2Fsecret')).status).toBe(400);
    const exp = await request(app()).get('/api/logs/export');
    expect(exp.headers['content-disposition']).toMatch(/molebila-log-/);
    expect(JSON.parse(exp.text)).toHaveLength(54);
    expect((await request(app()).delete('/api/logs')).status).toBe(204);
    expect((await request(app()).get('/api/logs')).body.total).toBe(0);
  });

  it('logging disabled -> nothing written; settings persisted in settings.json', async () => {
    const s = await request(app()).put('/api/settings').send({ logging: { enabled: false, maxEntries: 7 } });
    expect(s.body.logging).toMatchObject({ enabled: false, maxEntries: 7, storeSensitive: true });
    expect(JSON.parse(readFileSync(path.join(root, 'settings.json'), 'utf8')).logging.maxEntries).toBe(7);
    await request(app()).post('/api/proxy').send({ url: `${mock.url}/echo` });
    expect((await request(app()).get('/api/logs')).body.total).toBe(0);
    expect((await request(app()).put('/api/settings').send({ logging: { enabled: 'yes' } })).status).toBe(400);
  });

  it('general.autoRevealActiveRequest: missing by default (= ON), boolean only, persisted', async () => {
    expect((await request(app()).get('/api/settings')).body.general.autoRevealActiveRequest).toBeUndefined();
    expect((await request(app()).put('/api/settings').send({ general: { autoRevealActiveRequest: 'no' } })).status).toBe(400);
    const s = await request(app()).put('/api/settings').send({ general: { autoRevealActiveRequest: false } });
    expect(s.body.general.autoRevealActiveRequest).toBe(false);
    expect(JSON.parse(readFileSync(path.join(root, 'settings.json'), 'utf8')).general.autoRevealActiveRequest).toBe(false);
  });

  it('corrupted settings.json falls back to defaults with a warning', async () => {
    writeFileSync(path.join(root, 'settings.json'), '{oops');
    const fresh = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' }).app;
    const r = (await request(fresh).get('/api/settings')).body;
    expect(r.logging.enabled).toBe(true);
    expect(r.warning).toMatch(/ignored/);
  });
});
