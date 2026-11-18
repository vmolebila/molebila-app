import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TokenClaims {
  sub: string;
  /** issued at, epoch ms */
  iat: number;
  /** expires at, epoch ms */
  exp: number;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const sign = (secret: string, data: string) => createHmac('sha256', secret).update(`session.v1.${data}`).digest();

export function createToken(secret: string, userId: string, ttlMs: number, now = Date.now()): string {
  const body = b64(JSON.stringify({ sub: userId, iat: now, exp: now + ttlMs } satisfies TokenClaims));
  return `${body}.${b64(sign(secret, body))}`;
}

export function verifyToken(secret: string, token: unknown, now = Date.now()): TokenClaims | null {
  if (typeof token !== 'string' || token.length > 1024) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  const expected = sign(secret, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenClaims;
    if (typeof c.sub !== 'string' || !Number.isFinite(c.iat) || !Number.isFinite(c.exp) || c.exp <= now) return null;
    return c;
  } catch {
    return null;
  }
}
