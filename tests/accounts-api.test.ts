import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { BIG, bearer, makeApp, person, signIn, signUp } from './accountsHelper.js';
import { GENERIC_REGISTER, GENERIC_REQUEST } from '../server/auth/router.js';

const col = (name: string) => ({ info: { name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [{ name: 'R', request: { method: 'GET', url: 'http://x' } }] });
const binary = (r: any) => new Uint8Array(r.body as Buffer);
const pb = (req: any) => req.buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

/** These tests look at the JSON files on disk, so they run on the file provider. */
const LOCAL = { STORAGE_PROVIDER: 'local' };
describe('register', () => {
  it('creates the user, folder and default files; same generic answer for duplicates', async () => {
    const ctx = await makeApp({ env: LOCAL });
    const p = person({ email: 'New.User@Example.com ' });
    const a = await ctx.http.post('/api/auth/register').send(p);
    const b = await ctx.http.post('/api/auth/register').send({ ...p, email: 'new.user@example.com', name: 'Other' });
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(a.body).toEqual(GENERIC_REGISTER);
    expect(b.body).toEqual(a.body);
    const ids = readdirSync(path.join(ctx.dir, 'users'));
    expect(ids).toHaveLength(1);
    expect(readdirSync(path.join(ctx.dir, 'users', ids[0])).sort()).toEqual(['auth.json', 'collections', 'environments', 'preferences.json', 'profile.json']);
    const profile = JSON.parse(readFileSync(path.join(ctx.dir, 'users', ids[0], 'profile.json'), 'utf8'));
    expect(profile).toMatchObject({ schemaVersion: 1, id: ids[0], name: 'Ada Lovelace', email: 'new.user@example.com', phoneNo: '+628123456789', expertise: 'Math' });
    expect(JSON.parse(readFileSync(path.join(ctx.dir, 'users', ids[0], 'preferences.json'), 'utf8')).settings.logging.enabled).toBe(true);
  });
  it.each([
    [{ name: '' }, /name/],
    [{ email: 'bad' }, /email/],
    [{ phoneNo: '123' }, /phoneNo/],
    [{ expertise: ' ' }, /expertise/],
  ])('validates %j', async (patch, re) => {
    const ctx = await makeApp({ env: LOCAL });
    const r = await ctx.http.post('/api/auth/register').send({ ...person(), ...patch });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(re);
    expect(readdirSync(path.join(ctx.dir, 'users'))).toHaveLength(0);
  });
  it('ignores a client-supplied userId', async () => {
    const ctx = await makeApp({ env: LOCAL });
    await ctx.http.post('/api/auth/register').send({ ...person(), userId: 'usr_00000000000000000000', id: 'x' });
    expect(readdirSync(path.join(ctx.dir, 'users'))[0]).not.toBe('usr_00000000000000000000');
  });
});

describe('passwordless login', () => {
  it('request is generic for known and unknown emails', async () => {
    const ctx = await makeApp();
    const u = await signUp(ctx);
    const known = await ctx.http.post('/api/auth/login/request').send({ email: u.email });
    const unknown = await ctx.http.post('/api/auth/login/request').send({ email: 'nobody@example.com' });
    await ctx.service.idle();
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.body).toEqual(GENERIC_REQUEST);
    expect(unknown.body).toEqual(known.body);
    expect(ctx.sender.sent.some((m) => m.email === 'nobody@example.com')).toBe(false);
  });
  it('verify errors are one generic 401 (unknown email, wrong code, no code)', async () => {
    const ctx = await makeApp();
    const p = person();
    await ctx.http.post('/api/auth/register').send(p);
    const bodies = [];
    for (const body of [{ email: 'nobody@example.com', code: '123456' }, { email: p.email, code: '123456' }, { email: p.email, code: 'abc' }, {}]) {
      const r = await ctx.http.post('/api/auth/login/verify').send(body);
      expect(r.status).toBe(401);
      bodies.push(r.body);
    }
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
  });
  it('code is 6 digits, hashed at rest, single use', async () => {
    const ctx = await makeApp({ env: LOCAL });
    const p = person();
    await ctx.http.post('/api/auth/register').send(p);
    await ctx.http.post('/api/auth/login/request').send({ email: p.email });
    await ctx.service.idle();
    const code = ctx.sender.lastCode(p.email);
    expect(code).toMatch(/^\d{6}$/);
    const id = readdirSync(path.join(ctx.dir, 'users'))[0];
    const authText = readFileSync(path.join(ctx.dir, 'users', id, 'auth.json'), 'utf8');
    expect(authText).not.toContain(code);
    expect(JSON.parse(authText).otp.codeHash).toMatch(/^[a-f0-9]{64}$/);
    const ok = await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code });
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie'][0]).toMatch(/molebila_session=.+HttpOnly.*SameSite=Strict/);
    expect(JSON.parse(readFileSync(path.join(ctx.dir, 'users', id, 'auth.json'), 'utf8')).otp).toBeNull();
    const again = await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code });
    expect(again.status).toBe(401);
  });
  it('expires after 10 minutes', async () => {
    const clock = { t: 1_700_000_000_000 };
    const ctx = await makeApp({ clock });
    const p = person();
    await ctx.http.post('/api/auth/register').send(p);
    await ctx.http.post('/api/auth/login/request').send({ email: p.email });
    await ctx.service.idle();
    clock.t += 10 * 60_000 + 1;
    expect((await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code: ctx.sender.lastCode(p.email) })).status).toBe(401);
  });
  it('locks the code after 5 wrong attempts, even for the right code', async () => {
    const ctx = await makeApp();
    const p = person();
    await ctx.http.post('/api/auth/register').send(p);
    await ctx.http.post('/api/auth/login/request').send({ email: p.email });
    await ctx.service.idle();
    const code = ctx.sender.lastCode(p.email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code: wrong })).status).toBe(401);
    expect((await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code })).status).toBe(401);
  });
  it('4 wrong attempts still allow the right code; a new request invalidates the old code', async () => {
    const ctx = await makeApp();
    const p = person();
    await ctx.http.post('/api/auth/register').send(p);
    await ctx.http.post('/api/auth/login/request').send({ email: p.email });
    await ctx.service.idle();
    const first = ctx.sender.lastCode(p.email);
    const wrong = first === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code: wrong });
    await ctx.http.post('/api/auth/login/request').send({ email: p.email });
    await ctx.service.idle();
    const second = ctx.sender.lastCode(p.email);
    if (second !== first) expect((await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code: first })).status).toBe(401);
    expect((await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code: second })).status).toBe(200);
  });
  it('login works with any email casing', async () => {
    const ctx = await makeApp();
    const p = person({ email: 'Mixed.Case@Example.com' });
    await ctx.http.post('/api/auth/register').send(p);
    const token = await signIn(ctx, 'MIXED.case@example.COM');
    expect((await ctx.http.get('/api/auth/me').set(bearer(token))).body.user.name).toBe('Ada Lovelace');
  });
});

