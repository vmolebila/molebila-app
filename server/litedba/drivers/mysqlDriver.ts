import { randomUUID } from 'node:crypto';
import mysql, { type Connection as MysqlConnection, type ConnectionOptions } from 'mysql2/promise';
import type {
  ConnectionTestResult,
  DbConnection,
  NavigatorNode,
  SqlQueryRequest,
  SqlQueryResult,
} from '../../../shared/litedba.js';
import { redactSecrets, type ConnectionSecrets } from '../storage/vault.js';
import { openSshTunnel, type ActiveTunnel } from './sshTunnel.js';
import type { DbDriver, NavigatorCategory, SchemaAutocompleteData } from './types.js';

async function withMysqlConnection<T>(
  conn: DbConnection,
  secrets: ConnectionSecrets,
  databaseOverride: string | undefined,
  fn: (client: MysqlConnection) => Promise<T>,
): Promise<T> {
  let tunnel: ActiveTunnel | null = null;
  let host = conn.host || '127.0.0.1';
  let port = conn.port || 3306;

  if (conn.ssh?.enabled) {
    tunnel = await openSshTunnel(conn.ssh, secrets, host, port);
    host = tunnel.localHost;
    port = tunnel.localPort;
  }

  const opts: ConnectionOptions = {
    host,
    port,
    user: conn.username || 'root',
    password: secrets.password,
    database: databaseOverride || conn.database || undefined,
    connectTimeout: 10_000,
  };

  if (conn.ssl && conn.ssl.mode !== 'disable' && conn.ssl.mode !== 'prefer') {
    opts.ssl = {
      rejectUnauthorized: conn.ssl.mode === 'verify-ca' || conn.ssl.mode === 'verify-full',
      ca: conn.ssl.ca || undefined,
      cert: conn.ssl.cert || undefined,
      key: conn.ssl.key || undefined,
    };
  }

  let client: MysqlConnection | null = null;
  try {
    client = await mysql.createConnection(opts);
    if (conn.readOnly) {
      await client.query('SET SESSION TRANSACTION READ ONLY');
    }
    return await fn(client);
  } catch (err) {
    throw new Error(redactSecrets(err instanceof Error ? err.message : String(err), secrets));
  } finally {
    if (client) await client.end().catch(() => {});
    if (tunnel) await tunnel.close().catch(() => {});
  }
}

