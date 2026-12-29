import { createHash } from 'node:crypto';
import type { ConnectionFolder, ImportPlanResponse, ImportProjectPlan, LiteDbaProject, SavedScript } from '../../../../shared/litedba.js';
import type { LiteDbaJsonStore, ProjectFile, StoredConnection } from '../../storage/jsonStore.js';
import { mapConnection, type MappedConnection } from './map.js';
import type { DbeaverProject } from './parse.js';

/** Fields compared to decide "unchanged" and written on update. Secrets, ids and timestamps are never part of it. */
export const COMPARED_FIELDS = [
  'name', 'driver', 'originalDriver', 'envType', 'color', 'confirmBeforeWrite', 'readOnly', 'host', 'port',
  'database', 'username', 'ssl', 'ssh', 'properties', 'disabled', 'raw', 'source', 'notes',
] as const;

export interface ConnectionChange {
  kind: 'create' | 'update' | 'unchanged';
  mapped: MappedConnection;
  /** Lite DBA id of the matched connection. */
  existingId?: string;
  /** Desired stored fields (COMPARED_FIELDS only). */
  desired: Partial<StoredConnection>;
}
export interface ScriptChange {
  kind: 'create' | 'update' | 'unchanged';
  path: string;
  name: string;
  folderPath: string;
  sql: string;
  /** DBeaver id of the linked connection. */
  datasourceId?: string;
  existingId?: string;
}
export interface InternalProjectPlan {
  dbeaverName: string;
  target: ImportProjectPlan['target'];
  folders: string[];
  connections: ConnectionChange[];
  keptNotInFile: { id: string; name: string }[];
  scripts: ScriptChange[];
  warnings: string[];
}
export interface InternalPlan {
  planHash: string;
  projects: InternalProjectPlan[];
  ignored: string[];
}

/** JSON with sorted keys and without undefined values, for stable comparison and hashing. */
export function canonical(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(x as object).sort()) {
        const val = (x as Record<string, unknown>)[k];
        if (val !== undefined) o[k] = norm(val);
      }
      return o;
    }
    return x;
  };
  return JSON.stringify(norm(v));
}
const pick = (c: Partial<StoredConnection>) => Object.fromEntries(COMPARED_FIELDS.map((k) => [k, c[k]]));

