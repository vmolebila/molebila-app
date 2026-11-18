// Multi-user app for the accounts e2e: fresh data folder, dev sign-in codes are also appended to a log file the spec reads.
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const root = path.resolve('.tmp-e2e-accounts');
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const log = path.join(root, 'otp.log');
writeFileSync(log, '');
const orig = console.log;
console.log = (...a) => {
  const line = a.join(' ');
  if (line.includes('DEV sign-in code')) appendFileSync(log, `${line}\n`);
  orig(...a);
};
process.env.DATA_DIR = path.join(root, 'data');
process.env.PORT = '3927';
process.env.AUTH_MODE = 'multi';
process.env.OTP_SENDER = 'console';
// Many UI registrations per run; rate limits are covered by tests/accounts-api.test.ts.
process.env.RATE_LIMIT_ENABLED = 'false';
delete process.env.NODE_ENV;
await import('../dist-server/server/index.js');
