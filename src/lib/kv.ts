import type { KV } from './types';

let counter = 0;
export const uid = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    return `id-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }
};

export const emptyKV = (): KV => ({ id: uid(), key: '', value: '', enabled: true });
export const mkKV = (key: string, value: string, enabled = true): KV => ({ id: uid(), key, value, enabled });

/** Split "base?query#hash" into its three parts (query excludes '?' and hash excludes '#'). */
export function splitUrl(url: string): { base: string; query: string | null; hash: string } {
  let rest = url;
  let hash = '';
  const h = rest.indexOf('#');
  if (h >= 0) {
    hash = rest.slice(h);
    rest = rest.slice(0, h);
  }
  const q = rest.indexOf('?');
  if (q < 0) return { base: rest, query: null, hash };
  return { base: rest.slice(0, q), query: rest.slice(q + 1), hash };
}

export function parseQuery(query: string): { key: string; value: string }[] {
  return query
    .split('&')
    .filter((s) => s.length > 0)
    .map((s) => {
      const i = s.indexOf('=');
      return i < 0 ? { key: s, value: '' } : { key: s.slice(0, i), value: s.slice(i + 1) };
    });
}

const esc = (s: string) => s.replace(/[&#]/g, (c) => encodeURIComponent(c));

/** Render enabled params as a query string (no leading '?'). */
export function buildQuery(params: KV[]): string {
  return params
    .filter((p) => p.enabled && (p.key !== '' || p.value !== ''))
    .map((p) => (p.value === '' && !p.key.includes('=') ? `${esc(p.key)}=` : `${esc(p.key)}=${esc(p.value)}`))
    .join('&');
}

/** The URL bar text after params changed. */
export function urlFromParams(url: string, params: KV[]): string {
  const { base, hash } = splitUrl(url);
  const q = buildQuery(params);
  return base + (q ? `?${q}` : '') + hash;
}

/**
 * The params table after the URL text changed. Enabled rows are replaced in order by what the
 * URL says (keeping row ids stable), disabled rows stay where they are, extra rows are appended.
 */
export function paramsFromUrl(url: string, existing: KV[]): KV[] {
  const { query } = splitUrl(url);
  const parsed = query ? parseQuery(query) : [];
  const out: KV[] = [];
  let i = 0;
  for (const row of existing) {
    if (!row.enabled) {
      out.push(row);
      continue;
    }
    if (i < parsed.length) {
      out.push({ ...row, key: parsed[i].key, value: parsed[i].value });
      i++;
    }
    // surplus enabled rows vanish (the URL no longer has them)
  }
  for (; i < parsed.length; i++) out.push(mkKV(parsed[i].key, parsed[i].value));
  return out;
}

/** Ensure the table always ends with one empty row for typing. */
export function withTrailingEmpty(rows: KV[]): KV[] {
  const last = rows[rows.length - 1];
  if (last && last.key === '' && last.value === '') return rows;
  return [...rows, emptyKV()];
}