describe('sessions', () => {
  it('requires a session on every /api route except health and public auth', async () => {
    const ctx = await makeApp();
    for (const [m, url] of [['get', '/api/collections'], ['get', '/api/environments'], ['get', '/api/settings'], ['get', '/api/workspace'], ['get', '/api/logs'], ['post', '/api/proxy'], ['get', '/api/account/export'], ['get', '/api/auth/me'], ['get', '/api/data/summary'], ['get', '/api/nope']] as const) {
      expect((await (ctx.http as any)[m](url)).status, url).toBe(401);
    }
    expect((await ctx.http.get('/api/health')).status).toBe(200);
    expect((await ctx.http.get('/api/collections').set(bearer('garbage'))).status).toBe(401);
  });
  it('accepts the cookie as well as Bearer, and logout revokes the token', async () => {
    const ctx = await makeApp();
    const p = person();
    await ctx.http.post('/api/auth/register').send(p);
    await ctx.http.post('/api/auth/login/request').send({ email: p.email });
    await ctx.service.idle();
    const login = await ctx.http.post('/api/auth/login/verify').send({ email: p.email, code: ctx.sender.lastCode(p.email) });
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    expect((await ctx.http.get('/api/collections').set('Cookie', cookie)).status).toBe(200);
    expect((await ctx.http.post('/api/auth/logout').set('Cookie', cookie)).status).toBe(204);
    expect((await ctx.http.get('/api/collections').set('Cookie', cookie)).status).toBe(401);
    expect((await ctx.http.get('/api/collections').set(bearer(login.body.token))).status).toBe(401);
    // a new login still works
    expect((await ctx.http.get('/api/collections').set(bearer(await signIn(ctx, p.email)))).status).toBe(200);
  });
  it('rejects expired tokens', async () => {
    const clock = { t: 1_700_000_000_000 };
    const ctx = await makeApp({ clock });
    const u = await signUp(ctx);
    expect((await ctx.http.get('/api/collections').set(bearer(u.token))).status).toBe(200);
    clock.t += 6 * 24 * 3_600_000; // still inside the 1 week default
    expect((await ctx.http.get('/api/collections').set(bearer(u.token))).status).toBe(200);
    clock.t += 2 * 24 * 3_600_000;
    expect((await ctx.http.get('/api/collections').set(bearer(u.token))).status).toBe(401);
  });
});

