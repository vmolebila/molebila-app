import path from 'node:path';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

export interface AppConfig {
  authMode: 'multi' | 'off';
  nodeEnv: string;
  production: boolean;
  host: string;
  port: number;
  dataDir: string;
  storageProvider: string;
  authSecret?: string;
  sessionTtlHours: number;
  otpSender: 'console' | 'smtp';
  smtp?: SmtpConfig;
  phoneRegex?: RegExp;
  maxCollectionBytes: number;
  maxImportBytes: number;
  allowedHosts: string[];
  trustProxy: boolean;
  cookieSecure: boolean;
  rateLimitEnabled: boolean;
}

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, def: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  return n;
}
const bool = (env: Env, name: string, def: boolean) => (env[name] === undefined || env[name] === '' ? def : /^(1|true|yes|on)$/i.test(env[name]!));

/** Reads configuration from environment variables only. Never hardcodes a relative path. */
export function loadConfig(env: Env = process.env, cwd = process.cwd()): AppConfig {
  const nodeEnv = env.NODE_ENV || 'development';
  const production = nodeEnv === 'production';
  const authMode = (env.AUTH_MODE || 'multi') as AppConfig['authMode'];
  if (authMode !== 'multi' && authMode !== 'off') throw new Error('AUTH_MODE must be "multi" or "off".');
  const otpSender = (env.OTP_SENDER || 'console') as AppConfig['otpSender'];
  if (otpSender !== 'console' && otpSender !== 'smtp') throw new Error('OTP_SENDER must be "console" or "smtp".');

  let smtp: SmtpConfig | undefined;
  if (otpSender === 'smtp') {
    const missing = ['SMTP_HOST', 'SMTP_FROM'].filter((k) => !env[k]);
    if (missing.length) throw new Error(`OTP_SENDER=smtp requires ${missing.join(', ')}.`);
    const port = int(env, 'SMTP_PORT', env.SMTP_SECURE && /^(1|true|yes|on)$/i.test(env.SMTP_SECURE) ? 465 : 587, 1, 65535);
    smtp = { host: env.SMTP_HOST!, port, secure: bool(env, 'SMTP_SECURE', port === 465), user: env.SMTP_USER || undefined, pass: env.SMTP_PASS || undefined, from: env.SMTP_FROM! };
  }

  let phoneRegex: RegExp | undefined;
  if (env.PHONE_REGEX) {
    try {
      phoneRegex = new RegExp(env.PHONE_REGEX);
    } catch {
      throw new Error('PHONE_REGEX is not a valid regular expression.');
    }
  }

  const secret = env.AUTH_SECRET || undefined;
  if (secret && secret.length < 32) throw new Error('AUTH_SECRET must be at least 32 characters.');

  return {
    authMode,
    nodeEnv,
    production,
    host: env.HOST || '127.0.0.1',
    port: int(env, 'PORT', 3000, 0, 65535),
    // Multi-user: DATA_DIR is the data root. DATA_ROOT is accepted for backward compatibility.
    dataDir: path.resolve(cwd, env.DATA_DIR || env.DATA_ROOT || 'data'),
    storageProvider: env.STORAGE_PROVIDER || 'sqlite',
    authSecret: secret,
    sessionTtlHours: int(env, 'SESSION_TTL_HOURS', 168, 1, 24 * 90),
    otpSender,
    smtp,
    phoneRegex,
    maxCollectionBytes: int(env, 'MAX_COLLECTION_BYTES', 5 * 1024 * 1024, 1024, 100 * 1024 * 1024),
    maxImportBytes: int(env, 'MAX_IMPORT_BYTES', 20 * 1024 * 1024, 1024, 200 * 1024 * 1024),
    allowedHosts: (env.ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    trustProxy: bool(env, 'TRUST_PROXY', false),
    cookieSecure: bool(env, 'COOKIE_SECURE', production),
    rateLimitEnabled: bool(env, 'RATE_LIMIT_ENABLED', true),
  };
}
