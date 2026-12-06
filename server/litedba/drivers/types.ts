import type {
  ConnectionTestResult,
  DbConnection,
  NavigatorNode,
  SqlQueryRequest,
  SqlQueryResult,
} from '../../../shared/litedba.js';
import type { ConnectionSecrets } from '../storage/vault.js';

export type NavigatorCategory = 'tables' | 'views' | 'indexes' | 'functions';

export interface SchemaAutocompleteData {
  tables: string[];
  columnsByTable: Record<string, string[]>;
}

export interface DbDriver {
  testConnection(conn: DbConnection, secrets: ConnectionSecrets): Promise<ConnectionTestResult>;
  listDatabases(conn: DbConnection, secrets: ConnectionSecrets): Promise<NavigatorNode[]>;
  listSchemas(conn: DbConnection, secrets: ConnectionSecrets, database: string): Promise<NavigatorNode[]>;
  listCategoryItems(
    conn: DbConnection,
    secrets: ConnectionSecrets,
    database: string,
    schema: string,
    category: NavigatorCategory,
  ): Promise<NavigatorNode[]>;
  executeQuery(
    conn: DbConnection,
    secrets: ConnectionSecrets,
    req: SqlQueryRequest,
    signal?: AbortSignal,
  ): Promise<SqlQueryResult>;
  getAutocompleteSchema(
    conn: DbConnection,
    secrets: ConnectionSecrets,
    database?: string,
  ): Promise<SchemaAutocompleteData>;
}