describe('rate limiting', () => {
  it('limits register per IP with Retry-After', async () => {
    const ctx = await makeApp({ rules: { ...BIG, register: { max: 2, windowMs: 60_000 } } });
    expect((await ctx.http.post('/api/auth/register').send(person())).status).toBe(202);
    expect((await ctx.http.post('/api/auth/register').send(person())).status).toBe(202);
    const r = await ctx.http.post('/api/auth/register').send(person());
    expect(r.status).toBe(429);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
  });
  it('limits login requests per email, identically for unknown emails', async () => {
    const ctx = await makeApp({ rules: { ...BIG, 'login-email': { max: 2, windowMs: 60_000 } } });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await ctx.http.post('/api/auth/login/request').send({ email: 'ghost@example.com' })).status);
    expect(statuses).toEqual([202, 202, 429]);
    expect((await ctx.http.post('/api/auth/login/request').send({ email: 'other@example.com' })).status).toBe(202);
  });
  it('limits verify attempts per IP', async () => {
    const ctx = await makeApp({ rules: { ...BIG, verify: { max: 2, windowMs: 60_000 } } });
    const s = [];
    for (let i = 0; i < 3; i++) s.push((await ctx.http.post('/api/auth/login/verify').send({ email: 'a@b.co', code: '123456' })).status);
    expect(s).toEqual([401, 401, 429]);
  });
});

describe('user isolation', () => {
  it('user B cannot read, write, delete or list user A data, whatever the request claims', async () => {
    const ctx = await makeApp({ env: LOCAL });
    const a = await signUp(ctx);
    const b = await signUp(ctx);
    const created = (await ctx.http.post('/api/collections').set(bearer(a.token)).send({ name: 'Secret A' })).body;
    const id = created.info._postman_id;
    const env = (await ctx.http.post('/api/environments').set(bearer(a.token)).send({ name: 'EnvA', values: [{ key: 'k', value: 'v' }] })).body;
    await ctx.http.put('/api/globals').set(bearer(a.token)).send({ values: [{ key: 'g', value: '1' }] });
    await ctx.http.put('/api/settings').set(bearer(a.token)).send({ general: { autoSaveToCollection: true } });

    const idA = readdirSync(path.join(ctx.dir, 'users')).find((u) => JSON.parse(readFileSync(path.join(ctx.dir, 'users', u, 'profile.json'), 'utf8')).email === a.email.toLowerCase())!;
    const sneaky = { 'x-user-id': idA, 'x-userid': idA };
    for (const url of [`/api/collections/${id}`, `/api/collections/${id}?userId=${idA}`, `/api/collections/${id}/export`, `/api/environments/${env.id}`]) {
      expect((await ctx.http.get(url).set(bearer(b.token)).set(sneaky)).status, url).toBe(404);
    }
    expect((await ctx.http.put(`/api/collections/${id}`).set(bearer(b.token)).send({ ...created, userId: idA })).status).toBe(404);
    expect((await ctx.http.delete(`/api/collections/${id}`).set(bearer(b.token))).status).toBe(404);
    expect((await ctx.http.post(`/api/collections/${id}/duplicate`).set(bearer(b.token))).status).toBe(404);
    expect((await ctx.http.delete(`/api/environments/${env.id}`).set(bearer(b.token))).status).toBe(404);
    expect((await ctx.http.get('/api/collections').set(bearer(b.token))).body.collections).toEqual([]);
    expect((await ctx.http.get('/api/environments').set(bearer(b.token))).body.environments).toEqual([]);
    expect((await ctx.http.get('/api/globals').set(bearer(b.token))).body.values).toEqual([]);
    expect((await ctx.http.get('/api/settings').set(bearer(b.token))).body.general.autoSaveToCollection).toBeUndefined();
    // A is untouched
    expect((await ctx.http.get(`/api/collections/${id}`).set(bearer(a.token))).status).toBe(200);
    // B's export does not contain A's data
    const zip = unzipSync(binary(await pb(ctx.http.get('/api/account/export').set(bearer(b.token)))));
    expect(Object.keys(zip).filter((n) => n.startsWith('collections/'))).toEqual([]);
    expect(Object.values(zip).map(strFromU8).join('')).not.toContain('Secret A');
  });
  it('path traversal attempts through ids are rejected', async () => {
    const ctx = await makeApp({ env: LOCAL });
    const a = await signUp(ctx);
    for (const bad of ['..%2F..%2F_system%2Fusers-index', '%2e%2e', 'a%2Fb']) {
      const r = await ctx.http.get(`/api/collections/${bad}`).set(bearer(a.token));
      expect([400, 404]).toContain(r.status);
    }
    expect(readFileSync(path.join(ctx.dir, '_system/users-index.json'), 'utf8')).toContain('emails');
  });
  it('workspace sessions are per user', async () => {
    const ctx = await makeApp();
    const a = await signUp(ctx);
    const b = await signUp(ctx);
    const snap = { version: 1, savedAt: 1, revision: 0, activeUid: 'x', tabs: [{ uid: 'x', name: 'n', method: 'GET', url: 'http://secret-a', params: [], headers: [], auth: {}, body: {}, timeoutMs: 1, dirty: false, corsOrigin: '' }], environmentId: null, collapsed: [], autoSaveToCollection: false };
    expect((await ctx.http.put('/api/workspace').set(bearer(a.token)).send({ snapshot: snap, baseRevision: 0 })).status).toBe(200);
    expect((await ctx.http.get('/api/workspace').set(bearer(b.token))).body.snapshot).toBeNull();
    expect((await ctx.http.get('/api/workspace').set(bearer(a.token))).body.snapshot.tabs[0].url).toBe('http://secret-a');
  });
});