export const mysqlDriver: DbDriver = {
  async testConnection(conn, secrets): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const version = await withMysqlConnection(conn, secrets, undefined, async (client) => {
        const [rows] = await client.query('SELECT VERSION() AS version');
        const list = rows as Array<{ version: string }>;
        return `MySQL ${list[0]?.version ?? ''}`.trim();
      });
      return { ok: true, latencyMs: Date.now() - start, serverVersion: version };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: redactSecrets(err instanceof Error ? err.message : String(err), secrets),
      };
    }
  },

  async listDatabases(conn, secrets): Promise<NavigatorNode[]> {
    return withMysqlConnection(conn, secrets, undefined, async (client) => {
      const [rows] = await client.query('SHOW DATABASES');
      const list = rows as Array<{ Database: string }>;
      return list
        .filter((r) => !['information_schema', 'performance_schema', 'mysql', 'sys'].includes(r.Database))
        .map((r) => ({
          id: `${conn.id}:db:${r.Database}`,
          connectionId: conn.id,
          type: 'database',
          name: r.Database,
          database: r.Database,
          hasChildren: true,
        }));
    });
  },

  async listSchemas(conn, _secrets, database): Promise<NavigatorNode[]> {
    // In MySQL, database === schema
    return [
      {
        id: `${conn.id}:schema:${database}:${database}`,
        connectionId: conn.id,
        type: 'schema',
        name: database,
        database,
        schema: database,
        hasChildren: true,
      },
    ];
  },

  async listCategoryItems(
    conn,
    secrets,
    database,
    schema,
    category: NavigatorCategory,
  ): Promise<NavigatorNode[]> {
    return withMysqlConnection(conn, secrets, database, async (client) => {
      if (category === 'tables' || category === 'views') {
        const tableType = category === 'tables' ? 'BASE TABLE' : 'VIEW';
        const [rows] = await client.query(
          'SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = ? ORDER BY TABLE_NAME',
          [database, tableType],
        );
        const list = rows as Array<{ name: string }>;
        return list.map((r) => ({
          id: `${conn.id}:${category}:${database}:${schema}:${r.name}`,
          connectionId: conn.id,
          type: category === 'tables' ? 'table' : 'view',
          name: r.name,
          database,
          schema,
          hasChildren: false,
        }));
      }

      if (category === 'indexes') {
        const [rows] = await client.query(
          'SELECT DISTINCT INDEX_NAME AS name, TABLE_NAME AS tbl FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? ORDER BY INDEX_NAME',
          [database],
        );
        const list = rows as Array<{ name: string; tbl: string }>;
        return list.map((r) => ({
          id: `${conn.id}:indexes:${database}:${schema}:${r.name}:${r.tbl}`,
          connectionId: conn.id,
          type: 'index',
          name: r.name,
          database,
          schema,
          hasChildren: false,
          meta: `on ${r.tbl}`,
        }));
      }

      const [rows] = await client.query(
        'SELECT ROUTINE_NAME AS name FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME',
        [database],
      );
      const list = rows as Array<{ name: string }>;
      return list.map((r) => ({
        id: `${conn.id}:functions:${database}:${schema}:${r.name}`,
        connectionId: conn.id,
        type: 'function',
        name: r.name,
        database,
        schema,
        hasChildren: false,
      }));
    });
  },

  async executeQuery(conn, secrets, req: SqlQueryRequest, signal?: AbortSignal): Promise<SqlQueryResult> {
    const start = Date.now();
    const queryId = req.queryId || randomUUID();
    const limit = req.limit ?? 500;

    return withMysqlConnection(conn, secrets, req.database, async (client) => {
      const [idRows] = await client.query('SELECT CONNECTION_ID() AS id');
      const threadId = (idRows as Array<{ id: number }>)[0]?.id;

      const onAbort = () => {
        if (!threadId) return;
        void withMysqlConnection(conn, secrets, req.database, async (cancelClient) => {
          await cancelClient.query('KILL QUERY ?', [threadId]);
        }).catch(() => {});
      };

      if (signal?.aborted) throw new Error('Query cancelled.');
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        const sql = req.explain ? `EXPLAIN ${req.sql}` : req.sql;
        const [result, fields] = await client.query(sql);
        if (Array.isArray(result)) {
          const rows = result as Record<string, unknown>[];
          const truncated = rows.length > limit;
          const sliced = truncated ? rows.slice(0, limit) : rows;
          const columns = (fields ?? []).map((f) => ({ name: f.name, dataType: String(f.type ?? '') }));
          return {
            queryId,
            columns,
            rows: sliced,
            rowCount: sliced.length,
            durationMs: Date.now() - start,
            truncated,
            explainPlan: req.explain
              ? sliced.map((r) => Object.entries(r).map(([k, v]) => `${k}=${v}`).join(' | ')).join('\n')
              : undefined,
          };
        }
        const ok = result as { affectedRows?: number };
        return {
          queryId,
          columns: [],
          rows: [],
          rowCount: 0,
          affectedRows: ok.affectedRows ?? 0,
          durationMs: Date.now() - start,
          command: 'OK',
        };
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    });
  },

  async getAutocompleteSchema(conn, secrets, database): Promise<SchemaAutocompleteData> {
    return withMysqlConnection(conn, secrets, database, async (client) => {
      const targetDb = database || conn.database;
      if (!targetDb) return { tables: [], columnsByTable: {} };
      const [rows] = await client.query(
        'SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION LIMIT 5000',
        [targetDb],
      );
      const list = rows as Array<{ tbl: string; col: string }>;
      const tableSet = new Set<string>();
      const columnsByTable: Record<string, string[]> = {};
      for (const r of list) {
        tableSet.add(r.tbl);
        if (!columnsByTable[r.tbl]) columnsByTable[r.tbl] = [];
        columnsByTable[r.tbl].push(r.col);
      }
      return { tables: Array.from(tableSet), columnsByTable };
    });
  },
};
