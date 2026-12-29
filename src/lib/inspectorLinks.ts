import type { InspectorFilter } from '../../shared/inspector';

export interface DiscoverLink {
  cluster: string;
  /** Epoch ms. */
  from: number;
  to: number;
  filters?: InspectorFilter[];
  q?: string;
}

/** URL of the Discover page for the given state. The URL is the whole state, so it can be shared and reloaded. */
export function discoverUrl(l: DiscoverLink): string {
  const p = new URLSearchParams({ cluster: l.cluster, from: String(Math.trunc(l.from)), to: String(Math.trunc(l.to)) });
  if (l.q) p.set('q', l.q);
  if (l.filters?.length) p.set('f', JSON.stringify(l.filters));
  return `/server-monitoring/discover?${p.toString()}`;
}

export function parseFilters(raw: string | null): InspectorFilter[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v.filter((f) => f && typeof f.field === 'string' && typeof f.op === 'string') as InspectorFilter[]) : [];
  } catch {
    return [];
  }
}

export const RANGE_PRESETS: { id: string; label: string; ms: number }[] = [
  { id: '15m', label: 'Last 15 minutes', ms: 15 * 60_000 },
  { id: '1h', label: 'Last 1 hour', ms: 3_600_000 },
  { id: '24h', label: 'Last 24 hours', ms: 86_400_000 },
  { id: '7d', label: 'Last 7 days', ms: 7 * 86_400_000 },
  { id: '30d', label: 'Last 30 days', ms: 30 * 86_400_000 },
];

export function describeFilter(f: InspectorFilter): string {
  switch (f.op) {
    case 'is':
      return `${f.field}: ${f.value}`;
    case 'is_not':
      return `NOT ${f.field}: ${f.value}`;
    case 'in':
      return `${f.field}: ${(f.values ?? []).join(' | ')}`;
    case 'in_head':
      return `${f.field} starts with: ${(f.values ?? []).join(' | ')}`;
    case 'exists':
      return `${f.field} exists`;
    default:
      return `${f.field} missing`;
  }
}
