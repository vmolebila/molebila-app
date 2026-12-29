/**
 * Shared {{variable}} resolver used by the backend proxy / CORS checker AND the UI (highlighting,
 * tooltips, autocomplete). Has no imports so it compiles for Node (NodeNext) and the browser (Vite).
 */

export type VarScope = 'environment' | 'collection' | 'globals' | 'dynamic';

export interface VarEntry {
  key?: unknown;
  value?: unknown;
  enabled?: boolean;
  disabled?: boolean;
  type?: unknown;
}

export interface ResolvedVar {
  key: string;
  value: string;
  scope: VarScope;
  secret: boolean;
}

export type VarMap = Map<string, ResolvedVar>;

export interface Scopes {
  environment?: VarEntry[] | null;
  collection?: VarEntry[] | null;
  globals?: VarEntry[] | null;
}

export const MAX_DEPTH = 10;
export const VAR_RE = /\{\{\s*([^{}\s]+)\s*\}\}/g;

const uuid = (): string => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};

/** Built-in dynamic variables (evaluated per occurrence, like Postman). */
export const DYNAMIC: Record<string, { describe: string; make: () => string }> = {
  $timestamp: { describe: 'Current UNIX timestamp (seconds)', make: () => String(Math.floor(Date.now() / 1000)) },
  $isoTimestamp: { describe: 'Current ISO 8601 timestamp', make: () => new Date().toISOString() },
  $guid: { describe: 'Random v4 UUID', make: uuid },
  $randomInt: { describe: 'Random integer 0..1000', make: () => String(Math.floor(Math.random() * 1001)) },
};

const isEnabled = (v: VarEntry) => v.enabled !== false && v.disabled !== true;

/** Precedence (highest first): environment > collection > globals. Disabled entries are ignored. */
export function buildVarMap(scopes: Scopes): VarMap {
  const map: VarMap = new Map();
  const add = (list: VarEntry[] | null | undefined, scope: VarScope) => {
    if (!Array.isArray(list)) return;
    for (const v of list) {
      if (!v || typeof v !== 'object' || typeof v.key !== 'string' || !v.key || !isEnabled(v)) continue;
      map.set(v.key, { key: v.key, value: v.value == null ? '' : String(v.value), scope, secret: v.type === 'secret' });
    }
  };
  add(scopes.globals, 'globals');
  add(scopes.collection, 'collection');
  add(scopes.environment, 'environment');
  return map;
}

export interface Resolution {
  unresolved: string[];
  cycles: string[];
  tooDeep: string[];
}

class Acc {
  unresolved = new Set<string>();
  cycles = new Set<string>();
  tooDeep = new Set<string>();
  result(): Resolution {
    return { unresolved: [...this.unresolved].sort(), cycles: [...this.cycles].sort(), tooDeep: [...this.tooDeep].sort() };
  }
}

function expand(input: string, map: VarMap, stack: string[], acc: Acc): string {
  if (!input || !input.includes('{{')) return input;
  return input.replace(VAR_RE, (whole, name: string) => {
    if (name.startsWith('$') && Object.prototype.hasOwnProperty.call(DYNAMIC, name)) return DYNAMIC[name].make();
    const v = map.get(name);
    if (!v) {
      acc.unresolved.add(name);
      return whole;
    }
    if (stack.includes(name)) {
      acc.cycles.add(name);
      return whole;
    }
    if (stack.length >= MAX_DEPTH) {
      acc.tooDeep.add(name);
      return whole;
    }
    return expand(v.value, map, [...stack, name], acc);
  });
}

/** Resolve one string. Unknown / cyclic / too-deep tags are left untouched and reported. */
export function resolveString(input: string, map: VarMap): { value: string } & Resolution {
  const acc = new Acc();
  const value = expand(input ?? '', map, [], acc);
  return { value, ...acc.result() };
}