/** Folder id -> "A/B" path within a project. */
export function folderPaths(folders: ConnectionFolder[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = new Map<string, string>();
  const pathOf = (id: string, depth = 0): string => {
    if (out.has(id)) return out.get(id)!;
    const f = byId.get(id);
    if (!f || depth > 64) return '';
    const p = f.parentId && byId.has(f.parentId) ? `${pathOf(f.parentId, depth + 1)}/${f.name}` : f.name;
    out.set(id, p);
    return p;
  };
  for (const f of folders) pathOf(f.id);
  return out;
}

function targetFor(name: string, projects: LiteDbaProject[], taken: Set<string>): ImportProjectPlan['target'] {
  const match = projects.find((p) => p.source?.kind === 'dbeaver' && p.source.projectName === name);
  if (match) return { kind: 'existing', id: match.id, name: match.name };
  const used = new Set([...projects.map((p) => p.name.toLowerCase()), ...taken]);
  let candidate = name;
  for (let i = 1; used.has(candidate.toLowerCase()); i++) candidate = i === 1 ? `${name} (DBeaver)` : `${name} (DBeaver ${i})`;
  taken.add(candidate.toLowerCase());
  return { kind: 'new', name: candidate };
}

const scriptName = (p: string) => (p.split('/').pop() ?? p).replace(/\.sql$/i, '');
const scriptFolder = (p: string) => p.split('/').slice(0, -1).join('/');

export function planProject(store: LiteDbaJsonStore, proj: DbeaverProject, target: ImportProjectPlan['target']): InternalProjectPlan {
  const file: ProjectFile | null = target.kind === 'existing' ? store.projectView(target.id) : null;
  const existingFolders = new Set(file ? folderPaths(file.folders).values() : []);
  const fpaths = file ? folderPaths(file.folders) : new Map<string, string>();
  const warnings = [...proj.warnings];
  const byDbeaverId = new Map((file?.connections ?? []).filter((c) => c.source?.dbeaverId).map((c) => [c.source!.dbeaverId, c]));
  const matched = new Set<string>();
  const connections: ConnectionChange[] = proj.connections.map((c) => {
    const mapped = mapConnection(c, proj.types);
    mapped.input.source = { dbeaverId: c.id, dbeaverProject: proj.name };
    warnings.push(...mapped.warnings);
    const desired = pick(store.buildConnection(mapped.input, target.kind === 'existing' ? target.id : 'new', 'x', 0)) as Partial<StoredConnection>;
    const old = byDbeaverId.get(c.id);
    if (!old) return { kind: 'create', mapped, desired };
    matched.add(old.id);
    // A username entered locally is kept when the file has none.
    if (desired.username === undefined && old.username) desired.username = old.username;
    const oldFolder = old.folderId ? fpaths.get(old.folderId) ?? null : null;
    const same = canonical(pick(old)) === canonical(desired) && oldFolder === (mapped.folderPath ?? null);
    return { kind: same ? 'unchanged' : 'update', mapped, desired, existingId: old.id };
  });
  const keptNotInFile = (file?.connections ?? []).filter((c) => !matched.has(c.id)).map((c) => ({ id: c.id, name: c.name }));
  const linkOf = (s: SavedScript) => (s.connectionId ? file?.connections.find((c) => c.id === s.connectionId)?.source?.dbeaverId : undefined);
  const scriptsByPath = new Map((file?.scripts ?? []).filter((s) => s.source?.path).map((s) => [s.source!.path, s]));
  const scripts: ScriptChange[] = proj.scripts.map((s) => {
    const want = { path: s.path, name: scriptName(s.path), folderPath: scriptFolder(s.path), sql: s.sql, datasourceId: s.datasourceId };
    const old = scriptsByPath.get(s.path);
    if (!old) return { kind: 'create', ...want };
    const same = old.sql === want.sql && old.name === want.name && old.folderPath === want.folderPath && linkOf(old) === want.datasourceId;
    return { kind: same ? 'unchanged' : 'update', ...want, existingId: old.id };
  });
  const changedScripts = scripts.filter((s) => s.kind === 'update').length;
  if (changedScripts) warnings.push(`Overwrites ${changedScripts} script${changedScripts === 1 ? '' : 's'} with the version from DBeaver.`);
  return {
    dbeaverName: proj.name,
    target,
    folders: proj.folders.filter((f) => !existingFolders.has(f)),
    connections,
    keptNotInFile,
    scripts,
    warnings,
  };
}

export function buildPlan(store: LiteDbaJsonStore, projects: DbeaverProject[], ignored: string[]): InternalPlan {
  const all = store.listProjects();
  const taken = new Set<string>();
  const plans = projects.map((p) => planProject(store, p, targetFor(p.name, all, taken)));
  const planHash = createHash('sha256').update(canonical({ plans, ignored })).digest('hex');
  return { planHash, projects: plans, ignored };
}

export const hasChanges = (p: InternalProjectPlan) =>
  p.target.kind === 'new' || p.folders.length > 0 || p.connections.some((c) => c.kind !== 'unchanged') || p.scripts.some((s) => s.kind !== 'unchanged');

/** What the browser sees: counts and names, no raw DBeaver data. */
export function toPublicPlan(plan: InternalPlan): ImportPlanResponse {
  const items = <T extends { kind: string }>(xs: T[], kind: string, f: (x: T) => { name: string; detail?: string }) => xs.filter((x) => x.kind === kind).map(f);
  const conn = (c: ConnectionChange) => ({ name: c.mapped.input.name, detail: [c.mapped.input.originalDriver, c.mapped.folderPath].filter(Boolean).join(' · ') });
  const script = (s: ScriptChange) => ({ name: s.name, detail: s.path });
  return {
    planHash: plan.planHash,
    ignored: plan.ignored,
    projects: plan.projects.map((p) => ({
      dbeaverName: p.dbeaverName,
      target: p.target,
      connections: {
        create: items(p.connections, 'create', conn),
        update: items(p.connections, 'update', conn),
        unchanged: items(p.connections, 'unchanged', conn),
        keptNotInFile: p.keptNotInFile.map((k) => ({ name: k.name })),
      },
      folders: { create: p.folders },
      scripts: { create: items(p.scripts, 'create', script), update: items(p.scripts, 'update', script), unchanged: items(p.scripts, 'unchanged', script) },
      warnings: p.warnings,
    })),
  };
}
