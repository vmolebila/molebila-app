import { randomBytes } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { makeLocalOnly, mountTail } from './app.js';
import { publicAuthRouter, requireAuth, sessionRouter } from './auth/router.js';
import { DEFAULT_RULES, RateLimiter, type Rule } from './auth/rateLimit.js';
import { ConsoleOtpSender, SmtpOtpSender, type OtpSender } from './auth/sender.js';
import { AuthService } from './auth/service.js';
import type { AppConfig } from './config.js';
import { HttpError } from './fsutil.js';
import { createStorageProvider } from './storage/index.js';
import type { StorageProvider } from './storage/types.js';
import { accountRouter } from './transfer.js';
import { ScopeCache } from './userScope.js';

export interface MultiUserOptions {
  config: AppConfig;
  /** Overrides, mainly for tests. */
  storage?: StorageProvider;
  sender?: OtpSender;
  secret?: string;
  rules?: Record<string, Rule>;
  staticDir?: string;
  now?: () => number;
}

export function makeSender(config: AppConfig): OtpSender {
  if (config.otpSender === 'smtp') return new SmtpOtpSender(config.smtp!);
  return new ConsoleOtpSender(config.production);
}

/** Multi-user app: public auth routes, then everything else behind a verified session. */
export async function createMultiUserApp(opts: MultiUserOptions) {
  const { config } = opts;
  const storage = opts.storage ?? createStorageProvider({ provider: config.storageProvider, dataDir: config.dataDir, maxDocBytes: config.maxCollectionBytes });
  await storage.init();

  let secret = opts.secret ?? config.authSecret;
  if (!secret) {
    secret = randomBytes(32).toString('hex');
    if (config.production) console.warn('[molebila] AUTH_SECRET is not set: a random secret is used, so sessions and pending codes reset on restart. Set AUTH_SECRET (32+ chars).');
  }
  const sessionTtlMs = config.sessionTtlHours * 3_600_000;
  const service = new AuthService({
    storage,
    sender: opts.sender ?? makeSender(config),
    secret,
    sessionTtlMs,
    phoneRegex: config.phoneRegex,
    now: opts.now,
  });
  const limiter = new RateLimiter(opts.rules ?? DEFAULT_RULES, config.rateLimitEnabled);
  const authOpts = { service, limiter, sessionTtlMs, cookieSecure: config.cookieSecure };
  const scopes = new ScopeCache(storage);
  const localOnly = makeLocalOnly(config.allowedHosts);
  const limits = { maxImportBytes: config.maxImportBytes, maxDocBytes: config.maxCollectionBytes };

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);
  app.get('/api/health', (_req, res) => void res.json({ ok: true, name: 'molebila' }));

  // Public: tiny JSON bodies only.
  app.use('/api/auth', localOnly, express.json({ limit: '16kb' }), publicAuthRouter(authOpts), requireAuth(service), sessionRouter(authOpts));

  // Everything below needs a session. `res.locals.userId` is the only source of the user.
  app.use('/api', localOnly, requireAuth(service));
  app.use('/api/account', accountRouter(storage, limits));
  app.use('/api/data', express.json({ limit: '70mb' }));
  app.use('/api', express.json({ limit: '25mb' }));
  app.use('/api', (req: Request, res: Response, next: NextFunction) => scopes.get(res.locals.userId).router(req, res, next));

  mountTail(app, opts.staticDir);
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[molebila] unhandled error', (err as Error)?.message);
    res.status(500).json({ error: 'Internal error.' });
  });
  return { app, storage, service, limiter };
}
