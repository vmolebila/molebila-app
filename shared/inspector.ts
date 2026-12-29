/**
 * Inspector: log monitoring on OpenSearch. Types and pure query builders shared by the server and the UI.
 * Nothing here talks to the network.
 */

export const MAX_CLUSTERS = 10;
export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 100;
/** OpenSearch default `index.max_result_window`. */
export const MAX_RESULT_WINDOW = 10_000;
export const DASHBOARD_DAYS = 7;
export const GROUP_LIMIT = 20;

export interface ClusterConfig {
  id: string;
  name: string;
  /** Base URL, e.g. `https://opensearch.example.com:9200`. */
  url: string;
  username: string;
  /** Index or pattern, e.g. `app-logs-*`. */
  index: string;
  timeField: string;
  /** Optional. Empty = errors are found in `messageField` instead. */
  levelField: string;
  /** Only when `levelField` is empty: the level word must be in the first N words of the message (the level is parsed from the log line's head). */
  levelWithin: number;
  /** Values of `levelField` (or words in `messageField`) that count as an error. */
  errorValues: string[];
  /** Optional. Empty = no service filter. */
  serviceField: string;
  /** Only count these services. Empty = all services. */
  services: string[];
  /** Field shown in Discover by default. */
  messageField: string;
  /** Keyword field used to group errors. Empty = group by the message text itself (see `groupMessages`). */
  groupField: string;
}

/** What the API returns: never the password. */
export interface PublicCluster extends ClusterConfig {
  hasPassword: boolean;
}

/** What the UI sends. `password`: undefined keeps the stored one, a string replaces it, null removes it. */
export interface ClusterInput extends Partial<ClusterConfig> {
  password?: string | null;
}

export type FilterOp = 'is' | 'is_not' | 'in' | 'in_head' | 'exists' | 'not_exists';
export interface InspectorFilter {
  field: string;
  op: FilterOp;
  /** `is` / `is_not`: the value. `in`: values joined by the caller into `values`. */
  value?: string;
  values?: string[];
  /** `in_head`: the word must be among the first `within` words of the field. */
  within?: number;
}

export interface SortSpec {
  field: string;
  order: 'asc' | 'desc';
}

export interface SearchRequest {
  /** Epoch ms. */
  from: number;
  to: number;
  q?: string;
  filters?: InspectorFilter[];
  sort?: SortSpec;
  page?: number;
  size?: number;
}

export interface TrendBucket {
  /** Start of the bucket, epoch ms. */
  from: number;
  /** End (exclusive), epoch ms. */
  to: number;
  count: number;
}

export interface ErrorGroup {
  key: string;
  count: number;
  /** Message groups only: leading words of the message, used as the Discover filter. */
  phrase?: string;
}

export interface OverviewResult {
  range: { from: number; to: number };
  total: number;
  trend: TrendBucket[];
  groups: ErrorGroup[];
  /** Documents that fall outside the top groups. */
  otherCount: number;
  /** Errors per service (top 20). Absent when no service field is set. */
  services?: ErrorGroup[];
  servicesOther?: number;
  /** The field that produced `services` (may be `<serviceField>.keyword`). Use it for filters. */
  servicesField?: string;
  /** Why the service widget could not load (the rest of the dashboard still works). */
  servicesError?: string;
  /** Set when errors were found but their message field is empty (wrong Message field). */
  groupsError?: string;
  /** Message groups only: how many of the newest errors were read to build the groups. */
  sampled?: number;
  /** Filters that reproduce these numbers in Discover. */
  baseFilters: InspectorFilter[];
}

export interface SearchHit {
  id: string;
  index: string;
  /** Flattened `_source`: nested objects become `a.b.c` keys. */
  doc: Record<string, unknown>;
}

export interface SearchResult {
  total: number;
  /** `gte` when OpenSearch stopped counting at 10,000. */
  totalRelation: 'eq' | 'gte';
  page: number;
  size: number;
  hits: SearchHit[];
}

export interface FieldsResult {
  fields: string[];
}

const FIELD_RE = /^[A-Za-z0-9_@][A-Za-z0-9_.@\-]{0,199}$/;
const INDEX_RE = /^[A-Za-z0-9_.*,][A-Za-z0-9_.*,\-]{0,199}$/;

export const isFieldName = (v: unknown): v is string => typeof v === 'string' && FIELD_RE.test(v);
export const isIndexPattern = (v: unknown): v is string => typeof v === 'string' && INDEX_RE.test(v);
export const isClusterId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(v);

