import type { SecretProject, SecretProjectSummary } from '../../shared/secrets';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* 204 or empty */
  }
  if (!res.ok) {
    throw new Error(String(data?.error || `Request failed (${res.status})`));
  }
  return data as T;
}

const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const enc = encodeURIComponent;

export const secretsApi = {
  listProjects: () => req<{ projects: SecretProjectSummary[] }>('/api/secrets/projects'),
  getProject: (id: string) => req<SecretProject>(`/api/secrets/projects/${enc(id)}`),
  createProject: (name: string, description = '') =>
    req<SecretProject>('/api/secrets/projects', jsonInit('POST', { name, description })),
  updateProject: (id: string, patch: { name?: string; description?: string }) =>
    req<SecretProject>(`/api/secrets/projects/${enc(id)}`, jsonInit('PATCH', patch)),
  deleteProject: (id: string) =>
    req<void>(`/api/secrets/projects/${enc(id)}`, { method: 'DELETE' }),

  addEnvironment: (projectId: string, name: string, slug?: string) =>
    req<SecretProject>(`/api/secrets/projects/${enc(projectId)}/environments`, jsonInit('POST', { name, slug })),
  deleteEnvironment: (projectId: string, slug: string) =>
    req<SecretProject>(`/api/secrets/projects/${enc(projectId)}/environments/${enc(slug)}`, { method: 'DELETE' }),

  createFolder: (projectId: string, environment: string, parentPath: string, name: string) =>
    req<SecretProject>(
      `/api/secrets/projects/${enc(projectId)}/folders`,
      jsonInit('POST', { environment, parentPath, name }),
    ),
  deleteFolder: (projectId: string, folderId: string) =>
    req<SecretProject>(`/api/secrets/projects/${enc(projectId)}/folders/${enc(folderId)}`, { method: 'DELETE' }),

  upsertSecret: (
    projectId: string,
    payload: { environment: string; path: string; key: string; value: string; comment?: string; tags?: string[] },
  ) => req<SecretProject>(`/api/secrets/projects/${enc(projectId)}/secrets`, jsonInit('POST', payload)),

  updateSecret: (
    projectId: string,
    secretId: string,
    patch: { key?: string; value?: string; comment?: string; tags?: string[] },
  ) =>
    req<SecretProject>(
      `/api/secrets/projects/${enc(projectId)}/secrets/${enc(secretId)}`,
      jsonInit('PATCH', patch),
    ),

  deleteSecret: (projectId: string, secretId: string) =>
    req<SecretProject>(`/api/secrets/projects/${enc(projectId)}/secrets/${enc(secretId)}`, { method: 'DELETE' }),

  rollbackSecret: (projectId: string, secretId: string, version: number) =>
    req<SecretProject>(
      `/api/secrets/projects/${enc(projectId)}/secrets/${enc(secretId)}/rollback`,
      jsonInit('POST', { version }),
    ),

  importSecrets: (
    projectId: string,
    environment: string,
    path: string,
    entries: { key: string; value: string }[],
    overwrite: boolean,
  ) =>
    req<{ project: SecretProject; created: number; updated: number; skipped: number }>(
      `/api/secrets/projects/${enc(projectId)}/import`,
      jsonInit('POST', { environment, path, entries, overwrite }),
    ),

  recordExport: (projectId: string, environment: string, path: string, count: number) =>
    req<SecretProject>(
      `/api/secrets/projects/${enc(projectId)}/export-log`,
      jsonInit('POST', { environment, path, count }),
    ),
};
