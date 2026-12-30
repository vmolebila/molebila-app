import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { postgresDriver, withSslHint } from '../server/litedba/drivers/postgresDriver.js';
import type { DbConnection } from '../shared/litedba.js';
/**
 * A fake PostgreSQL port. It answers the SSL request with "N" (no SSL) and then rejects the plain
 * startup like a server whose pg_hba.conf only has "hostssl" lines would.
 */
function fakeServer(opts: { ssl: boolean }) {
  const seen = { sslRequests: 0, startups: 0, connections: 0 };
  const err = (msg: string) => {
    const fields = Buffer.concat([Buffer.from(`SFATAL\0C28000\0M${msg}\0\0`)]);
    const head = Buffer.alloc(5);
    head.write('E', 0);
    head.writeInt32BE(fields.length + 4, 1);
    return Buffer.concat([head, fields]);
  };
  const server = net.createServer((sock) => {
    seen.connections++;
    sock.once('data', (buf) => {
      const code = buf.length >= 8 ? buf.readInt32BE(4) : 0;
      if (code === 80877103) {
        seen.sslRequests++;
        sock.end('N'); // this server has no SSL
      } else {
        seen.startups++;
        sock.end(err('no pg_hba.conf entry for host "10.0.0.9", user "u", database "d", no encryption'));
      }
    });
    sock.on('error', () => {});
  });
  void opts;
  return new Promise<{ port: number; seen: typeof seen; close: () => Promise<void> }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as net.AddressInfo).port, seen, close: () => new Promise<void>((r) => server.close(() => r())) })),
  );
}
const conn = (port: number, ssl?: DbConnection['ssl']): DbConnection =>
  ({ id: 'c', name: 'c', driver: 'postgresql', envType: 'dev', host: '127.0.0.1', port, database: 'd', username: 'u', ...(ssl ? { ssl } : {}) }) as DbConnection;
let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
describe('PostgreSQL SSL modes', () => {
  it('"disable" sends no SSL request, and the pg_hba "no encryption" error comes with a hint', async () => {
    const s = await fakeServer({ ssl: false });
    closers.push(s.close);
    const r = await postgresDriver.testConnection(conn(s.port, { mode: 'disable' }), {});
    expect(r.ok).toBe(false);
    expect(s.seen).toMatchObject({ sslRequests: 0, startups: 1 });
    expect(r.error).toMatch(/no encryption/);
    expect(r.error).toMatch(/SSL Mode to "Prefer" or "Require"/);
  });
  it('"prefer" (and no setting at all) asks for SSL first and falls back to a plain connection when the server has none', async () => {
    for (const ssl of [{ mode: 'prefer' as const }, undefined]) {
      const s = await fakeServer({ ssl: false });
      closers.push(s.close);
      const r = await postgresDriver.testConnection(conn(s.port, ssl), {});
      expect(s.seen).toMatchObject({ sslRequests: 1, startups: 1 });
      expect(r.ok).toBe(false); // the fake server then rejects the plain login, which is fine here
      expect(r.error).not.toMatch(/SSL Mode to/); // the hint is only for "disable"
    }
  });
  it('"require" asks for SSL and does not fall back', async () => {
    const s = await fakeServer({ ssl: false });
    closers.push(s.close);
    const r = await postgresDriver.testConnection(conn(s.port, { mode: 'require' }), {});
    expect(s.seen).toMatchObject({ sslRequests: 1, startups: 0 });
    expect(r.error).toMatch(/does not support SSL/i);
  });
  it('the hint is added only for mode "disable" and only for the pg_hba "no encryption" error', () => {
    const m = 'no pg_hba.conf entry for host "1.2.3.4", user "u", database "d", no encryption';
    expect(withSslHint(m, 'disable')).toContain('Prefer');
    expect(withSslHint(m, 'prefer')).toBe(m);
    expect(withSslHint('password authentication failed', 'disable')).toBe('password authentication failed');
  });
});
