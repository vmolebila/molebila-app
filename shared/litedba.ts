export type DbDriverType = 'postgresql' | 'mysql' | 'sqlite' | 'unsupported';

export type ConnectionEnvType = 'dev' | 'test' | 'prod';

export interface SslConfig {
  mode: 'disable' | 'require' | 'verify-ca' | 'verify-full';
  ca?: string;
  cert?: string;
  key?: string;
}

export interface SshConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authMethod: 'password' | 'privateKey';
  hasPassword?: boolean;
  hasPrivateKey?: boolean;
  hasPassphrase?: boolean;
}

export interface ConnectionFolder {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  sortOrder: number;
}

export interface DbConnection {
  id: string;
  projectId: string;
  folderId: string | null;
  name: string;
  driver: DbDriverType;
  originalDriver?: string;
  envType: ConnectionEnvType;
  color?: string;
  confirmBeforeWrite: boolean;
  readOnly: boolean;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  hasPassword: boolean;
  ssl?: SslConfig;
  ssh?: SshConfig;
  properties?: Record<string, string>;
  disabled?: boolean;
  raw?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface DbConnectionInput {
  projectId?: string;
  folderId?: string | null;
  name: string;
  driver: DbDriverType;
  originalDriver?: string;
  envType: ConnectionEnvType;
  color?: string;
  confirmBeforeWrite?: boolean;
  readOnly?: boolean;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  ssl?: SslConfig;
  ssh?: SshConfig & {
    password?: string;
    privateKey?: string;
    passphrase?: string;
    clearSecrets?: boolean;
  };
  properties?: Record<string, string>;
  disabled?: boolean;
  raw?: Record<string, unknown>;
}

export interface LiteDbaProject {
  id: string;
  name: string;
  settings: {
    defaultRowLimit: number;
    autoRefreshSec: number;
  };
  createdAt: number;
  updatedAt: number;
}

export type NavigatorNodeType =
  | 'database'
  | 'schema'
  | 'category'
  | 'table'
  | 'view'
  | 'index'
  | 'function';

export interface NavigatorNode {
  id: string;
  connectionId: string;
  type: NavigatorNodeType;
  name: string;
  database?: string;
  schema?: string;
  category?: 'tables' | 'views' | 'indexes' | 'functions';
  hasChildren: boolean;
  meta?: string;
}

export interface SqlColumnMeta {
  name: string;
  dataType?: string;
}

export interface SqlQueryRequest {
  connectionId: string;
  sql: string;
  database?: string;
  schema?: string;
  explain?: boolean;
  confirmProdWrite?: boolean;
  queryId?: string;
  limit?: number;
  offset?: number;
}

export interface SqlQueryResult {
  queryId: string;
  columns: SqlColumnMeta[];
  rows: Record<string, unknown>[];
  rowCount: number;
  affectedRows?: number;
  durationMs: number;
  truncated?: boolean;
  explainPlan?: string;
  command?: string;
}

export interface SavedScript {
  id: string;
  projectId: string;
  folderPath: string;
  name: string;
  connectionId: string | null;
  sql: string;
  createdAt: number;
  updatedAt: number;
}

export interface QueryHistoryEntry {
  id: string;
  projectId: string;
  connectionId: string;
  connectionName: string;
  sql: string;
  durationMs: number;
  rowCount: number;
  status: 'ok' | 'error' | 'cancelled';
  error?: string;
  executedAt: number;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  serverVersion?: string;
  error?: string;
}

export const ENV_TYPE_DEFAULTS: Record<ConnectionEnvType, { label: string; color: string; confirmBeforeWrite: boolean }> = {
  dev: { label: 'Dev', color: '#22d3ee', confirmBeforeWrite: false },
  test: { label: 'Test', color: '#f59e0b', confirmBeforeWrite: false },
  prod: { label: 'Prod', color: '#ef4444', confirmBeforeWrite: true },
};
