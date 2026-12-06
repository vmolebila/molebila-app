import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type {
  ConnectionTestResult,
  DbConnection,
  NavigatorNode,
  SqlQueryRequest,
  SqlQueryResult,
} from '../../../shared/litedba.js';
import type { ConnectionSecrets } from '../storage/vault.js';
import type { DbDriver, NavigatorCategory, SchemaAutocompleteData } from './types.js';

function openSqlite(conn: DbConnection, forceReadOnly = false): DatabaseSync {
  const filePath = conn.database || conn.host || '';
  if (!filePath) throw new Error('SQLite database file path is required.');
  if (filePath !== ':memory:' && !existsSync(filePath)) {
    throw new Error(`SQLite file not found: ${filePath}`);
  }
  const db = new DatabaseSync(filePath, { readOnly: forceReadOnly || conn.readOnly });
  if (forceReadOnly || conn.readOnly) {
    db.exec('PRAGMA query_only = ON;');
  }
  return db;
}

export const sqliteDriver: DbDriver = {
  async testConnection(conn: DbConnection): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const db = openSqlite(conn, true);
      try {
        const row = db.prepare('SELECT sqlite_version() AS version').get() as { version: string };
        return {
          ok: true,
          latencyMs: Date.now() - start,
          serverVersion: `SQLite ${row.version}`,
        };
      } finally {
        db.close();
      }
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },

  async listDatabases(conn: DbConnection): Promise<NavigatorNode[]> {
    return [
      {
        id: `${conn.id}:db:main`,
        connectionId: conn.id,
        type: 'database',
        name: 'main',
        database: 'main',
        hasChildren: true,
      },
    ];
  },

  async listSchemas(conn: DbConnection, _secrets: ConnectionSecrets, database: string): Promise<NavigatorNode[]> {
    return [
      {
        id: `${conn.id}:schema:${database}:main`,
        connectionId: conn.id,
        type: 'schema',
        name: 'main',
        database,
        schema: 'main',
        hasChildren: true,
      },
    ];
  },

  async listCategoryItems(
    conn: DbConnection,
    _secrets: ConnectionSecrets,
    database: string,
    schema: string,
    category: NavigatorCategory,
  ): Promise<NavigatorNode[]> {
    const db = openSqlite(conn, true);
    try {
      const typeMap: Record<NavigatorCategory, string | null> = {
        tables: 'table',
        views: 'view',
        indexes: 'index',
        functions: null,
      };
      const sqliteType = typeMap[category];
      if (!sqliteType) return [];
      const rows = db
        .prepare(
          "SELECT name, tbl_name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
        )
        .all(sqliteType) as Array<{ name: string; tbl_name: string }>;

      return rows.map((r) => ({
        id: `${conn.id}:${category}:${database}:${schema}:${r.name}`,
        connectionId: conn.id,
        type: category === 'tables' ? 'table' : category === 'views' ? 'view' : 'index',
        name: r.name,
        database,
        schema,
        hasChildren: false,
        meta: category === 'indexes' ? `on ${r.tbl_name}` : undefined,
      }));
    } finally {
      db.close();
    }
  },

  async executeQuery(
    conn: DbConnection,
    _secrets: ConnectionSecrets,
    req: SqlQueryRequest,
    signal?: AbortSignal,
  ): Promise<SqlQueryResult> {
    const start = Date.now();
    const queryId = req.queryId || randomUUID();
    if (signal?.aborted) throw new Error('Query cancelled.');

    const db = openSqlite(conn, false);
    try {
      const rawSql = req.sql.trim();
      const sql = req.explain ? `EXPLAIN QUERY PLAN ${rawSql}` : rawSql;
      const limit = req.limit ?? 500;
      const stmt = db.prepare(sql);

      // Try reading rows if statement returns columns; otherwise run()
      const cols = stmt.columns();
      if (cols.length > 0) {
        const allRows = stmt.all() as Record<string, unknown>[];
        const truncated = allRows.length > limit;
        const sliced = truncated ? allRows.slice(0, limit) : allRows;
        return {
          queryId,
          columns: cols.map((c) => ({ name: c.name, dataType: c.type ?? undefined })),
          rows: sliced,
          rowCount: sliced.length,
          durationMs: Date.now() - start,
          truncated,
          explainPlan: req.explain
            ? sliced.map((r) => Object.values(r).join(' | ')).join('\n')
            : undefined,
        };
      }

      const info = stmt.run();
      return {
        queryId,
        columns: [],
        rows: [],
        rowCount: 0,
        affectedRows: Number(info.changes ?? 0),
        durationMs: Date.now() - start,
        command: 'OK',
      };
    } finally {
      db.close();
    }
  },

  async getAutocompleteSchema(conn: DbConnection): Promise<SchemaAutocompleteData> {
    const db = openSqlite(conn, true);
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string }>;
      const columnsByTable: Record<string, string[]> = {};
      for (const t of tables) {
        const escaped = t.name.replace(/"/g, '""');
        const cols = db.prepare(`PRAGMA table_info("${escaped}")`).all() as Array<{ name: string }>;
        columnsByTable[t.name] = cols.map((c) => c.name);
      }
      return {
        tables: tables.map((t) => t.name),
        columnsByTable,
      };
    } finally {
      db.close();
    }
  },
};
