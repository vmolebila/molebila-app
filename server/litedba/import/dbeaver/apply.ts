import { randomUUID } from 'node:crypto';
import type { ImportCommitResult } from '../../../../shared/litedba.js';
import type { LiteDbaJsonStore, ProjectFile, StoredConnection } from '../../storage/jsonStore.js';
import { newProject } from '../../storage/jsonStore.js';
import { redactSecrets } from '../../storage/vault.js';
import { folderPaths, hasChanges, type InternalPlan, type InternalProjectPlan } from './plan.js';

/** Create missing folders by path; returns path -> folder id. */
function ensureFolders(f: ProjectFile, paths: string[], projectId: string): Map<string, string> {
  const byPath = new Map([...folderPaths(f.folders)].map(([id, p]) => [p, id]));
  const sorted = [...paths].sort((a, b) => a.split('/').length - b.split('/').length);
  for (const p of sorted) {
    if (byPath.has(p)) continue;
    const parts = p.split('/');
    const parentPath = parts.slice(0, -1).join('/');
    const parentId = parentPath ? byPath.get(parentPath) ?? null : null;
    const id = randomUUID();
    f.folders.push({ id, projectId, parentId, name: parts[parts.length - 1], sortOrder: 0 });
    byPath.set(p, id);
  }
  return byPath;
}

function applyOne(f: ProjectFile, plan: InternalProjectPlan, projectId: string, store: LiteDbaJsonStore, now: number) {
  f.project.source = { kind: 'dbeaver', projectName: plan.dbeaverName, importedAt: now };
  f.project.updatedAt = now;
  const allPaths = new Set(plan.folders);
  for (const c of plan.connections) if (c.mapped.folderPath) allPaths.add(c.mapped.folderPath);
  const folderIds = ensureFolders(f, [...allPaths], projectId);
  const idByDbeaver = new Map<string, string>();
  for (const c of f.connections) if (c.source?.dbeaverId) idByDbeaver.set(c.source.dbeaverId, c.id);
  for (const ch of plan.connections) {
    const folderId = ch.mapped.folderPath ? folderIds.get(ch.mapped.folderPath) ?? null : null;
    if (ch.kind === 'create') {
      const c = store.buildConnection({ ...ch.mapped.input, folderId }, projectId, randomUUID(), now);
      f.connections.push(c);
      idByDbeaver.set(ch.mapped.dbeaverId, c.id);
      continue;
    }
    if (ch.kind === 'unchanged') continue;
    const cur = f.connections.find((c) => c.id === ch.existingId);
    if (!cur) continue;
    // Keep id, createdAt and every locally stored secret; replace the mapped fields.
    const next: StoredConnection = { id: cur.id, projectId, folderId, secretsEnc: cur.secretsEnc, createdAt: cur.createdAt, updatedAt: now } as StoredConnection;
    for (const [k, v] of Object.entries(ch.desired)) if (v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
    Object.keys(cur).forEach((k) => delete (cur as unknown as Record<string, unknown>)[k]);
    Object.assign(cur, next);
  }
  for (const s of plan.scripts) {
    if (s.kind === 'unchanged') continue;
    const connectionId = s.datasourceId ? idByDbeaver.get(s.datasourceId) ?? null : null;
    const existing = s.existingId ? f.scripts.find((x) => x.id === s.existingId) : undefined;
    if (existing) {
      Object.assign(existing, { name: s.name, folderPath: s.folderPath, sql: s.sql, connectionId, updatedAt: now });
    } else {
      f.scripts.push({ id: randomUUID(), projectId, folderPath: s.folderPath, name: s.name, connectionId, sql: s.sql, source: { path: s.path }, createdAt: now, updatedAt: now });
    }
  }
}

/** Commit selected projects. Each project is all-or-nothing; one failure does not undo the others. */
export async function applyPlan(store: LiteDbaJsonStore, plan: InternalPlan, include: string[]): Promise<ImportCommitResult[]> {
  const results: ImportCommitResult[] = [];
  const wanted = new Set(include);
  for (const p of plan.projects) {
    if (!wanted.has(p.dbeaverName)) {
      results.push({ dbeaverName: p.dbeaverName, status: 'skipped' });
      continue;
    }
    if (!hasChanges(p)) {
      results.push({ dbeaverName: p.dbeaverName, projectId: p.target.kind === 'existing' ? p.target.id : undefined, status: 'unchanged' });
      continue;
    }
    const now = Date.now();
    const projectId = p.target.kind === 'existing' ? p.target.id : randomUUID();
    try {
      if (p.target.kind === 'existing') await store.snapshotProject(projectId, 'dbeaver-import');
      const create = p.target.kind === 'new' ? newProject(projectId, p.target.name, now, { kind: 'dbeaver', projectName: p.dbeaverName, importedAt: now }) : undefined;
      await store.applyProjectChanges(projectId, (f) => applyOne(f, p, projectId, store, now), create);
      results.push({ dbeaverName: p.dbeaverName, projectId, status: 'imported' });
    } catch (e) {
      results.push({ dbeaverName: p.dbeaverName, status: 'failed', error: redactSecrets((e as Error).message) });
    }
  }
  return results;
}
