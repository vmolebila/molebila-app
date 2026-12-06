import type {
  ConnectionFolder,
  ConnectionTestResult,
  DbConnection,
  DbConnectionInput,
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

export const liteDbaApi = {
  listFolders: () => req<{ folders: ConnectionFolder[] }>('/api/litedba/folders'),
  createFolder: (name: string, parentId: string | null = null) =>
    req<{ folder: ConnectionFolder }>('/api/litedba/folders', jsonInit('POST', { name, parentId })),
  deleteFolder: (id: string) => req<{ ok: boolean }>(`/api/litedba/folders/${enc(id)}`, { method: 'DELETE' }),

  listConnections: () => req<{ connections: DbConnection[] }>('/api/litedba/connections'),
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

  listScripts: () => req<{ scripts: SavedScript[] }>('/api/litedba/scripts'),
  saveScript: (payload: { id?: string; folderPath?: string; name: string; connectionId?: string | null; sql: string }) =>
    req<{ script: SavedScript }>('/api/litedba/scripts', jsonInit('POST', payload)),
  deleteScript: (id: string) => req<{ ok: boolean }>(`/api/litedba/scripts/${enc(id)}`, { method: 'DELETE' }),

  listHistory: () => req<{ history: QueryHistoryEntry[] }>('/api/litedba/history'),
};