export const DEFAULT_CLUSTER: Omit<ClusterConfig, 'id' | 'name' | 'url'> = {
  username: '',
  index: 'logs-*',
  timeField: '@timestamp',
  levelField: 'level',
  levelWithin: 12,
  errorValues: ['ERROR', 'error', 'Error', 'FATAL', 'fatal'],
  serviceField: 'service',
  services: [],
  messageField: 'message',
  groupField: 'message.keyword',
};

/** Normalizes a base URL. Returns null when it is not a plain http(s) URL. */
export function normalizeClusterUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

const cleanList = (v: unknown, max: number): string[] | null => {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') return null;
    const t = x.trim();
    if (t && t.length <= 200 && !out.includes(t)) out.push(t);
  }
  return out.length <= max ? out : null;
};

export type ClusterCheck = { ok: true; cluster: ClusterConfig } | { ok: false; error: string };

/** Validates one cluster from user input. Fills missing optional fields from the defaults. */
export function validateCluster(input: ClusterInput): ClusterCheck {
  const d = DEFAULT_CLUSTER;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 60) return { ok: false, error: 'Cluster name is required (max 60 characters).' };
  const id = input.id ?? '';
  if (!isClusterId(id)) return { ok: false, error: `Invalid cluster id for "${name}".` };
  const url = normalizeClusterUrl(input.url);
  if (!url) return { ok: false, error: `"${name}": URL must be http(s)://host[:port] without credentials or query.` };
  const index = (input.index ?? d.index).trim();
  if (!isIndexPattern(index)) return { ok: false, error: `"${name}": invalid index pattern.` };
  const username = (input.username ?? d.username).trim();
  if (username.length > 200 || /[\u0000-\u001f:]/.test(username)) return { ok: false, error: `"${name}": invalid username.` };
  const fields = {
    timeField: (input.timeField ?? d.timeField).trim(),
    levelField: (input.levelField ?? d.levelField).trim(),
    serviceField: (input.serviceField ?? d.serviceField).trim(),
    messageField: (input.messageField ?? d.messageField).trim(),
    groupField: (input.groupField ?? d.groupField).trim(),
  };
  for (const [k, v] of Object.entries(fields)) {
    // Level and service fields are optional: logs without them are matched on the message text.
    if ((k === 'levelField' || k === 'serviceField' || k === 'groupField') && v === '') continue;
    if (!isFieldName(v)) return { ok: false, error: `"${name}": invalid ${k}${v === '' ? ' (empty)' : ` "${v}"`}.` };
  }
  const levelWithin = Math.trunc(Number(input.levelWithin ?? d.levelWithin));
  if (!(levelWithin >= 1 && levelWithin <= 200)) return { ok: false, error: `"${name}": level position must be 1 to 200 words.` };
  const errorValues = cleanList(input.errorValues ?? d.errorValues, 20);
  if (!errorValues || errorValues.length === 0) return { ok: false, error: `"${name}": give 1 to 20 error values.` };
  const services = cleanList(input.services ?? d.services, 100);
  if (!services) return { ok: false, error: `"${name}": at most 100 services.` };
  if (services.length && !fields.serviceField) return { ok: false, error: `"${name}": set a service field to filter by services.` };
  return { ok: true, cluster: { id, name, url, username, index, levelWithin, errorValues, services, ...fields } };
}

type Q = Record<string, unknown>;

/** Filters that select "error logs of the configured services". Shared by the dashboard and Discover links. */
export function baseErrorFilters(c: ClusterConfig): InspectorFilter[] {
  // No level field: the level is parsed from the head of the message (e.g. `2026-12-21 09:51 ERROR [svc] ...`).
  const f: InspectorFilter[] = c.levelField
    ? [{ field: c.levelField, op: 'in', values: c.errorValues }]
    : [{ field: c.messageField, op: 'in_head', values: c.errorValues, within: c.levelWithin }];
  if (c.serviceField && c.services.length) f.push({ field: c.serviceField, op: 'in', values: c.services });
  return f;
}

const phrase = (field: string, value: string): Q => ({ match_phrase: { [field]: value } });

