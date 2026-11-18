import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../fsutil.js';
import { defaults as defaultSettings } from '../settings.js';
import type { StorageProvider } from '../storage/types.js';
import type { OtpSender } from './sender.js';
import { createToken, verifyToken } from './tokens.js';
import { normalizeEmailInput, validateRegistration } from './validation.js';

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;

export interface AuthServiceOptions {
  storage: StorageProvider;
  sender: OtpSender;
  secret: string;
  sessionTtlMs: number;
  phoneRegex?: RegExp;
  now?: () => number;
  log?: (msg: string) => void;
}

export class AuthService {
  private now: () => number;
  private log: (msg: string) => void;
  private pending = new Set<Promise<unknown>>();
  constructor(private o: AuthServiceOptions) {
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((m) => console.warn(m));
  }

  private hashCode(userId: string, code: string): string {
    return createHmac('sha256', this.o.secret).update(`otp.v1.${userId}.${code}`).digest('hex');
  }

  /** Creates the user unless the email is taken. Callers answer identically either way (no enumeration). */
  async register(input: unknown): Promise<void> {
    const data = validateRegistration(input, { phoneRegex: this.o.phoneRegex });
    const user = await this.o.storage.users.create(data);
    if (user) await this.o.storage.preferences.put(user.id, defaultSettings() as unknown as Record<string, unknown>);
  }

  /** Issues and delivers a code when the email is registered. Does nothing for unknown emails. */
  async requestLogin(emailInput: unknown): Promise<void> {
    const email = normalizeEmailInput(emailInput);
    const userId = email ? await this.o.storage.users.findIdByEmail(email) : null;
    if (!userId) return;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const t = this.now();
    await this.o.storage.auth.update(userId, (s) => {
      s.otp = { codeHash: this.hashCode(userId, code), createdAt: t, expiresAt: t + OTP_TTL_MS, attempts: 0, maxAttempts: OTP_MAX_ATTEMPTS };
    });
    await this.o.sender.send({ userId, email, code, expiresInMinutes: OTP_TTL_MS / 60_000 });
  }

  /** Fire-and-forget variant for the HTTP layer: response time does not depend on the email being known. */
  requestLoginInBackground(email: unknown): void {
    const p = this.requestLogin(email).catch((e) => this.log(`[molebila] sign-in code delivery failed: ${(e as Error).message}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  /** Resolves when all background deliveries finished (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  /** Returns a session token, or null for any failure (one generic outcome). */
  async verifyLogin(emailInput: unknown, codeInput: unknown): Promise<string | null> {
    const email = normalizeEmailInput(emailInput);
    const code = typeof codeInput === 'string' ? codeInput.trim() : '';
    const userId = email ? await this.o.storage.users.findIdByEmail(email) : null;
    if (!userId || !/^\d{6}$/.test(code)) return null;
    const t = this.now();
    const ok = await this.o.storage.auth.update(userId, (s) => {
      const otp = s.otp;
      if (!otp) return false;
      if (t >= otp.expiresAt || otp.attempts >= otp.maxAttempts) {
        s.otp = null;
        return false;
      }
      const a = Buffer.from(this.hashCode(userId, code));
      const b = Buffer.from(otp.codeHash);
      if (a.length === b.length && timingSafeEqual(a, b)) {
        s.otp = null; // single use
        s.lastLoginAt = new Date(t).toISOString();
        return true;
      }
      otp.attempts += 1;
      if (otp.attempts >= otp.maxAttempts) s.otp = null;
      return false;
    });
    return ok ? createToken(this.o.secret, userId, this.o.sessionTtlMs, t) : null;
  }

  /** Resolves a token to a userId, or null. This is the only source of `userId` for requests. */
  async authenticate(token: unknown): Promise<string | null> {
    const claims = verifyToken(this.o.secret, token, this.now());
    if (!claims) return null;
    const userId = claims.sub;
    try {
      const [profile, auth] = await Promise.all([this.o.storage.users.get(userId), this.o.storage.auth.get(userId)]);
      if (!profile || claims.iat <= auth.sessionsValidAfter) return null;
    } catch {
      return null;
    }
    return userId;
  }

  async logout(userId: string): Promise<void> {
    await this.o.storage.auth.update(userId, (s) => {
      s.sessionsValidAfter = this.now();
    });
  }

  async me(userId: string) {
    const p = await this.o.storage.users.get(userId);
    if (!p) throw new HttpError(401, 'Not signed in.');
    return { name: p.name, email: p.email, phoneNo: p.phoneNo, expertise: p.expertise, createdAt: p.createdAt };
  }
}
