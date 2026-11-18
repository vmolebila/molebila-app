import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createMultiUserApp } from '../server/multiUser.js';
import { loadConfig } from '../server/config.js';
import type { OtpMessage, OtpSender } from '../server/auth/sender.js';
import type { Rule } from '../server/auth/rateLimit.js';

export class CaptureSender implements OtpSender {
  readonly name = 'capture';
  sent: OtpMessage[] = [];
  async send(m: OtpMessage) {
    this.sent.push(m);
  }
  lastCode(email: string): string {
    const m = [...this.sent].reverse().find((x) => x.email === email.trim().toLowerCase());
    if (!m) throw new Error('no code sent');
    return m.code;
  }
}

export const tmpDataDir = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'mb-acc-')), 'data');

export const BIG: Record<string, Rule> = {
  register: { max: 1e6, windowMs: 1000 },
  'login-ip': { max: 1e6, windowMs: 1000 },
  'login-email': { max: 1e6, windowMs: 1000 },
  verify: { max: 1e6, windowMs: 1000 },
};

export async function makeApp(over: { rules?: Record<string, Rule>; env?: Record<string, string>; clock?: { t: number } } = {}) {
  const dir = tmpDataDir();
  const sender = new CaptureSender();
  const config = loadConfig({ DATA_DIR: dir, ...over.env }, process.cwd());
  const clock = over.clock;
  const built = await createMultiUserApp({ config, sender, secret: 'x'.repeat(40), rules: over.rules ?? BIG, staticDir: '/nonexistent', now: clock ? () => clock.t : undefined });
  return { ...built, dir, sender, config, http: request(built.app) };
}
export type Ctx = Awaited<ReturnType<typeof makeApp>>;

let n = 0;
export const person = (over: Record<string, string> = {}) => ({
  name: 'Ada Lovelace',
  email: `ada${++n}@example.com`,
  phoneNo: '+628123456789',
  expertise: 'Math',
  ...over,
});

/** Register + request code + verify. Returns the bearer token. */
export async function signUp(ctx: Ctx, p = person()) {
  const reg = await ctx.http.post('/api/auth/register').send(p);
  if (reg.status !== 202) throw new Error(`register failed ${reg.status} ${JSON.stringify(reg.body)}`);
  return { ...p, token: await signIn(ctx, p.email) };
}
export async function signIn(ctx: Ctx, email: string): Promise<string> {
  await ctx.http.post('/api/auth/login/request').send({ email });
  await ctx.service.idle();
  const res = await ctx.http.post('/api/auth/login/verify').send({ email, code: ctx.sender.lastCode(email) });
  if (res.status !== 200) throw new Error(`verify failed ${res.status}`);
  return res.body.token as string;
}
export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
