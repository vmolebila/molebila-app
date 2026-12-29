import { HttpError } from '../../../fsutil.js';
import type { RawProject } from './readInput.js';

type Obj = Record<string, unknown>;
export interface DbeaverConnectionType {
  id: string;
  name?: string;
  /** `"r,g,b"` as written by DBeaver. */
  color?: string;
  confirmExecute?: boolean;
}
export interface DbeaverConnection {
  id: string;
  name: string;
  provider: string;
  driver: string;
  folder: string | null;
  readOnly: boolean;
  configuration: Obj;
  /** The full original object. */
  raw: Obj;
}
export interface DbeaverScript {
  /** Relative to `Scripts/`, e.g. `reports/daily.sql`. */
  path: string;
  sql: string;
  datasourceId?: string;
}
export interface DbeaverProject {
  name: string;
  folders: string[];
  types: Record<string, DbeaverConnectionType>;
  connections: DbeaverConnection[];
  scripts: DbeaverScript[];
  warnings: string[];
}

const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

function parseJson(file: string, text: string): Obj {
  try {
    const v = JSON.parse(text);
    if (!isObj(v)) throw new Error('top level is not an object');
    return v;
  } catch (e) {
    throw new HttpError(400, `${file}: invalid JSON (${(e as Error).message}).`);
  }
}
const cleanPath = (p: string) => p.split('/').map((s) => s.trim()).filter(Boolean).join('/');

/** Normalised view of one DBeaver project. Unknown keys are ignored; nothing here touches credentials. */
export function parseProject(raw: RawProject): DbeaverProject {
  const out: DbeaverProject = { name: raw.name, folders: [], types: {}, connections: [], scripts: [], warnings: [] };
  const folders = new Set<string>();
  const byId = new Map<string, DbeaverConnection>();
  const dsFiles = [...raw.files.keys()].filter((k) => /^\.dbeaver\/data-sources[^/]*\.json$/.test(k)).sort();
  if (dsFiles.length === 0) throw new HttpError(400, `${raw.name}: no data-sources.json found.`);
  for (const file of dsFiles) {
    const doc = parseJson(file, raw.files.get(file)!);
    if (isObj(doc.folders)) {
      for (const [key, v] of Object.entries(doc.folders)) {
        const parent = isObj(v) ? str(v.parent) : undefined;
        // Keys are full paths ("A/B"); some versions write the name with a separate parent.
        const full = parent && !key.includes('/') ? `${parent}/${key}` : key;
        const p = cleanPath(full);
        if (p) folders.add(p);
      }
    }
    if (isObj(doc['connection-types'])) {
      for (const [id, v] of Object.entries(doc['connection-types'])) {
        if (!isObj(v)) continue;
        out.types[id] = { id, name: str(v.name), color: str(v.color), confirmExecute: typeof v['confirm-execute'] === 'boolean' ? v['confirm-execute'] : undefined };
      }
    }
    if (isObj(doc.connections)) {
      for (const [id, v] of Object.entries(doc.connections)) {
        if (!isObj(v)) {
          out.warnings.push(`${file}: connection "${id}" is not an object and was skipped.`);
          continue;
        }
        if (byId.has(id)) out.warnings.push(`Connection "${id}" appears in more than one data-sources file; the one in ${file} is used.`);
        const folder = str(v.folder) ? cleanPath(str(v.folder)!) || null : null;
        if (folder) folders.add(folder);
        byId.set(id, {
          id,
          name: str(v.name)?.trim() || id,
          provider: str(v.provider) ?? '',
          driver: str(v.driver) ?? '',
          folder,
          readOnly: v['read-only'] === true,
          configuration: isObj(v.configuration) ? v.configuration : {},
          raw: v,
        });
      }
    }
  }
  // Add ancestors so "A/B" also creates "A".
  for (const f of [...folders]) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
  }
  out.folders = [...folders].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  out.connections = [...byId.values()];

  // Script -> connection links (optional, best effort).
  const links = new Map<string, string>();
  for (const file of ['.dbeaver/project-settings.json', '.dbeaver/project-metadata.json']) {
    const text = raw.files.get(file);
    if (!text) continue;
    let doc: Obj;
    try {
      doc = parseJson(file, text);
    } catch (e) {
      out.warnings.push(`${(e as Error).message} Script connections were not linked.`);
      continue;
    }
    const resources = isObj(doc.resources) ? doc.resources : {};
    for (const [res, props] of Object.entries(resources)) {
      if (!isObj(props)) continue;
      const ds = Object.entries(props).find(([k, val]) => /datasource/i.test(k) && typeof val === 'string');
      if (ds) links.set(cleanPath(res.replace(/\\/g, '/')), ds[1] as string);
    }
  }
  for (const [file, sql] of raw.files) {
    const m = /^Scripts\/(.+\.sql)$/.exec(file);
    if (!m) continue;
    const ds = links.get(file) ?? links.get(m[1]);
    out.scripts.push({ path: m[1], sql, ...(ds ? { datasourceId: ds } : {}) });
  }
  out.scripts.sort((a, b) => a.path.localeCompare(b.path));
  for (const s of out.scripts) {
    if (s.datasourceId && !byId.has(s.datasourceId)) {
      out.warnings.push(`Script "${s.path}" refers to a connection that is not in the file; it was imported without a connection.`);
      delete s.datasourceId;
    }
  }
  return out;
}
