import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { HttpError } from '../fsutil.js';
import type { RateLimiter } from './rateLimit.js';
import type { AuthService } from './service.js';

export const COOKIE_NAME = 'molebila_session';
export const GENERIC_REQUEST = { message: 'If the email is registered, a sign-in code has been sent.' };
export const GENERIC_REGISTER = { message: 'Registration received. Request a sign-in code with your email to continue.' };
export const GENERIC_VERIFY_ERROR = 'Invalid or expired code.';

export interface AuthRouterOptions {
  service: AuthService;
  limiter: RateLimiter;
  sessionTtlMs: number;
  cookieSecure: boolean;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export function tokenFrom(req: Request): string | undefined {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
  return readCookie(req.headers.cookie, COOKIE_NAME);
}

/** Sets `res.locals.userId` from the verified token. Nothing else may supply a user id. */
export function requireAuth(service: AuthService): RequestHandler {
  return (req, res, next) => {
    service
      .authenticate(tokenFrom(req))
      .then((userId) => {
        if (!userId) {
          res.status(401).json({ error: 'Sign in required.', code: 'AUTH_REQUIRED' });
          return;
        }
        res.locals.userId = userId;
        next();
      })
      .catch(next);
  };
}

const limited = (res: Response, retryAfterSec: number) => {
  res.setHeader('Retry-After', String(retryAfterSec));
  res.status(429).json({ error: 'Too many attempts. Try again later.' });
};

const wrap =
  (fn: (req: Request, res: Response) => Promise<void> | void) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch((e) => {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message });
      else next(e);
    });
  };

/** Public routes: register, login/request, login/verify. Mounted before `requireAuth`. */
export function publicAuthRouter(o: AuthRouterOptions): Router {
  const r = Router();
  const ip = (req: Request) => req.ip ?? 'unknown';
  const guard = (res: Response, ...checks: [string, string][]): boolean => {
    for (const [rule, key] of checks) {
      const out = o.limiter.hit(rule, key);
      if (!out.allowed) {
        limited(res, out.retryAfterSec);
        return false;
      }
    }
    return true;
  };

  r.post('/register', wrap(async (req, res) => {
    if (!guard(res, ['register', ip(req)])) return;
    await o.service.register(req.body);
    res.status(202).json(GENERIC_REGISTER);
  }));

  r.post('/login/request', wrap(async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    // The per-email limit applies to unknown emails too, so a 429 reveals nothing.
    if (!guard(res, ['login-ip', ip(req)], ['login-email', email || '-'])) return;
    o.service.requestLoginInBackground(email);
    res.status(202).json(GENERIC_REQUEST);
  }));

  r.post('/login/verify', wrap(async (req, res) => {
    if (!guard(res, ['verify', ip(req)])) return;
    const token = await o.service.verifyLogin(req.body?.email, req.body?.code);
    if (!token) {
      res.status(401).json({ error: GENERIC_VERIFY_ERROR });
      return;
    }
    const attrs = ['HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${Math.floor(o.sessionTtlMs / 1000)}`];
    if (o.cookieSecure) attrs.push('Secure');
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; ${attrs.join('; ')}`);
    res.json({ token, expiresInSec: Math.floor(o.sessionTtlMs / 1000) });
  }));
  return r;
}

/** Routes for signed-in users. */
export function sessionRouter(o: AuthRouterOptions): Router {
  const r = Router();
  r.get('/me', wrap(async (_req, res) => void res.json({ authEnabled: true, user: await o.service.me(res.locals.userId) })));
  r.post('/logout', wrap(async (_req, res) => {
    await o.service.logout(res.locals.userId);
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${o.cookieSecure ? '; Secure' : ''}`);
    res.status(204).end();
  }));
  return r;
}
