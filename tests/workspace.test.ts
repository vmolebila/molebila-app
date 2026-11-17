import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { MAX_WORKSPACE_BYTES, pickNewest, validateSnapshot, type WorkspaceSnapshot } from '../shared/workspace.js';

let root: string;
let file: string;
let app: ReturnType<typeof createApp>['app'];
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'mb-ws-'));
  file = path.join(root, 'workspace.json');
  app = createApp({ dataDir: path.join(root, 'collections'), staticDir: '/nonexistent' }).app;
});

export const snap = (over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot => ({
  version: 1,
  savedAt: 1000,
  revision: 0,
  activeUid: 't1',
  tabs: [{ uid: 't1', name: 'R', method: 'GET', url: 'http://x/{{a}}', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none', rawType: 'json', raw: '', urlencoded: [], formdata: [] }, timeoutMs: 30000, dirty: true, corsOrigin: '' }],
  environmentId: null,
  collapsed: [],
  autoSaveToCollection: false,
  ...over,
});

describe('/api/workspace', () => {
  it('GET with no file returns null snapshot', async () => {
    expect((await request(app).get('/api/workspace')).body).toEqual({ snapshot: null });
  });

  it('PUT writes atomically, assigns revisions, GET returns it', async () => {
    const r1 = await request(app).put('/api/workspace').send({ snapshot: snap(), baseRevision: 0 });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ ok: true, revision: 1, conflict: false, savedAt: 1000 });
    expect(readdirSync(root).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    expect(onDisk.revision).toBe(1);
    expect(onDisk.tabs[0].url).toBe('http://x/{{a}}');
    const r2 = await request(app).put('/api/workspace').send({ snapshot: snap({ savedAt: 2000 }), baseRevision: 1 });
    expect(r2.body).toMatchObject({ revision: 2, conflict: false });
    const g = await request(app).get('/api/workspace');
    expect(g.body.snapshot).toMatchObject({ revision: 2, savedAt: 2000 });
  });

  it('reports a conflict when another writer saved in between (last write still wins)', async () => {
    await request(app).put('/api/workspace').send({ snapshot: snap(), baseRevision: 0 }); // rev 1 (tab A)
    await request(app).put('/api/workspace').send({ snapshot: snap({ activeUid: 'A' }), baseRevision: 1 }); // rev 2 (tab A)
    const b = await request(app).put('/api/workspace').send({ snapshot: snap({ activeUid: 'B' }), baseRevision: 1 }); // tab B, stale
    expect(b.body).toMatchObject({ conflict: true, revision: 3, previousRevision: 2 });
    expect((await request(app).get('/api/workspace')).body.snapshot.activeUid).toBe('B');
  });

  it.each([
    ['missing snapshot', { foo: 1 }],
    ['wrong version', { snapshot: { ...snap(), version: 9 } }],
    ['tabs not array', { snapshot: { ...snap(), tabs: 'x' } }],
    ['bad tab', { snapshot: { ...snap(), tabs: [{ uid: 1 }] } }],
    ['bad revision', { snapshot: { ...snap(), revision: -1 } }],
    ['bad env id', { snapshot: { ...snap(), environmentId: 5 } }],
  ])('rejects invalid payload: %s', async (_n, body) => {
    const r = await request(app).put('/api/workspace').send(body);
    expect(r.status).toBe(400);
    expect(existsSync(file)).toBe(false);
  });

  it('rejects snapshots over 5 MB', async () => {
    const big = snap();
    big.tabs[0].body.raw = 'a'.repeat(MAX_WORKSPACE_BYTES + 10);
    const r = await request(app).put('/api/workspace').send({ snapshot: big, baseRevision: 0 });
    expect(r.status).toBe(413);
    expect(existsSync(file)).toBe(false);
  });

  it('corrupted file: ignored, .bak kept, notice returned once, app keeps working', async () => {
    writeFileSync(file, '{ "version": 1, broken');
    const g = await request(app).get('/api/workspace');
    expect(g.status).toBe(200);
    expect(g.body.snapshot).toBeNull();
    expect(g.body.notice).toMatch(/workspace\.json\.bak/);
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('{ "version": 1, broken');
    expect(existsSync(file)).toBe(false);
    expect((await request(app).get('/api/workspace')).body).toEqual({ snapshot: null }); // one-time
    expect((await request(app).put('/api/workspace').send({ snapshot: snap(), baseRevision: 0 })).body.revision).toBe(1);
  });

  it('invalid-shape and oversized files are quarantined too', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, tabs: 'nope' }));
    expect((await request(app).get('/api/workspace')).body.notice).toMatch(/savedAt|tabs/);
    writeFileSync(file, 'x'.repeat(MAX_WORKSPACE_BYTES + 1));
    expect((await request(app).get('/api/workspace')).body.notice).toMatch(/5 MB/);
    expect(existsSync(`${file}.bak`)).toBe(true);
  });

  it('DELETE clears the workspace', async () => {
    await request(app).put('/api/workspace').send({ snapshot: snap(), baseRevision: 0 });
    expect((await request(app).delete('/api/workspace')).status).toBe(204);
    expect(existsSync(file)).toBe(false);
  });
});

describe('shared workspace helpers', () => {
  it('pickNewest by savedAt then revision', () => {
    const a = snap({ savedAt: 10, revision: 5 });
    const b = snap({ savedAt: 20, revision: 1 });
    const c = snap({ savedAt: 20, revision: 2 });
    expect(pickNewest(a, b)).toBe(b);
    expect(pickNewest(b, c)).toBe(c);
    expect(pickNewest(null, a, undefined)).toBe(a);
    expect(pickNewest(null, undefined)).toBeNull();
  });
  it('validateSnapshot accepts a good snapshot', () => {
    expect(validateSnapshot(snap()).ok).toBe(true);
    expect(validateSnapshot('x').ok).toBe(false);
  });
});
