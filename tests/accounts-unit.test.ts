import { describe, expect, it } from 'vitest';
import { validateRegistration, isValidEmail, isValidPhone } from '../server/auth/validation.js';
import { createToken, verifyToken } from '../server/auth/tokens.js';
import { RateLimiter } from '../server/auth/rateLimit.js';
import { ConsoleOtpSender } from '../server/auth/sender.js';
import { assertDocId, assertUserId, docFileName, newUserId, parseDocFileName, resolveInside, slugify } from '../server/storage/ids.js';
import { migrateDoc } from '../server/storage/migrations.js';
import { loadConfig } from '../server/config.js';
import { KeyedMutex } from '../server/storage/lock.js';
import { createStorageProvider } from '../server/storage/index.js';

const ok = { name: ' Ada ', email: ' ADA@Example.COM ', phoneNo: '+628123456789', expertise: 'Math' };

describe('registration validation', () => {
  it('normalizes and accepts the four fields; ignores extras', () => {
    expect(validateRegistration({ ...ok, userId: 'usr_x', admin: true })).toEqual({ name: 'Ada', email: 'ada@example.com', phoneNo: '+628123456789', expertise: 'Math' });
  });
  it.each([
    ['name', { name: '  ' }],
    ['expertise', { expertise: '' }],
    ['email', { email: 'nope' }],
    ['email', { email: 'a@b' }],
    ['email', { email: 'a..b@example.com' }],
    ['phoneNo', { phoneNo: '0812345' }],
    ['phoneNo', { phoneNo: '+0123456789' }],
    ['name', { name: 'x'.repeat(201) }],
    ['name', { name: 'bad\u0000name' }],
  ])('rejects bad %s', (field, patch) => {
    expect(() => validateRegistration({ ...ok, ...patch })).toThrow(new RegExp(field));
  });
  it('rejects non-string fields and non-objects', () => {
    expect(() => validateRegistration({ ...ok, name: 5 })).toThrow();
    expect(() => validateRegistration(null)).toThrow();
    expect(() => validateRegistration([])).toThrow();
  });
  it('uses PHONE_REGEX instead of E.164 when configured', () => {
    const re = /^08\d{8,11}$/;
    expect(validateRegistration({ ...ok, phoneNo: '0812345678' }, { phoneRegex: re }).phoneNo).toBe('0812345678');
    expect(() => validateRegistration(ok, { phoneRegex: re })).toThrow(/phoneNo/);
    expect(isValidPhone('+14155552671')).toBe(true);
    expect(isValidEmail('a@b.co')).toBe(true);
  });
});

describe('ids, slugs and paths', () => {
  it('user ids are usr_ + 20 hex and never contain email', () => {
    const id = newUserId();
    expect(id).toMatch(/^usr_[a-f0-9]{20}$/);
    expect(() => assertUserId('../etc')).toThrow();
    expect(() => assertUserId('usr_ABC')).toThrow();
  });
  it('doc ids reject traversal', () => {
    for (const bad of ['', '..', 'a/b', 'a\\b', '../x', 'a b', 'x'.repeat(65), 'a.json']) expect(() => assertDocId(bad)).toThrow();
    expect(() => assertDocId('0b3c-ABC_1')).not.toThrow();
  });
  it('slugify gives a strict ascii slug', () => {
    expect(slugify('Café Ünï  API / v2!')).toBe('cafe-uni-api-v2');
    expect(slugify('')).toBe('untitled');
    expect(slugify('../../etc/passwd')).toBe('etc-passwd');
    expect(slugify('日本語')).toBe('untitled');
    expect(slugify('a'.repeat(100)).length).toBeLessThanOrEqual(48);
  });
  it('file names round-trip: id is authoritative', () => {
    expect(docFileName('my-col', 'abc-1')).toBe('my-col--abc-1.json');
    expect(parseDocFileName('my-col--abc-1.json')).toEqual({ slug: 'my-col', id: 'abc-1' });
    expect(parseDocFileName('x---abc.json')).toEqual({ slug: 'x', id: '-abc' });
    expect(parseDocFileName('abc.json')).toBeNull();
    expect(parseDocFileName('UP--abc.json')).toBeNull();
    expect(parseDocFileName('../x--abc.json')).toBeNull();
  });
  it('resolveInside refuses escapes', () => {
    expect(resolveInside('/data', 'users', 'usr_a')).toBe('/data/users/usr_a');
    expect(() => resolveInside('/data', '..', 'etc')).toThrow();
    expect(() => resolveInside('/data', 'users/../../x')).toThrow();
    expect(() => resolveInside('/data', '/etc/passwd')).toThrow();
  });
});