describe('register -> login -> create collection -> export -> import', () => {
  it('round-trips through the zip with every strategy', async () => {
    const ctx = await makeApp();
    const a = await signUp(ctx);
    const c1 = (await ctx.http.post('/api/collections').set(bearer(a.token)).send({ name: 'Billing API' })).body;
    await ctx.http.put(`/api/collections/${c1.info._postman_id}`).set(bearer(a.token)).send({ ...col('Billing API'), item: [{ name: 'Pay', request: { method: 'POST', url: 'http://x/pay' } }] });
    await ctx.http.post('/api/environments').set(bearer(a.token)).send({ name: 'Staging', values: [{ key: 'host', value: 'h' }] });
    await ctx.http.put('/api/globals').set(bearer(a.token)).send({ values: [{ key: 'g', value: '1' }] });

    const exp = await pb(ctx.http.get('/api/account/export').set(bearer(a.token)));
    expect(exp.status).toBe(200);
    expect(exp.headers['content-type']).toMatch(/zip/);
    expect(exp.headers['content-disposition']).not.toMatch(/@|ada/i);
    const zip = unzipSync(binary(exp));
    const names = Object.keys(zip).sort();
    expect(names).toContain('manifest.json');
    expect(names).toContain('profile.json');
    expect(names).toContain('preferences.json');
    expect(names).toContain('globals.json');
    expect(names.some((n) => /^collections\/billing-api--.+\.json$/.test(n))).toBe(true);
    expect(names.some((n) => /^environments\/staging--.+\.json$/.test(n))).toBe(true);
    expect(names).not.toContain('auth.json');
    expect(names.some((n) => /auth|workspace|logs|backups/.test(n))).toBe(false);
    const manifest = JSON.parse(strFromU8(zip['manifest.json']));
    expect(manifest).toMatchObject({ format: 'molebila-user-export', schemaVersion: 1 });
    expect(manifest.appVersion).toBeTruthy();
    expect(new Date(manifest.exportedAt).toString()).not.toBe('Invalid Date');
    for (const f of manifest.files) expect(createHash('sha256').update(zip[f.path]).digest('hex')).toBe(f.sha256);
    expect(manifest.files.map((f: any) => f.path).sort()).toEqual(names.filter((n) => n !== 'manifest.json'));

    const imp = (token: string, strategy: string, body: Uint8Array = binary(exp)) => ctx.http.post(`/api/account/import?strategy=${strategy}`).set(bearer(token)).set('Content-Type', 'application/zip').send(Buffer.from(body));

    // Into a different user: everything is added with the same ids.
    const b = await signUp(ctx);
    const r1 = await imp(b.token, 'skip');
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ strategy: 'skip', collections: { added: 1, replaced: 0, skipped: 0 }, environments: { added: 1 }, globals: 'added' });
    const listB = (await ctx.http.get('/api/collections').set(bearer(b.token))).body.collections;
    expect(listB.map((c: any) => c.info._postman_id)).toEqual([c1.info._postman_id]);
    expect(listB[0].item[0].name).toBe('Pay');
    // The importer keeps their own identity.
    expect((await ctx.http.get('/api/auth/me').set(bearer(b.token))).body.user.email).toBe(b.email.toLowerCase());

    // skip again: nothing changes
    expect((await imp(b.token, 'skip')).body).toMatchObject({ collections: { added: 0, skipped: 1 }, environments: { skipped: 1 } });
    // modify B's copy, then skip keeps it and overwrite replaces it
    await ctx.http.put(`/api/collections/${c1.info._postman_id}`).set(bearer(b.token)).send({ ...col('Edited'), });
    await imp(b.token, 'skip');
    expect((await ctx.http.get(`/api/collections/${c1.info._postman_id}`).set(bearer(b.token))).body.info.name).toBe('Edited');
    expect((await imp(b.token, 'overwrite')).body).toMatchObject({ collections: { replaced: 1 }, preferences: 'replaced' });
    expect((await ctx.http.get(`/api/collections/${c1.info._postman_id}`).set(bearer(b.token))).body.info.name).toBe('Billing API');
    // duplicate: new ids, nothing replaced
    const dup = await imp(b.token, 'duplicate');
    expect(dup.body).toMatchObject({ collections: { added: 1, replaced: 0 }, environments: { added: 1 } });
    const all = (await ctx.http.get('/api/collections').set(bearer(b.token))).body.collections;
    expect(all).toHaveLength(2);
    expect(new Set(all.map((c: any) => c.info._postman_id)).size).toBe(2);
    expect((await ctx.http.get('/api/environments').set(bearer(b.token))).body.environments).toHaveLength(2);
    // user A is unaffected by B's imports
    expect((await ctx.http.get('/api/collections').set(bearer(a.token))).body.collections).toHaveLength(1);
  });

  it('single collection export and import as standalone JSON', async () => {
    const ctx = await makeApp({ env: LOCAL });
    const a = await signUp(ctx);
    const b = await signUp(ctx);
    const c = (await ctx.http.post('/api/collections').set(bearer(a.token)).send({ name: 'Solo' })).body;
    const exp = await ctx.http.get(`/api/collections/${c.info._postman_id}/export`).set(bearer(a.token));
    expect(exp.status).toBe(200);
    const imp = await ctx.http.post('/api/collections/import').set(bearer(b.token)).send({ data: exp.text });
    expect(imp.status).toBe(201);
    expect(imp.body.info.name).toBe('Solo');
    expect(readdirSync(path.join(ctx.dir, 'users', readdirSync(path.join(ctx.dir, 'users')).find((u) => existsSync(path.join(ctx.dir, 'users', u, 'collections', `solo--${imp.body.info._postman_id}.json`)))!, 'collections'))).toHaveLength(1);
  });

  it('rejects oversized collections (413) without writing', async () => {
    const ctx = await makeApp({ env: { MAX_COLLECTION_BYTES: '2048' } });
    const a = await signUp(ctx);
    const c = (await ctx.http.post('/api/collections').set(bearer(a.token)).send({ name: 'Small' })).body;
    const big = { ...col('Small'), item: Array.from({ length: 200 }, (_, i) => ({ name: `r${i}`, request: { method: 'GET', url: 'http://example.com/' + 'x'.repeat(50) } })) };
    const r = await ctx.http.put(`/api/collections/${c.info._postman_id}`).set(bearer(a.token)).send(big);
    expect(r.status).toBe(413);
    expect((await ctx.http.get(`/api/collections/${c.info._postman_id}`).set(bearer(a.token))).body.item).toEqual([]);
  });
});

