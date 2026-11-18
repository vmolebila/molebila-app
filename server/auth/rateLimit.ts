import { createHash } from 'node:crypto';

export interface Rule {
  max: number;
  windowMs: number;
}
export type RateResult = { allowed: true } | { allowed: false; retryAfterSec: number };

/** In-memory fixed-window limiter. State is per process (see design.md for multi-instance notes). */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private rules: Record<string, Rule>,
    private enabled = true,
    private now: () => number = Date.now,
  ) {}

  hit(rule: string, key: string): RateResult {
    if (!this.enabled) return { allowed: true };
    const r = this.rules[rule];
    if (!r) throw new Error(`Unknown rate rule "${rule}".`);
    const t = this.now();
    if (this.hits.size > 10_000) this.sweep(t);
    // Keys can hold an email: store only a hash.
    const k = `${rule}:${createHash('sha256').update(key).digest('base64url').slice(0, 22)}`;
    let e = this.hits.get(k);
    if (!e || e.resetAt <= t) {
      e = { count: 0, resetAt: t + r.windowMs };
      this.hits.set(k, e);
    }
    e.count += 1;
    return e.count > r.max ? { allowed: false, retryAfterSec: Math.max(1, Math.ceil((e.resetAt - t) / 1000)) } : { allowed: true };
  }

  private sweep(t: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}

export const DEFAULT_RULES: Record<string, Rule> = {
  register: { max: 5, windowMs: 60 * 60_000 },
  'login-ip': { max: 10, windowMs: 10 * 60_000 },
  'login-email': { max: 3, windowMs: 10 * 60_000 },
  verify: { max: 30, windowMs: 10 * 60_000 },
};
