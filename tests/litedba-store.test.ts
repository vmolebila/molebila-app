import { readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { HISTORY_CAP, LiteDbaJsonStore } from '../server/litedba/storage/jsonStore.js';

const FAKE = 'fake-pass-store-1';
let dir: string;
beforeEach(() => {
  dir = workspaceTmp('litedba-store-');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const read = (...p: string[]) => readFileSync(path.join(dir, ...p), 'utf8');

describe('LiteDbaJsonStore', () => {
  it('starts with the default project and writes plain JSON files only', async () => {
    const s = new LiteDbaJsonStore(dir);
    expect(s.listProjects().map((p) => p.id)).toEqual(['default']);
    await s.createConnection({ name: 'pg', driver: 'postgresql', envType: 'dev', host: 'h', port: 5432, password: FAKE });
    const file = JSON.parse(read('projects', 'default', 'project.json'));
    expect(file.schemaVersion).toBe(1);
    expect(file.connections).toHaveLength(1);
    expect(existsSync(path.join(dir, 'litedba.sqlite'))).toBe(false);
    // Secret is encrypted on disk and never in public objects.
    expect(read('projects', 'default', 'project.json')).not.toContain(FAKE);
    expect(JSON.stringify(s.listConnections())).not.toContain(FAKE);
    expect(s.listConnections()[0].hasPassword).toBe(true);
    expect(s.getConnectionWithSecrets(file.connections[0].id)!.secrets.password).toBe(FAKE);
  });

  it('persists across instances (CRUD parity: folders, connections, scripts, history)', async () => {
    const a = new LiteDbaJsonStore(dir);
    const f = await a.createFolder('Local');
    const c = await a.createConnection({ name: 'b', driver: 'sqlite', envType: 'prod', database: 'x.db', folderId: f.id });
    await a.createConnection({ name: 'a', driver: 'sqlite', envType: 'dev', database: 'y.db' });
    expect(c.confirmBeforeWrite).toBe(true);
    const sc = await a.saveScript({ name: 'q', sql: 'select 1', connectionId: c.id });
    await a.addHistory({ projectId: 'default', connectionId: c.id, connectionName: 'b', sql: 'select 1', durationMs: 1, rowCount: 1, status: 'ok' });
    const b = new LiteDbaJsonStore(dir);
    expect(b.listConnections().map((x) => x.name)).toEqual(['a', 'b']);
    expect(b.listFolders()[0].name).toBe('Local');
    expect(b.listScripts()[0].id).toBe(sc.id);
    expect(b.listHistory()).toHaveLength(1);
    const upd = await b.updateConnection(c.id, { readOnly: true, password: FAKE });
    expect(upd!.readOnly).toBe(true);
    expect(upd!.hasPassword).toBe(true);
    const cleared = await b.updateConnection(c.id, { clearPassword: true });
    expect(cleared!.hasPassword).toBe(false);
    const dup = await b.duplicateConnection(c.id);
    expect(dup!.name).toBe('b (Copy)');
    await b.deleteConnection(c.id);
    expect(b.listScripts()[0].connectionId).toBeNull();
  });

  it('deleting a folder cascades to sub-folders and moves their connections to the root', async () => {
    const s = new LiteDbaJsonStore(dir);
    const top = await s.createFolder('Top');
    const sub = await s.createFolder('Sub', top.id);
    const c = await s.createConnection({ name: 'c', driver: 'sqlite', envType: 'dev', folderId: sub.id });
    await s.deleteFolder(top.id);
    expect(s.listFolders()).toEqual([]);
    expect(s.getConnection(c.id)!.folderId).toBeNull();
  });

  it('rejects unknown folders and parents', async () => {
    const s = new LiteDbaJsonStore(dir);
    await expect(s.createFolder('x', 'nope')).rejects.toThrow(/Parent folder/);
    await expect(s.createConnection({ name: 'c', driver: 'sqlite', envType: 'dev', folderId: 'nope' })).rejects.toThrow(/Folder not found/);
  });

  it('a failed write leaves memory and disk unchanged', async () => {
    const s0 = new LiteDbaJsonStore(dir);
    await s0.createConnection({ name: 'keep', driver: 'sqlite', envType: 'dev' });
    const before = read('projects', 'default', 'project.json');
    const s = new LiteDbaJsonStore(dir, { writeFile: async () => { throw new Error('disk full'); } });
    await expect(s.createConnection({ name: 'lost', driver: 'sqlite', envType: 'dev' })).rejects.toThrow('disk full');
    expect(s.listConnections().map((c) => c.name)).toEqual(['keep']);
    expect(read('projects', 'default', 'project.json')).toBe(before);
  });

  it('a project file with a newer schemaVersion is loaded but never written', async () => {
    mkdirSync(path.join(dir, 'projects', 'future'), { recursive: true });
    const content = JSON.stringify({ schemaVersion: 99, project: { id: 'future', name: 'F', settings: {}, createdAt: 1, updatedAt: 1 }, folders: [], connections: [], scripts: [] });
    writeFileSync(path.join(dir, 'projects', 'future', 'project.json'), content);
    const s = new LiteDbaJsonStore(dir);
    expect(s.getProject('future')!.name).toBe('F');
    await expect(s.createFolder('x', null, 'future')).rejects.toThrow(/newer schemaVersion/);
    expect(read('projects', 'future', 'project.json')).toBe(content);
  });

  it('an unreadable project file is skipped with a warning and not overwritten', () => {
    mkdirSync(path.join(dir, 'projects', 'bad'), { recursive: true });
    writeFileSync(path.join(dir, 'projects', 'bad', 'project.json'), '{oops');
    const s = new LiteDbaJsonStore(dir);
    expect(s.hasProject('bad')).toBe(false);
    expect(s.warning).toMatch(/"bad" could not be read/);
    expect(read('projects', 'bad', 'project.json')).toBe('{oops');
  });

  it(`caps history at ${HISTORY_CAP} entries, newest first`, async () => {
    const s = new LiteDbaJsonStore(dir);
    for (let i = 0; i < HISTORY_CAP + 5; i++) {
      await s.addHistory({ projectId: 'default', connectionId: 'c', connectionName: 'c', sql: `select ${i}`, durationMs: 0, rowCount: 0, status: 'ok' });
    }
    const all = s.listHistory('default', 10_000);
    expect(all).toHaveLength(HISTORY_CAP);
    expect(all[0].sql).toBe(`select ${HISTORY_CAP + 4}`);
  });

  it('project CRUD: scoping, rename, default undeletable, delete keeps a backup', async () => {
    const s = new LiteDbaJsonStore(dir);
    const p = await s.createProject('Team');
    await s.createConnection({ projectId: p.id, name: 'in-team', driver: 'sqlite', envType: 'dev' });
    expect(s.listConnections()).toEqual([]);
    expect(s.listConnections(p.id).map((c) => c.name)).toEqual(['in-team']);
    expect((await s.renameProject(p.id, 'Team 2')).name).toBe('Team 2');
    await expect(s.deleteProject('default')).rejects.toThrow(/cannot be deleted/);
    await s.deleteProject(p.id);
    expect(s.hasProject(p.id)).toBe(false);
    expect(existsSync(path.join(dir, 'projects', p.id))).toBe(false);
    const backups = readdirSync(path.join(dir, 'backups'));
    expect(backups.some((b) => b.startsWith(p.id))).toBe(true);
    await expect(s.createProject('  ')).rejects.toThrow(/required/);
  });
});
