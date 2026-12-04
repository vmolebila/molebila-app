import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { formatDotEnv, normalizeFolderPath, parseDotEnv, resolveSecretValue, slugifyEnv } from '../shared/secrets';
import { createApp } from '../server/app';

const temps: string[] = [];
async function makeTmpApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'molebila-secrets-'));
  temps.push(root);
  return { root, ...createApp({ dataDir: path.join(root, 'collections') }) };
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('shared/secrets helpers', () => {
  it('parses and formats .env content', () => {
    const parsed = parseDotEnv(`
# comment
PORT=3000
export DB_PASS="my\\"secret\\nline"
SINGLE='hello world'
INLINE=abc # trailing comment
`);
    expect(parsed).toEqual([
      { key: 'PORT', value: '3000' },
      { key: 'DB_PASS', value: 'my"secret\nline' },
      { key: 'SINGLE', value: 'hello world' },
      { key: 'INLINE', value: 'abc' },
    ]);
    const formatted = formatDotEnv(parsed.map((p) => ({ ...p, comment: '' })));
    expect(formatted).toContain('PORT=3000');
    expect(formatted).toContain('SINGLE="hello world"');
  });

  it('resolves ${KEY} and ${env.KEY} references and detects cycles', () => {
    const secrets = [
      { key: 'HOST', value: 'db.internal', environment: 'prod', path: '/' },
      { key: 'URL', value: 'postgres://${HOST}:5432', environment: 'prod', path: '/' },
      { key: 'DEV_URL', value: '${prod.URL}', environment: 'dev', path: '/' },
      { key: 'A', value: '${B}', environment: 'dev', path: '/' },
      { key: 'B', value: '${A}', environment: 'dev', path: '/' },
    ];
    expect(resolveSecretValue(secrets[1], secrets)).toEqual({
      resolved: 'postgres://db.internal:5432',
      hasRefs: true,
      unresolved: [],
    });
    expect(resolveSecretValue(secrets[2], secrets).resolved).toBe('postgres://db.internal:5432');
    const cyc = resolveSecretValue(secrets[3], secrets);
    expect(cyc.unresolved[0]).toContain('cycle');
  });

  it('normalizes folder paths and slugs', () => {
    expect(normalizeFolderPath('')).toBe('/');
    expect(normalizeFolderPath('services/billing/')).toBe('/services/billing');
    expect(slugifyEnv('QA Staging!')).toBe('qa-staging');
  });
});

describe('Secret Manager API & encryption at rest', () => {
  it('creates project, encrypts secrets on disk, versions, rolls back, and logs audit events', async () => {
    const { app, root } = await makeTmpApp();

    const createRes = await request(app).post('/api/secrets/projects').send({ name: 'billing-api' }).expect(201);
    const projectId = createRes.body.id;
    expect(createRes.body.environments.map((e: { slug: string }) => e.slug)).toEqual(['dev', 'staging', 'prod']);

    // Create folder
    await request(app)
      .post(`/api/secrets/projects/${projectId}/folders`)
      .send({ environment: 'dev', parentPath: '/', name: 'database' })
      .expect(201);

    // Create secret v1
    const s1 = await request(app)
      .post(`/api/secrets/projects/${projectId}/secrets`)
      .send({ environment: 'dev', path: '/database', key: 'DB_PASS', value: 'secret-v1', tags: ['db'], comment: 'initial' })
      .expect(201);
    const secretId = s1.body.secrets[0].id;
    expect(s1.body.secrets[0].version).toBe(1);

    // Verify ciphertext on disk (plaintext must NOT appear in the JSON file)
    const rawOnDisk = await readFile(path.join(root, 'secrets', `${projectId}.json`), 'utf8');
    expect(rawOnDisk).not.toContain('secret-v1');
    expect(rawOnDisk).toContain('"__enc": 1');

    // Update secret -> v2
    const s2 = await request(app)
      .patch(`/api/secrets/projects/${projectId}/secrets/${secretId}`)
      .send({ value: 'secret-v2' })
      .expect(200);
    expect(s2.body.secrets[0].version).toBe(2);
    expect(s2.body.secrets[0].value).toBe('secret-v2');

    // Rollback to v1 -> creates v3 with v1's value
    const s3 = await request(app)
      .post(`/api/secrets/projects/${projectId}/secrets/${secretId}/rollback`)
      .send({ version: 1 })
      .expect(200);
    expect(s3.body.secrets[0].version).toBe(3);
    expect(s3.body.secrets[0].value).toBe('secret-v1');

    // Import .env
    const imp = await request(app)
      .post(`/api/secrets/projects/${projectId}/import`)
      .send({
        environment: 'dev',
        path: '/database',
        entries: [
          { key: 'DB_PASS', value: 'secret-v4' },
          { key: 'DB_HOST', value: '127.0.0.1' },
        ],
        overwrite: true,
      })
      .expect(200);
    expect(imp.body.created).toBe(1);
    expect(imp.body.updated).toBe(1);
    expect(imp.body.project.auditLogs.some((l: { action: string }) => l.action === 'secret.rollback')).toBe(true);
    expect(imp.body.project.auditLogs.some((l: { action: string }) => l.action === 'secret.import')).toBe(true);
  });
});