describe('schema migrations', () => {
  it('runs steps in order and refuses newer or missing versions', () => {
    const steps = {
      profile: {
        1: (d: any) => ({ ...d, schemaVersion: 2, a: 1 }),
        2: (d: any) => ({ ...d, schemaVersion: 3, b: d.a + 1 }),
      },
    };
    expect(migrateDoc('profile', { schemaVersion: 1 }, 3, steps)).toEqual({ schemaVersion: 3, a: 1, b: 2 });
    expect(() => migrateDoc('profile', { schemaVersion: 4 }, 3, steps)).toThrow(/newer/);
    expect(() => migrateDoc('profile', {}, 3, steps)).toThrow(/schemaVersion/);
    expect(() => migrateDoc('profile', [], 3, steps)).toThrow();
    expect(migrateDoc('collection', { schemaVersion: 1, x: 1 })).toEqual({ schemaVersion: 1, x: 1 });
  });
});

describe('tokens', () => {
  const secret = 's'.repeat(40);
  it('verifies, expires, and rejects tampering', () => {
    const t = createToken(secret, 'usr_a', 1000, 5000);
    expect(verifyToken(secret, t, 5500)?.sub).toBe('usr_a');
    expect(verifyToken(secret, t, 6001)).toBeNull();
    expect(verifyToken('o'.repeat(40), t, 5500)).toBeNull();
    const [b, s] = t.split('.');
    const forged = `${Buffer.from(JSON.stringify({ sub: 'usr_b', iat: 5000, exp: 99999 })).toString('base64url')}.${s}`;
    expect(verifyToken(secret, forged, 5500)).toBeNull();
    expect(verifyToken(secret, `${b}.`, 5500)).toBeNull();
    expect(verifyToken(secret, 'a.b.c', 5500)).toBeNull();
    expect(verifyToken(secret, undefined, 5500)).toBeNull();
  });
});

describe('rate limiter', () => {
  it('blocks after max within window and recovers', () => {
    let t = 0;
    const l = new RateLimiter({ r: { max: 2, windowMs: 1000 } }, true, () => t);
    expect(l.hit('r', 'k').allowed).toBe(true);
    expect(l.hit('r', 'k').allowed).toBe(true);
    const third = l.hit('r', 'k');
    expect(third).toMatchObject({ allowed: false });
    expect((third as any).retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(l.hit('r', 'other').allowed).toBe(true);
    t = 1001;
    expect(l.hit('r', 'k').allowed).toBe(true);
  });
  it('can be disabled', () => {
    const l = new RateLimiter({ r: { max: 0, windowMs: 1000 } }, false);
    expect(l.hit('r', 'k').allowed).toBe(true);
  });
});

describe('console OTP sender', () => {
  const msg = { userId: 'usr_a', email: 'a@b.co', code: '123456', expiresInMinutes: 10 };
  it('prints the code in development only, and never the email', async () => {
    const dev: string[] = [];
    const prod: string[] = [];
    await new ConsoleOtpSender(false, (l) => dev.push(l)).send(msg);
    await new ConsoleOtpSender(true, (l) => prod.push(l)).send(msg);
    expect(dev.join()).toContain('123456');
    expect(prod.join()).not.toContain('123456');
    expect(dev.join() + prod.join()).not.toContain('a@b.co');
  });
});

describe('config', () => {
  it('defaults, DATA_DIR, DATA_ROOT fallback and validation', () => {
    const c = loadConfig({}, '/app');
    expect(c).toMatchObject({ authMode: 'multi', storageProvider: 'sqlite', dataDir: '/app/data', otpSender: 'console', host: '127.0.0.1' });
    expect(loadConfig({ DATA_DIR: '/data' }, '/app').dataDir).toBe('/data');
    expect(loadConfig({ DATA_ROOT: 'x' }, '/app').dataDir).toBe('/app/x');
    expect(() => loadConfig({ AUTH_MODE: 'nope' })).toThrow();
    expect(() => loadConfig({ OTP_SENDER: 'smtp' })).toThrow(/SMTP_HOST/);
    expect(loadConfig({ OTP_SENDER: 'smtp', SMTP_HOST: 'h', SMTP_FROM: 'a@b.co' }).smtp).toMatchObject({ port: 587, secure: false });
    expect(() => loadConfig({ AUTH_SECRET: 'short' })).toThrow();
    expect(() => loadConfig({ PHONE_REGEX: '(' })).toThrow();
    expect(() => loadConfig({ PORT: 'x' })).toThrow();
  });
  it('unknown storage provider fails with the supported list', () => {
    expect(() => createStorageProvider({ provider: 's3', dataDir: '/x', maxDocBytes: 1 })).toThrow(/Supported: sqlite, local/);
  });
});

describe('KeyedMutex', () => {
  it('runs tasks of one key in order, even when one fails', async () => {
    const m = new KeyedMutex();
    const order: number[] = [];
    const a = m.run('k', async () => { await new Promise((r) => setTimeout(r, 20)); order.push(1); throw new Error('x'); });
    const b = m.run('k', async () => { order.push(2); });
    await expect(a).rejects.toThrow();
    await b;
    expect(order).toEqual([1, 2]);
  });
});
