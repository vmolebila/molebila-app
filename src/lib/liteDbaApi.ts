import type {
  ConnectionFolder,
  ConnectionTestResult,
  DbConnection,
  DbConnectionInput,
  ImportCommitResult,
  ImportPlanResponse,
  ImportUploadFile,
  LiteDbaProject,
  NavigatorNode,
  QueryHistoryEntry,
  SavedScript,
  SqlQueryRequest,
  SqlQueryResult,
} from '../../shared/litedba';

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown> | null;
  constructor(message: string, status: number, data: Record<string, unknown> | null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty */
  }
  if (!res.ok) {
    throw new ApiError(String(data?.error || `Request failed (${res.status})`), res.status, data);
  }
  return data as T;
}

const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const enc = encodeURIComponent;
const pq = (projectId?: string) => (projectId ? `?projectId=${enc(projectId)}` : '');

/** Browser File -> base64 upload (FileReader keeps memory use to one copy per file). */
export function fileToUpload(file: File): Promise<ImportUploadFile> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error ?? new Error(`Could not read ${file.name}`));
    r.onload = () => {
      const url = String(r.result);
      resolve({ name: file.name, base64: url.slice(url.indexOf(',') + 1) });
    };
    r.readAsDataURL(file);
  });
}

export const liteDbaApi = {
  listProjects: () => req<{ projects: LiteDbaProject[]; warning?: string }>('/api/litedba/projects'),
  createProject: (name: string) => req<{ project: LiteDbaProject }>('/api/litedba/projects', jsonInit('POST', { name })),
  renameProject: (id: string, name: string) => req<{ project: LiteDbaProject }>(`/api/litedba/projects/${enc(id)}`, jsonInit('PUT', { name })),
  deleteProject: (id: string) => req<{ ok: boolean }>(`/api/litedba/projects/${enc(id)}`, { method: 'DELETE' }),
  previewDbeaver: (files: ImportUploadFile[]) => req<ImportPlanResponse>('/api/litedba/import/dbeaver/preview', jsonInit('POST', { files })),
  commitDbeaver: (files: ImportUploadFile[], planHash: string, include: string[]) =>
    req<{ results: ImportCommitResult[] }>('/api/litedba/import/dbeaver/commit', jsonInit('POST', { files, planHash, include })),
  listFolders: (projectId?: string) => req<{ folders: ConnectionFolder[] }>(`/api/litedba/folders${pq(projectId)}`),
  createFolder: (name: string, parentId: string | null = null, projectId?: string) =>
    req<{ folder: ConnectionFolder }>('/api/litedba/folders', jsonInit('POST', { name, parentId, projectId })),
  deleteFolder: (id: string) => req<{ ok: boolean }>(`/api/litedba/folders/${enc(id)}`, { method: 'DELETE' }),

  listConnections: (projectId?: string) => req<{ connections: DbConnection[] }>(`/api/litedba/connections${pq(projectId)}`),
  createConnection: (input: DbConnectionInput) =>
    req<{ connection: DbConnection }>('/api/litedba/connections', jsonInit('POST', input)),
  updateConnection: (id: string, input: Partial<DbConnectionInput>) =>
    req<{ connection: DbConnection }>(`/api/litedba/connections/${enc(id)}`, jsonInit('PUT', input)),
  duplicateConnection: (id: string) =>
    req<{ connection: DbConnection }>(`/api/litedba/connections/${enc(id)}/duplicate`, { method: 'POST' }),
  deleteConnection: (id: string) =>
    req<{ ok: boolean }>(`/api/litedba/connections/${enc(id)}`, { method: 'DELETE' }),
  testConnectionPayload: (input: DbConnectionInput & { id?: string }) =>
    req<ConnectionTestResult>('/api/litedba/connections/test', jsonInit('POST', input)),
  listDatabasesPayload: (input: DbConnectionInput & { id?: string }) =>
    req<{ databases: string[] }>('/api/litedba/connections/databases', jsonInit('POST', input)),
  testConnection: (id: string) =>
    req<ConnectionTestResult>(`/api/litedba/connections/${enc(id)}/test`, { method: 'POST' }),

  listNavigator: (
    id: string,
    params: { level: 'databases' | 'schemas' | 'items'; database?: string; schema?: string; category?: string },
  ) => {
    const qs = new URLSearchParams({ level: params.level });
    if (params.database) qs.set('database', params.database);
    if (params.schema) qs.set('schema', params.schema);
    if (params.category) qs.set('category', params.category);
    return req<{ nodes: NavigatorNode[] }>(`/api/litedba/connections/${enc(id)}/navigator?${qs.toString()}`);
  },

  getAutocomplete: (id: string, database?: string) => {
    const qs = database ? `?database=${enc(database)}` : '';
    return req<{ tables: string[]; columnsByTable: Record<string, string[]> }>(
      `/api/litedba/connections/${enc(id)}/autocomplete${qs}`,
    );
  },

  executeQuery: (payload: SqlQueryRequest) =>
    req<SqlQueryResult>('/api/litedba/query', jsonInit('POST', payload)),

  cancelQuery: (queryId: string) =>
    req<{ ok: boolean }>(`/api/litedba/query/${enc(queryId)}/cancel`, { method: 'POST' }),

  listScripts: (projectId?: string) => req<{ scripts: SavedScript[] }>(`/api/litedba/scripts${pq(projectId)}`),
  saveScript: (payload: { id?: string; projectId?: string; folderPath?: string; name: string; connectionId?: string | null; sql: string }) =>
    req<{ script: SavedScript }>('/api/litedba/scripts', jsonInit('POST', payload)),
  deleteScript: (id: string) => req<{ ok: boolean }>(`/api/litedba/scripts/${enc(id)}`, { method: 'DELETE' }),

  listHistory: (projectId?: string) => req<{ history: QueryHistoryEntry[] }>(`/api/litedba/history${pq(projectId)}`),
};