/** Builds one filter clause. Returns where it belongs in a bool query, or null when the filter is invalid. */
export function filterClause(f: InspectorFilter): { into: 'filter' | 'must_not'; clause: Q } | null {
  if (!f || !isFieldName(f.field)) return null;
  switch (f.op) {
    case 'is':
      return typeof f.value === 'string' ? { into: 'filter', clause: phrase(f.field, f.value) } : null;
    case 'is_not':
      return typeof f.value === 'string' ? { into: 'must_not', clause: phrase(f.field, f.value) } : null;
    case 'in': {
      const vs = Array.isArray(f.values) ? f.values.filter((v) => typeof v === 'string') : [];
      if (!vs.length) return null;
      return { into: 'filter', clause: { bool: { should: vs.map((v) => phrase(f.field, v)), minimum_should_match: 1 } } };
    }
    case 'in_head': {
      const vs = Array.isArray(f.values) ? f.values.filter((v) => typeof v === 'string' && v.trim()) : [];
      const end = Math.trunc(Number(f.within));
      if (!vs.length || !(end >= 1 && end <= 200)) return null;
      const should = vs.map((v) => {
        const words = v.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
        const terms = words.map((w) => ({ span_term: { [f.field]: w } }));
        const match = terms.length === 1 ? terms[0] : { span_near: { clauses: terms, slop: 0, in_order: true } };
        return { span_first: { match, end } };
      }).filter((c) => (c.span_first.match as unknown) !== undefined);
      return { into: 'filter', clause: { bool: { should, minimum_should_match: 1 } } };
    }
    case 'exists':
      return { into: 'filter', clause: { exists: { field: f.field } } };
    case 'not_exists':
      return { into: 'must_not', clause: { exists: { field: f.field } } };
    default:
      return null;
  }
}

export function timeRange(timeField: string, from: number, to: number): Q {
  return { range: { [timeField]: { gte: from, lte: to, format: 'epoch_millis' } } };
}

export function buildQuery(c: ClusterConfig, from: number, to: number, filters: InspectorFilter[] = [], q?: string): Q {
  const filter: Q[] = [timeRange(c.timeField, from, to)];
  const must_not: Q[] = [];
  const must: Q[] = [];
  for (const f of filters) {
    const built = filterClause(f);
    if (!built) continue;
    (built.into === 'filter' ? filter : must_not).push(built.clause);
  }
  const text = typeof q === 'string' ? q.trim() : '';
  if (text) must.push({ query_string: { query: text.slice(0, 2000), default_operator: 'AND', lenient: true } });
  return { bool: { filter, must_not, must } };
}

