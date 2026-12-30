import { randomUUID } from 'node:crypto';
import { Client as PgClient, type ClientConfig } from 'pg';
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

async function withPgClient<T>(
  conn: DbConnection,
  secrets: ConnectionSecrets,
  databaseOverride: string | undefined,
  fn: (client: PgClient) => Promise<T>,
): Promise<T> {
  let tunnel: ActiveTunnel | null = null;
  let host = conn.host || '127.0.0.1';
  let port = conn.port || 5432;

  if (conn.ssh?.enabled) {
    tunnel = await openSshTunnel(conn.ssh, secrets, host, port);
    host = tunnel.localHost;
    port = tunnel.localPort;
  }

  const mode = conn.ssl?.mode ?? 'prefer';
  const sslOptions = (): ClientConfig['ssl'] => ({
    rejectUnauthorized: mode === 'verify-ca' || mode === 'verify-full',
    ca: conn.ssl?.ca || undefined,
    cert: conn.ssl?.cert || undefined,
    key: conn.ssl?.key || undefined,
  });
  const makeClient = (ssl: ClientConfig['ssl']) =>
    new PgClient({
      host,
      port,
      database: databaseOverride || conn.database || 'postgres',
      user: conn.username || 'postgres',
      password: secrets.password,
      ssl,
      connectionTimeoutMillis: 10_000,
    });
  let client = makeClient(mode === 'disable' ? false : sslOptions());
  try {
    try {
      await client.connect();
    } catch (err) {
      // "prefer": the server has no SSL at all, so a plain connection is the only option.
      if (mode === 'prefer' && /does not support SSL/i.test(err instanceof Error ? err.message : '')) {
        await client.end().catch(() => {});
        client = makeClient(false);
        await client.connect();
      } else throw err;
    }
    if (conn.readOnly) {
      await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
    }
    return await fn(client);
  } catch (err) {
    throw new Error(withSslHint(redactSecrets(err instanceof Error ? err.message : String(err), secrets), mode));
  } finally {
    await client.end().catch(() => {});
    if (tunnel) await tunnel.close().catch(() => {});
  }
}
/** pg_hba.conf says "no encryption" when the server only accepts SSL (hostssl) from this client. */
export function withSslHint(message: string, mode: string): string {
  if (mode === 'disable' && /pg_hba\.conf/i.test(message) && /no encryption/i.test(message)) {
    return `${message}. The server only accepts encrypted connections from this host: open the connection, set SSL Mode to "Prefer" or "Require", and test again.`;
  }
  return message;
}
export const postgresDriver: DbDriver = {
  async testConnection(conn, secrets): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const version = await withPgClient(conn, secrets, undefined, async (client) => {
        const res = await client.query<{ version: string }>('SELECT version() AS version');
        return res.rows[0]?.version?.split(',')[0] ?? 'PostgreSQL';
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
    return withPgClient(conn, secrets, undefined, async (client) => {
      const res = await client.query<{ datname: string }>(
        'SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname ASC',
      );
      return res.rows.map((r) => ({
        id: `${conn.id}:db:${r.datname}`,
        connectionId: conn.id,
        type: 'database',
        name: r.datname,
        database: r.datname,
        hasChildren: true,
      }));
    });
  },

  async listSchemas(conn, secrets, database): Promise<NavigatorNode[]> {
    return withPgClient(conn, secrets, database, async (client) => {
      const res = await client.query<{ schema_name: string }>(
        `SELECT schema_name FROM information_schema.schemata
         WHERE schema_name NOT LIKE 'pg_toast%' AND schema_name NOT LIKE 'pg_temp%'
         ORDER BY CASE WHEN schema_name = 'public' THEN 0 ELSE 1 END, schema_name ASC`,
      );
      return res.rows.map((r) => ({
        id: `${conn.id}:schema:${database}:${r.schema_name}`,
        connectionId: conn.id,
        type: 'schema',
        name: r.schema_name,
        database,
        schema: r.schema_name,
        hasChildren: true,
      }));
    });
  },

  async listCategoryItems(
    conn,
    secrets,
    database,
    schema,
    category: NavigatorCategory,
  ): Promise<NavigatorNode[]> {
    return withPgClient(conn, secrets, database, async (client) => {
      if (category === 'tables' || category === 'views') {
        const tableType = category === 'tables' ? 'BASE TABLE' : 'VIEW';
        const res = await client.query<{ table_name: string }>(
          `SELECT table_name FROM information_schema.tables
           WHERE table_schema = $1 AND table_type = $2
           ORDER BY table_name ASC`,
          [schema, tableType],
        );
        return res.rows.map((r) => ({
          id: `${conn.id}:${category}:${database}:${schema}:${r.table_name}`,
          connectionId: conn.id,
          type: category === 'tables' ? 'table' : 'view',
          name: r.table_name,
          database,
          schema,
          hasChildren: false,
        }));
      }

      if (category === 'indexes') {
        const res = await client.query<{ indexname: string; tablename: string }>(
          `SELECT indexname, tablename FROM pg_indexes
           WHERE schemaname = $1 ORDER BY indexname ASC`,
          [schema],
        );
        return res.rows.map((r) => ({
          id: `${conn.id}:indexes:${database}:${schema}:${r.indexname}`,
          connectionId: conn.id,
          type: 'index',
          name: r.indexname,
          database,
          schema,
          hasChildren: false,
          meta: `on ${r.tablename}`,
        }));
      }

      const res = await client.query<{ routine_name: string }>(
        `SELECT routine_name FROM information_schema.routines
         WHERE routine_schema = $1 ORDER BY routine_name ASC`,
        [schema],
      );
      return res.rows.map((r) => ({
        id: `${conn.id}:functions:${database}:${schema}:${r.routine_name}`,
        connectionId: conn.id,
        type: 'function',
        name: r.routine_name,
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

    return withPgClient(conn, secrets, req.database, async (client) => {
      if (req.schema) {
        const safeSchema = req.schema.replace(/"/g, '""');
        await client.query(`SET search_path TO "${safeSchema}", public`);
      }

      const pidRes = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const backendPid = pidRes.rows[0]?.pid;

      const onAbort = () => {
        if (!backendPid) return;
        // Fire-and-forget cancel on a separate connection
        void withPgClient(conn, secrets, req.database, async (cancelClient) => {
          await cancelClient.query('SELECT pg_cancel_backend($1)', [backendPid]);
        }).catch(() => {});
      };

      if (signal?.aborted) {
        throw new Error('Query cancelled.');
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        const sql = req.explain ? `EXPLAIN (FORMAT TEXT) ${req.sql}` : req.sql;
        const result = await client.query(sql);
        const rows = (result.rows ?? []) as Record<string, unknown>[];
        const truncated = rows.length > limit;
        const sliced = truncated ? rows.slice(0, limit) : rows;
        const columns = (result.fields ?? []).map((f) => ({ name: f.name, dataType: String(f.dataTypeID) }));
        return {
          queryId,
          columns,
          rows: sliced,
          rowCount: sliced.length,
          affectedRows: result.rowCount ?? undefined,
          durationMs: Date.now() - start,
          truncated,
          command: result.command,
          explainPlan: req.explain ? sliced.map((r) => Object.values(r).join(' ')).join('\n') : undefined,
        };
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    });
  },

  async getAutocompleteSchema(conn, secrets, database): Promise<SchemaAutocompleteData> {
    return withPgClient(conn, secrets, database, async (client) => {
      const res = await client.query<{ table_schema: string; table_name: string; column_name: string }>(
        `SELECT table_schema, table_name, column_name
         FROM information_schema.columns
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
         ORDER BY table_schema, table_name, ordinal_position
         LIMIT 5000`,
      );
      const tableSet = new Set<string>();
      const columnsByTable: Record<string, string[]> = {};
      for (const r of res.rows) {
        const key = r.table_schema === 'public' ? r.table_name : `${r.table_schema}.${r.table_name}`;
        tableSet.add(key);
        if (!columnsByTable[key]) columnsByTable[key] = [];
        columnsByTable[key].push(r.column_name);
      }
      return { tables: Array.from(tableSet), columnsByTable };
    });
  },
};
