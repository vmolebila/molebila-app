import type { ClusterInput, FieldsResult, OverviewResult, PublicCluster, SearchRequest, SearchResult } from '../../shared/inspector';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty body */
  }
  if (!res.ok) throw new Error(String(data?.error || `Request failed (${res.status})`));
  return data as T;
}

const enc = encodeURIComponent;

export const inspectorApi = {
  clusters: () => req<{ clusters: PublicCluster[] }>('/api/inspector/clusters').then((r) => r.clusters),
  saveClusters: (clusters: ClusterInput[]) =>
    req<{ clusters: PublicCluster[] }>('/api/inspector/clusters', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clusters }),
    }).then((r) => r.clusters),
  overview: (id: string) => req<OverviewResult>(`/api/inspector/${enc(id)}/overview?tz=${-new Date().getTimezoneOffset()}`),
  fields: (id: string) => req<FieldsResult>(`/api/inspector/${enc(id)}/fields`).then((r) => r.fields),
  search: (id: string, body: SearchRequest) =>
    req<SearchResult>(`/api/inspector/${enc(id)}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
};
