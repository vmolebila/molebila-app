import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { buildCurl } from '../shared/curl.js';
import { buildOutgoing, type OutgoingInput } from '../shared/outgoing.js';
import { buildVarMap, resolveRequest } from '../shared/resolver.js';
import { startMock, type Mock, type Recorded } from './mock.js';

/**
 * Contract: the bash command produced by shared/curl.ts, executed by the real curl binary,
 * makes the mock server receive the same method, path, query, headers and body as molebila's
 * own /api/proxy for the same request.
 */
const curlOk = spawnSync('curl', ['--version'], { encoding: 'utf8' }).status === 0;
const bashOk = existsSync('/bin/bash');
const SKIP_REASON = !curlOk ? 'curl binary not available' : !bashOk ? '/bin/bash not available' : '';

let mock: Mock;
const root = mkdtempSync(path.join(os.tmpdir(), 'mb-curl-'));
const { app } = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' });

beforeAll(async () => {
  mock = await startMock();
});
afterAll(async () => {
  await mock.close();
});

const COMPARE_ALWAYS = ['authorization', 'content-type'];

function formFields(r: Recorded): [string, string][] {
  return [...r.body.matchAll(/name="([^"]*)"\r\n\r\n([\s\S]*?)\r\n--/g)].map((m) => [m[1], m[2]]);
}

function normalize(r: Recorded, names: string[], mode: string) {
  const headers: Record<string, string | string[] | undefined> = {};
  for (const n of names) headers[n] = r.headers[n];
  if (mode === 'formdata') headers['content-type'] = String(r.headers['content-type'] ?? '').split(';')[0];
  const body = mode === 'urlencoded' ? [...new URLSearchParams(r.body)] : mode === 'formdata' ? formFields(r) : r.body;
  return { method: r.method, url: r.url, headers, body };
}

async function viaProxy(payload: object): Promise<Recorded> {
  const before = mock.requests.length;
  const res = await request(app).post('/api/proxy').send(payload);
  expect(res.body.ok).toBe(true);
  expect(mock.requests.length).toBe(before + 1);
  return mock.requests.at(-1)!;
}

/** Run the generated command in bash (async: the mock server lives in this process). */
async function viaCurl(command: string): Promise<Recorded> {
  const before = mock.requests.length;
  const r = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = spawn('/bin/bash', ['-c', `${command} --silent --show-error --output /dev/null`]);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    const t = setTimeout(() => child.kill(), 15000);
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, stderr });
    });
  });
  expect(r.stderr).toBe('');
  expect(r.code).toBe(0);
  expect(mock.requests.length).toBe(before + 1);
  return mock.requests.at(-1)!;
}

const cases = (base: string): [string, OutgoingInput][] => [
  ['GET special query + quoted header', { method: 'GET', url: `${base}/echo?q=a b&x=it's&u=é&amp=a%26b`, headers: [{ key: 'X-Quote', value: `say "it's"` }, { key: 'X-Off', value: 'no', enabled: false }] }],
  ['POST raw JSON with single quotes + unicode', { method: 'POST', url: `${base}/echo`, body: { mode: 'raw', rawType: 'json', raw: `{"msg":"it's ✓ $HOME \`x\`","n":1}` } }],
  ['PUT urlencoded', { method: 'PUT', url: `${base}/echo`, body: { mode: 'urlencoded', urlencoded: [{ key: 'a b', value: 'c&d=é' }, { key: 'x', value: "it's" }, { key: 'off', value: '1', enabled: false }] } }],
  ['PATCH form-data', { method: 'PATCH', url: `${base}/echo`, body: { mode: 'formdata', formdata: [{ key: 'f1', value: 'v1' }, { key: 'f2', value: 'say "hi";type=x' }, { key: 'f3', value: '@not-a-file' }] } }],
  ['DELETE bearer', { method: 'DELETE', url: `${base}/echo?id=7`, auth: { type: 'bearer', token: 'dummy-token-123' } }],
  ['GET basic', { method: 'GET', url: `${base}/echo`, auth: { type: 'basic', username: 'dummy-user', password: "p'ss:w0rd" } }],
  ['GET api key header', { method: 'GET', url: `${base}/echo`, auth: { type: 'apikey', key: 'X-Api-Key', value: 'dummy-key', in: 'header' } }],
  ['GET api key query', { method: 'GET', url: `${base}/echo?z=1`, auth: { type: 'apikey', key: 'api key', value: 'a&b c', in: 'query' } }],
  ['HEAD', { method: 'HEAD', url: `${base}/echo?h=1`, headers: [{ key: 'X-H', value: '1' }] }],
  ['OPTIONS custom header', { method: 'OPTIONS', url: `${base}/echo`, headers: [{ key: 'X-Custom', value: 'v' }] }],
  ['POST raw text with explicit content type', { method: 'POST', url: `${base}/echo`, headers: [{ key: 'Content-Type', value: 'text/csv' }], body: { mode: 'raw', rawType: 'text', raw: 'a,b\n1,2\n' } }],
];