describe('import validation is all-or-nothing', () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  function build(entries: Record<string, string>, over: Record<string, unknown> = {}, manifestFiles?: { path: string; sha256: string }[]) {
    const files = manifestFiles ?? Object.entries(entries).map(([p, t]) => ({ path: p, bytes: t.length, sha256: sha(t) }));
    const manifest = { format: 'molebila-user-export', appVersion: '1', schemaVersion: 1, exportedAt: new Date().toISOString(), files, ...over };
    const z: Record<string, Uint8Array> = { 'manifest.json': strToU8(JSON.stringify(manifest)) };
    for (const [p, t] of Object.entries(entries)) z[p] = strToU8(t);
    return Buffer.from(zipSync(z));
  }
  const goodCol = (id = 'c1') => JSON.stringify({ schemaVersion: 1, id, collection: { ...col('Good'), info: { ...col('Good').info, _postman_id: id } } });
  const send = (ctx: any, token: string, body: Buffer, q = 'skip') => ctx.http.post(`/api/account/import?strategy=${q}`).set(bearer(token)).set('Content-Type', 'application/zip').send(body);

  it('writes nothing when any file is invalid, tampered, unexpected, or from a newer schema', async () => {
    const ctx = await makeApp();
    const u = await signUp(ctx);
    const cases: [string, Buffer, number][] = [
      ['not a zip', Buffer.from('hello'), 400],
      ['no manifest', Buffer.from(zipSync({ 'profile.json': strToU8('{}') })), 400],
      ['bad checksum', build({ 'collections/good--c1.json': goodCol() }, {}, [{ path: 'collections/good--c1.json', sha256: 'a'.repeat(64) }]), 400],
      ['unlisted file', build({ 'collections/good--c1.json': goodCol() }, {}, []), 400],
      ['newer manifest schema', build({ 'collections/good--c1.json': goodCol() }, { schemaVersion: 2 }), 400],
      ['newer file schema', build({ 'collections/good--c1.json': JSON.stringify({ schemaVersion: 9, id: 'c1', collection: {} }) }), 422 as number],
      ['wrong format', build({ 'collections/good--c1.json': goodCol() }, { format: 'other' }), 400],
      ['zip slip name', build({ 'collections/../../evil--c1.json': goodCol() }), 400],
      ['absolute name', build({ '/etc/evil.json': '{}' }), 400],
      ['unknown top-level file', build({ 'auth.json': '{}' }), 400],
      ['id/filename mismatch', build({ 'collections/good--c1.json': goodCol('c2') }), 400],
      ['invalid postman doc', build({ 'collections/good--c1.json': JSON.stringify({ schemaVersion: 1, id: 'c1', collection: { nope: 1 } }) }), 400],
      ['one bad among good', build({ 'collections/good--c1.json': goodCol('c1'), 'collections/bad--c2.json': '{broken' }), 400],
    ];
    for (const [name, body, expected] of cases) {
      const r = await send(ctx, u.token, body);
      expect(r.status, name).toBeGreaterThanOrEqual(400);
      if (name !== 'newer file schema') expect(r.status, name).toBe(expected);
      expect((await ctx.http.get('/api/collections').set(bearer(u.token))).body.collections, name).toEqual([]);
    }
    expect(existsSync(path.join(ctx.dir, 'evil--c1.json'))).toBe(false);
  });
  it('rejects unknown strategies, empty bodies and oversized uploads', async () => {
    const ctx = await makeApp({ env: { MAX_IMPORT_BYTES: '4096' } });
    const u = await signUp(ctx);
    expect((await send(ctx, u.token, build({ 'collections/good--c1.json': goodCol() }), 'merge')).status).toBe(400);
    expect((await send(ctx, u.token, Buffer.alloc(0))).status).toBe(400);
    expect((await send(ctx, u.token, Buffer.alloc(5000, 1))).status).toBe(413);
  });
  it('rejects a zip bomb by declared uncompressed size', async () => {
    const ctx = await makeApp({ env: { MAX_IMPORT_BYTES: '65536' } });
    const u = await signUp(ctx);
    const bomb = Buffer.from(zipSync({ 'manifest.json': new Uint8Array(5_000_000) }));
    expect(bomb.length).toBeLessThan(65536);
    expect((await send(ctx, u.token, bomb)).status).toBe(413);
  });
  it('accepts a valid hand-built archive', async () => {
    const ctx = await makeApp();
    const u = await signUp(ctx);
    const r = await send(ctx, u.token, build({ 'collections/good--c1.json': goodCol() }));
    expect(r.status).toBe(200);
    expect((await ctx.http.get('/api/collections/c1').set(bearer(u.token))).body.info.name).toBe('Good');
  });
});

describe('existing single-user app is unchanged without auth', () => {
  it('createApp still serves /api/collections without a session', async () => {
    const { createApp } = await import('../server/app.js');
    const { tmpDataDir } = await import('./accountsHelper.js');
    const request = (await import('supertest')).default;
    const { app } = createApp({ dataDir: path.join(tmpDataDir(), 'collections'), staticDir: '/nonexistent' });
    expect((await request(app).get('/api/collections')).status).toBe(200);
  });
});