/** `+07:00` style offset from minutes east of UTC. */
export function offsetString(minutes: number): string {
  const m = Math.trunc(Math.abs(minutes));
  const sign = minutes < 0 ? '-' : '+';
  return `${sign}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Start of the local day (for the given offset) that contains `now`, in epoch ms. */
export function startOfDay(now: number, offsetMinutes: number): number {
  const off = offsetMinutes * 60_000;
  return Math.floor((now + off) / 86_400_000) * 86_400_000 - off;
}

/** Last `days` calendar days including today, in the user's offset. */
export function dashboardRange(now: number, offsetMinutes: number, days = DASHBOARD_DAYS): { from: number; to: number } {
  return { from: startOfDay(now, offsetMinutes) - (days - 1) * 86_400_000, to: now };
}

export function buildOverviewBody(c: ClusterConfig, range: { from: number; to: number }, offsetMinutes: number): Q {
  return {
    size: 0,
    track_total_hits: true,
    query: buildQuery(c, range.from, range.to, baseErrorFilters(c)),
    aggs: {
      trend: {
        date_histogram: {
          field: c.timeField,
          calendar_interval: 'day',
          time_zone: offsetString(offsetMinutes),
          min_doc_count: 0,
          extended_bounds: { min: range.from, max: range.to },
        },
      },
      ...(c.groupField ? { groups: { terms: { field: c.groupField, size: GROUP_LIMIT, order: { _count: 'desc' } } } } : {}),
    },
  };
}

export type NormalizedSearch = Required<Pick<SearchRequest, 'from' | 'to' | 'page' | 'size'>> & SearchRequest;

export function normalizeSearch(raw: unknown): { ok: true; req: NormalizedSearch } | { ok: false; error: string } {
  const r = (raw ?? {}) as Partial<SearchRequest>;
  const from = Number(r.from);
  const to = Number(r.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return { ok: false, error: 'Invalid time range.' };
  const page = Math.max(1, Math.trunc(Number(r.page ?? 1)) || 1);
  const size = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(Number(r.size ?? DEFAULT_PAGE_SIZE)) || DEFAULT_PAGE_SIZE));
  if ((page - 1) * size + size > MAX_RESULT_WINDOW) return { ok: false, error: `Only the first ${MAX_RESULT_WINDOW} results can be paged. Narrow the time range or filters.` };
  if (r.filters !== undefined && (!Array.isArray(r.filters) || r.filters.length > 30)) return { ok: false, error: 'Too many filters (max 30).' };
  if (r.sort !== undefined && (!isFieldName(r.sort.field) || (r.sort.order !== 'asc' && r.sort.order !== 'desc'))) return { ok: false, error: 'Invalid sort.' };
  if (r.q !== undefined && typeof r.q !== 'string') return { ok: false, error: 'Invalid query.' };
  for (const f of r.filters ?? []) if (!filterClause(f)) return { ok: false, error: `Invalid filter on "${String(f?.field)}".` };
  return { ok: true, req: { ...r, from, to, page, size } };
}

export function buildSearchBody(c: ClusterConfig, req: NormalizedSearch): Q {
  const sort = req.sort ?? { field: c.timeField, order: 'desc' as const };
  return {
    from: (req.page - 1) * req.size,
    size: req.size,
    track_total_hits: MAX_RESULT_WINDOW,
    query: buildQuery(c, req.from, req.to, req.filters, req.q),
    sort: [{ [sort.field]: { order: sort.order, unmapped_type: 'keyword' } }],
  };
}

/** `{a:{b:1}}` -> `{'a.b':1}`. Arrays stay as values. */
export function flatten(obj: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    if (prefix) out[prefix] = obj;
    return out;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

/** Field names from an OpenSearch `_mapping` response (all matched indices merged). */
export function fieldsFromMapping(mapping: unknown): string[] {
  const names = new Set<string>();
  const walk = (props: unknown, prefix: string) => {
    if (!props || typeof props !== 'object') return;
    for (const [k, v] of Object.entries(props as Record<string, any>)) {
      const name = prefix ? `${prefix}.${k}` : k;
      if (v?.properties) walk(v.properties, name);
      if (v?.type) names.add(name);
      if (v?.fields) for (const sub of Object.keys(v.fields)) names.add(`${name}.${sub}`);
    }
  };
  for (const idx of Object.values((mapping ?? {}) as Record<string, any>)) walk(idx?.mappings?.properties, '');
  return [...names].sort();
}

export const GROUP_SAMPLE = 2000;

/** Newest error documents, only the message field. Input for `groupMessages`. */
export function buildSampleBody(c: ClusterConfig, range: { from: number; to: number }): Q {
  return {
    size: GROUP_SAMPLE,
    track_total_hits: false,
    _source: [c.messageField],
    query: buildQuery(c, range.from, range.to, baseErrorFilters(c)),
    sort: [{ [c.timeField]: { order: 'desc', unmapped_type: 'date' } }],
  };
}

const TS = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g;

/**
 * Strips the volatile head of a log line (timestamp, level, `[service, traceId=...]`, pid, thread) and
 * replaces ids and numbers, so the same error with different values lands in one group.
 * Spring Boot style: `2026-12-21 10:22:17.643 ERROR [svc, traceId=, spanId=] 1 --- [thread] a.b.Logger : text`.
 */
export function normalizeMessage(raw: string): { key: string; phrase: string } {
  const first = raw.replace(/^[\s-]+/, '').split(/\r?\n/)[0] ?? '';
  const spring = /---\s+\[[^\]]*\]\s+\S+\s*:\s+(.*)$/.exec(first);
  let text = spring ? spring[1] : first.replace(TS, ' ').replace(/^\s*(?:TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|SEVERE)\b/i, ' ').replace(/^\s*\[[^\]]*\]/, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  const key = text
    .replace(TS, '<time>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<id>')
    .replace(/\b\d+(?:[.,]\d+)*\b/g, '<n>')
    .slice(0, 300);
  // Leading words that do not contain a placeholder: they identify the group in a phrase search.
  const words = text.split(' ');
  const lead: string[] = [];
  for (const w of words) {
    if (/\d/.test(w) || lead.length >= 10) break;
    lead.push(w);
  }
  return { key: key || '(empty message)', phrase: (lead.length ? lead : words.slice(0, 6)).join(' ') };
}

/** Groups messages by normalized text, biggest first. */
export function groupMessages(messages: string[], limit = GROUP_LIMIT): { groups: ErrorGroup[]; otherCount: number } {
  const map = new Map<string, ErrorGroup>();
  for (const m of messages) {
    const n = normalizeMessage(m);
    const g = map.get(n.key);
    if (g) g.count++;
    else map.set(n.key, { key: n.key, count: 1, phrase: n.phrase });
  }
  const all = [...map.values()].sort((a, b) => b.count - a.count);
  const groups = all.slice(0, limit);
  return { groups, otherCount: all.slice(limit).reduce((n, g) => n + g.count, 0) };
}

export const SERVICE_LIMIT = 20;

/** Error count per service value (terms aggregation on the service field). */
export function buildServicesBody(c: ClusterConfig, range: { from: number; to: number }): Q {
  return {
    size: 0,
    track_total_hits: false,
    query: buildQuery(c, range.from, range.to, baseErrorFilters(c)),
    aggs: { services: { terms: { field: c.serviceField, size: SERVICE_LIMIT, order: { _count: 'desc' } } } },
  };
}