/** Value preview for UI tooltips (nested refs resolved, dynamic vars not evaluated). */
export function previewVar(name: string, map: VarMap): { found: boolean; value: string; secret: boolean; scope?: VarScope } {
  if (name.startsWith('$') && DYNAMIC[name]) return { found: true, value: DYNAMIC[name].describe, secret: false, scope: 'dynamic' };
  const v = map.get(name);
  if (!v) return { found: false, value: '', secret: false };
  return { found: true, value: resolveString(v.value, map).value, secret: v.secret, scope: v.scope };
}

/** Resolved values of every enabled secret-type variable (used for masking and log redaction). */
export function secretValues(map: VarMap): string[] {
  const out = new Set<string>();
  for (const v of map.values()) {
    if (!v.secret) continue;
    const resolved = resolveString(v.value, map).value;
    if (resolved) out.add(resolved);
    if (v.value) out.add(v.value);
  }
  return [...out];
}

export const maskValue = (v: string): string => (v ? '•'.repeat(Math.min(12, Math.max(6, v.length))) : '');

export interface VarRef {
  start: number;
  end: number;
  name: string;
}

export function findVarRefs(text: string): VarRef[] {
  const out: VarRef[] = [];
  for (const m of (text ?? '').matchAll(VAR_RE)) {
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length, name: m[1] });
  }
  return out;
}

/** Variable names usable in autocomplete, in precedence-aware order. */
export function variableNames(map: VarMap): { name: string; scope: VarScope; secret: boolean }[] {
  const order: Record<VarScope, number> = { environment: 0, collection: 1, globals: 2, dynamic: 3 };
  return [
    ...[...map.values()].map((v) => ({ name: v.key, scope: v.scope, secret: v.secret })),
    ...Object.keys(DYNAMIC).map((name) => ({ name, scope: 'dynamic' as const, secret: false })),
  ].sort((a, b) => order[a.scope] - order[b.scope] || a.name.localeCompare(b.name));
}

// ---------- whole request ----------

interface KVLike {
  key: string;
  value: string;
  enabled?: boolean;
}
export interface ResolvableRequest {
  url?: string;
  headers?: KVLike[];
  auth?: { token?: string; username?: string; password?: string; key?: string; value?: string };
  body?: { raw?: string; urlencoded?: KVLike[]; formdata?: KVLike[] };
  hmac?: { clientId?: string; secret?: string; timestamp?: string };
}

/**
 * Resolve every variable-capable field: URL (incl. query), header names and values, auth fields,
 * raw body, urlencoded and form-data keys/values. Returns a new object; input is not mutated.
 */
export function resolveRequest<T extends ResolvableRequest>(req: T, map: VarMap): { request: T } & Resolution {
  const acc = new Acc();
  const s = (v: unknown): string => (typeof v === 'string' ? expand(v, map, [], acc) : (v as string));
  const kv = (rows?: KVLike[]) =>
    Array.isArray(rows) ? rows.map((r) => (r && r.enabled !== false ? { ...r, key: s(r.key), value: s(r.value) } : r)) : rows;
  const out: ResolvableRequest = { ...req };
  if (typeof req.url === 'string') out.url = s(req.url);
  if (req.headers) out.headers = kv(req.headers);
  if (req.auth) {
    const a = { ...req.auth };
    for (const f of ['token', 'username', 'password', 'key', 'value'] as const) if (typeof a[f] === 'string') a[f] = s(a[f]);
    out.auth = a;
  }
  if (req.hmac) {
    const h = { ...req.hmac };
    for (const f of ['clientId', 'secret', 'timestamp'] as const) if (typeof h[f] === 'string') h[f] = s(h[f]);
    out.hmac = h;
  }
  if (req.body) {
    const b = { ...req.body };
    if (typeof b.raw === 'string') b.raw = s(b.raw);
    if (b.urlencoded) b.urlencoded = kv(b.urlencoded);
    if (b.formdata) b.formdata = kv(b.formdata);
    out.body = b;
  }
  return { request: out as T, ...acc.result() };
}