describe.skipIf(!!SKIP_REASON)(`cURL contract vs /api/proxy${SKIP_REASON ? ` (skipped: ${SKIP_REASON})` : ''}`, () => {
  it('curl binary is used', () => {
    expect(curlOk).toBe(true);
  });

  for (const [name, input] of cases('BASE')) {
    it(name, async () => {
      const real = JSON.parse(JSON.stringify(input).split('BASE').join(mock.url)) as OutgoingInput;
      const proxied = await viaProxy(real);
      const command = buildCurl(buildOutgoing(real), { shell: 'bash', multiline: true });
      const curled = await viaCurl(command);
      const names = [...new Set([...COMPARE_ALWAYS, ...(real.headers ?? []).filter((h) => h.enabled !== false).map((h) => h.key.toLowerCase()), ...(real.auth?.type === 'apikey' && real.auth.in === 'header' ? [real.auth.key!.toLowerCase()] : [])])];
      const mode = real.body?.mode ?? 'none';
      expect(normalize(curled, names, mode)).toEqual(normalize(proxied, names, mode));
    });
  }

  it('resolved variables: environment-resolved request matches', async () => {
    const env = (
      await request(app)
        .post('/api/environments')
        .send({ name: 'C', values: [{ key: 'base', value: mock.url }, { key: 'tok', value: 'dummy-secret-123', type: 'secret' }, { key: 'path', value: 'echo' }] })
    ).body;
    const raw: OutgoingInput = { method: 'POST', url: '{{base}}/{{path}}?t={{tok}}', headers: [{ key: 'X-T', value: '{{tok}}' }], auth: { type: 'bearer', token: '{{tok}}' }, body: { mode: 'raw', rawType: 'json', raw: '{"t":"{{tok}}"}' } };
    const proxied = await viaProxy({ ...raw, environmentId: env.id });
    const map = buildVarMap({ environment: env.values });
    const curled = await viaCurl(buildCurl(buildOutgoing(resolveRequest(raw, map).request), { shell: 'bash' }));
    const names = ['authorization', 'content-type', 'x-t'];
    expect(normalize(curled, names, 'raw')).toEqual(normalize(proxied, names, 'raw'));
    expect(curled.url).toBe('/echo?t=dummy-secret-123');
  });

  it('single-line command behaves the same', async () => {
    const real: OutgoingInput = { method: 'POST', url: `${mock.url}/echo`, headers: [{ key: 'X-A', value: '1' }], body: { mode: 'raw', rawType: 'text', raw: 'x' } };
    const proxied = await viaProxy(real);
    const curled = await viaCurl(buildCurl(buildOutgoing(real), { multiline: false }));
    expect(normalize(curled, ['x-a', 'content-type'], 'raw')).toEqual(normalize(proxied, ['x-a', 'content-type'], 'raw'));
  });
});
