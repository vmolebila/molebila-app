import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ENV_TYPE_DEFAULTS,
  type ConnectionEnvType,
  type ConnectionFolder,
  type DbConnection,
  type DbConnectionInput,
  type DbDriverType,
  type LiteDbaProject,
  type QueryHistoryEntry,
  type SavedScript,
} from '../../../shared/litedba.js';
import { CredentialVault, type ConnectionSecrets } from './vault.js';

const DEFAULT_PROJECT_ID = 'default';

export class LiteDbaStore {
  private db: DatabaseSync;
  private vault: CredentialVault;

  constructor(private readonly baseDir: string) {
    mkdirSync(baseDir, { recursive: true });
    this.vault = new CredentialVault(baseDir);
    this.db = new DatabaseSync(path.join(baseDir, 'litedba.sqlite'));
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.ensureDefaultProject();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        settings_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        driver TEXT NOT NULL,
        original_driver TEXT,
        env_type TEXT NOT NULL,
        color TEXT,
        confirm_before_write INTEGER NOT NULL DEFAULT 0,
        read_only INTEGER NOT NULL DEFAULT 0,
        host TEXT,
        port INTEGER,
        database_name TEXT,
        username TEXT,
        ssl_json TEXT,
        ssh_json TEXT,
        properties_json TEXT,
        disabled INTEGER NOT NULL DEFAULT 0,
        raw_json TEXT,
        secrets_enc TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS saved_scripts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        folder_path TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
        sql_text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS query_history (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        connection_id TEXT NOT NULL,
        connection_name TEXT NOT NULL,
        sql_text TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        row_count INTEGER NOT NULL,
        status TEXT NOT NULL,
        error_text TEXT,
        executed_at INTEGER NOT NULL
      );
    `);
  }

  private ensureDefaultProject() {
    const row = this.db.prepare('SELECT id FROM projects WHERE id = ?').get(DEFAULT_PROJECT_ID) as { id: string } | undefined;
    if (!row) {
      const now = Date.now();
      this.db
        .prepare('INSERT INTO projects (id, name, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(
          DEFAULT_PROJECT_ID,
          'Default Workspace',
          JSON.stringify({ defaultRowLimit: 500, autoRefreshSec: 5 }),
          now,
          now,
        );
    }
  }

  close() {
    this.db.close();
  }

  // --- Projects ---
  listProjects(): LiteDbaProject[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      settings: JSON.parse(String(r.settings_json)),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  // --- Folders ---
  listFolders(projectId = DEFAULT_PROJECT_ID): ConnectionFolder[] {
    const rows = this.db
      .prepare('SELECT * FROM folders WHERE project_id = ? ORDER BY sort_order ASC, name ASC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      parentId: r.parent_id ? String(r.parent_id) : null,
      name: String(r.name),
      sortOrder: Number(r.sort_order),
    }));
  }

  createFolder(name: string, parentId: string | null = null, projectId = DEFAULT_PROJECT_ID): ConnectionFolder {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO folders (id, project_id, parent_id, name, sort_order) VALUES (?, ?, ?, ?, 0)')
      .run(id, projectId, parentId, name.trim());
    return { id, projectId, parentId, name: name.trim(), sortOrder: 0 };
  }

  deleteFolder(id: string) {
    this.db.prepare('DELETE FROM folders WHERE id = ?').run(id);
  }

  // --- Connections ---
  private mapConnection(row: Record<string, unknown>): DbConnection {
    const secrets = this.vault.decrypt(row.secrets_enc ? String(row.secrets_enc) : null);
    const ssh = row.ssh_json ? JSON.parse(String(row.ssh_json)) : undefined;
    if (ssh) {
      ssh.hasPassword = Boolean(secrets.sshPassword);
      ssh.hasPrivateKey = Boolean(secrets.sshPrivateKey);
      ssh.hasPassphrase = Boolean(secrets.sshPassphrase);
    }
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      folderId: row.folder_id ? String(row.folder_id) : null,
      name: String(row.name),
      driver: String(row.driver) as DbDriverType,
      originalDriver: row.original_driver ? String(row.original_driver) : undefined,
      envType: String(row.env_type) as ConnectionEnvType,
      color: row.color ? String(row.color) : undefined,
      confirmBeforeWrite: Boolean(row.confirm_before_write),
      readOnly: Boolean(row.read_only),
      host: row.host ? String(row.host) : undefined,
      port: row.port !== null && row.port !== undefined ? Number(row.port) : undefined,
      database: row.database_name ? String(row.database_name) : undefined,
      username: row.username ? String(row.username) : undefined,
      hasPassword: Boolean(secrets.password),
      ssl: row.ssl_json ? JSON.parse(String(row.ssl_json)) : undefined,
      ssh,
      properties: row.properties_json ? JSON.parse(String(row.properties_json)) : undefined,
      disabled: Boolean(row.disabled),
      raw: row.raw_json ? JSON.parse(String(row.raw_json)) : undefined,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  listConnections(projectId = DEFAULT_PROJECT_ID): DbConnection[] {
    const rows = this.db
      .prepare('SELECT * FROM connections WHERE project_id = ? ORDER BY name ASC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapConnection(r));
  }

  getConnection(id: string): DbConnection | null {
    const row = this.db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapConnection(row) : null;
  }

  getConnectionWithSecrets(id: string): { connection: DbConnection; secrets: ConnectionSecrets } | null {
    const row = this.db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const connection = this.mapConnection(row);
    const secrets = this.vault.decrypt(row.secrets_enc ? String(row.secrets_enc) : null);
    return { connection, secrets };
  }

  createConnection(input: DbConnectionInput): DbConnection {
    const id = randomUUID();
    const now = Date.now();
    const projectId = input.projectId || DEFAULT_PROJECT_ID;
    const envType: ConnectionEnvType = input.envType || 'dev';
    const envDefaults = ENV_TYPE_DEFAULTS[envType];
    const confirmBeforeWrite =
      input.confirmBeforeWrite !== undefined ? input.confirmBeforeWrite : envDefaults.confirmBeforeWrite;

    const secrets: ConnectionSecrets = {};
    if (input.password) secrets.password = input.password;
    if (input.ssh?.password) secrets.sshPassword = input.ssh.password;
    if (input.ssh?.privateKey) secrets.sshPrivateKey = input.ssh.privateKey;
    if (input.ssh?.passphrase) secrets.sshPassphrase = input.ssh.passphrase;

    const sshMeta = input.ssh
      ? {
          enabled: Boolean(input.ssh.enabled),
          host: input.ssh.host,
          port: input.ssh.port,
          username: input.ssh.username,
          authMethod: input.ssh.authMethod,
        }
      : null;

    this.db
      .prepare(
        `INSERT INTO connections (
          id, project_id, folder_id, name, driver, original_driver, env_type, color,
          confirm_before_write, read_only, host, port, database_name, username,
          ssl_json, ssh_json, properties_json, disabled, raw_json, secrets_enc, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        input.folderId ?? null,
        input.name.trim(),
        input.driver,
        input.originalDriver ?? null,
        envType,
        input.color ?? envDefaults.color,
        confirmBeforeWrite ? 1 : 0,
        input.readOnly ? 1 : 0,
        input.host ?? null,
        input.port ?? null,
        input.database ?? null,
        input.username ?? null,
        input.ssl ? JSON.stringify(input.ssl) : null,
        sshMeta ? JSON.stringify(sshMeta) : null,
        input.properties ? JSON.stringify(input.properties) : null,
        input.disabled ? 1 : 0,
        input.raw ? JSON.stringify(input.raw) : null,
        Object.keys(secrets).length > 0 ? this.vault.encrypt(secrets) : null,
        now,
        now,
      );

    return this.getConnection(id)!;
  }

  updateConnection(id: string, input: Partial<DbConnectionInput>): DbConnection | null {
    const existingRow = this.db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existingRow) return null;
    const existing = this.mapConnection(existingRow);
    const existingSecrets = this.vault.decrypt(existingRow.secrets_enc ? String(existingRow.secrets_enc) : null);

    const nextSecrets: ConnectionSecrets = { ...existingSecrets };
    if (input.clearPassword) delete nextSecrets.password;
    else if (input.password !== undefined && input.password !== '') nextSecrets.password = input.password;

    if (input.ssh?.clearSecrets) {
      delete nextSecrets.sshPassword;
      delete nextSecrets.sshPrivateKey;
      delete nextSecrets.sshPassphrase;
    } else if (input.ssh) {
      if (input.ssh.password) nextSecrets.sshPassword = input.ssh.password;
      if (input.ssh.privateKey) nextSecrets.sshPrivateKey = input.ssh.privateKey;
      if (input.ssh.passphrase) nextSecrets.sshPassphrase = input.ssh.passphrase;
    }

    const nextEnv = input.envType ?? existing.envType;
    const sshMeta =
      input.ssh !== undefined
        ? {
            enabled: Boolean(input.ssh.enabled),
            host: input.ssh.host,
            port: input.ssh.port,
            username: input.ssh.username,
            authMethod: input.ssh.authMethod,
          }
        : existing.ssh ?? null;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE connections SET
          folder_id = ?, name = ?, driver = ?, original_driver = ?, env_type = ?, color = ?,
          confirm_before_write = ?, read_only = ?, host = ?, port = ?, database_name = ?, username = ?,
          ssl_json = ?, ssh_json = ?, properties_json = ?, disabled = ?, raw_json = ?, secrets_enc = ?, updated_at = ?
        WHERE id = ?`,
      )
      .run(
        input.folderId !== undefined ? input.folderId : existing.folderId,
        input.name !== undefined ? input.name.trim() : existing.name,
        input.driver ?? existing.driver,
        input.originalDriver !== undefined ? input.originalDriver : existing.originalDriver ?? null,
        nextEnv,
        input.color !== undefined ? input.color : existing.color ?? ENV_TYPE_DEFAULTS[nextEnv].color,
        (input.confirmBeforeWrite ?? existing.confirmBeforeWrite) ? 1 : 0,
        (input.readOnly ?? existing.readOnly) ? 1 : 0,
        input.host !== undefined ? input.host : existing.host ?? null,
        input.port !== undefined ? input.port : existing.port ?? null,
        input.database !== undefined ? input.database : existing.database ?? null,
        input.username !== undefined ? input.username : existing.username ?? null,
        input.ssl !== undefined ? (input.ssl ? JSON.stringify(input.ssl) : null) : existing.ssl ? JSON.stringify(existing.ssl) : null,
        sshMeta ? JSON.stringify(sshMeta) : null,
        input.properties !== undefined ? JSON.stringify(input.properties) : existing.properties ? JSON.stringify(existing.properties) : null,
        (input.disabled ?? existing.disabled) ? 1 : 0,
        input.raw !== undefined ? JSON.stringify(input.raw) : existing.raw ? JSON.stringify(existing.raw) : null,
        Object.keys(nextSecrets).length > 0 ? this.vault.encrypt(nextSecrets) : null,
        now,
        id,
      );

    return this.getConnection(id);
  }

  duplicateConnection(id: string): DbConnection | null {
    const existing = this.getConnectionWithSecrets(id);
    if (!existing) return null;
    const { connection, secrets } = existing;
    return this.createConnection({
      projectId: connection.projectId,
      folderId: connection.folderId,
      name: `${connection.name} (Copy)`,
      driver: connection.driver,
      originalDriver: connection.originalDriver,
      envType: connection.envType,
      color: connection.color,
      confirmBeforeWrite: connection.confirmBeforeWrite,
      readOnly: connection.readOnly,
      host: connection.host,
      port: connection.port,
      database: connection.database,
      username: connection.username,
      password: secrets.password,
      ssl: connection.ssl,
      ssh: connection.ssh
        ? {
            ...connection.ssh,
            password: secrets.sshPassword,
            privateKey: secrets.sshPrivateKey,
            passphrase: secrets.sshPassphrase,
          }
        : undefined,
      properties: connection.properties,
      disabled: connection.disabled,
      raw: connection.raw,
    });
  }

  deleteConnection(id: string) {
    this.db.prepare('DELETE FROM connections WHERE id = ?').run(id);
  }

  // --- Saved Scripts ---
  listScripts(projectId = DEFAULT_PROJECT_ID): SavedScript[] {
    const rows = this.db
      .prepare('SELECT * FROM saved_scripts WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      folderPath: String(r.folder_path),
      name: String(r.name),
      connectionId: r.connection_id ? String(r.connection_id) : null,
      sql: String(r.sql_text),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  saveScript(input: { id?: string; projectId?: string; folderPath?: string; name: string; connectionId?: string | null; sql: string }): SavedScript {
    const now = Date.now();
    const projectId = input.projectId || DEFAULT_PROJECT_ID;
    if (input.id) {
      const existing = this.db.prepare('SELECT id FROM saved_scripts WHERE id = ?').get(input.id);
      if (existing) {
        this.db
          .prepare('UPDATE saved_scripts SET folder_path = ?, name = ?, connection_id = ?, sql_text = ?, updated_at = ? WHERE id = ?')
          .run(input.folderPath ?? '', input.name.trim(), input.connectionId ?? null, input.sql, now, input.id);
        return this.listScripts(projectId).find((s) => s.id === input.id)!;
      }
    }
    const id = input.id || randomUUID();
    this.db
      .prepare(
        'INSERT INTO saved_scripts (id, project_id, folder_path, name, connection_id, sql_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, projectId, input.folderPath ?? '', input.name.trim(), input.connectionId ?? null, input.sql, now, now);
    return this.listScripts(projectId).find((s) => s.id === id)!;
  }

  deleteScript(id: string) {
    this.db.prepare('DELETE FROM saved_scripts WHERE id = ?').run(id);
  }

  // --- Query History ---
  addHistory(entry: Omit<QueryHistoryEntry, 'id' | 'executedAt'>): QueryHistoryEntry {
    const id = randomUUID();
    const executedAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO query_history (id, project_id, connection_id, connection_name, sql_text, duration_ms, row_count, status, error_text, executed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        entry.projectId || DEFAULT_PROJECT_ID,
        entry.connectionId,
        entry.connectionName,
        entry.sql,
        entry.durationMs,
        entry.rowCount,
        entry.status,
        entry.error ?? null,
        executedAt,
      );
    // Keep latest 500 history entries per project
    this.db
      .prepare(
        `DELETE FROM query_history WHERE project_id = ? AND id NOT IN (
          SELECT id FROM query_history WHERE project_id = ? ORDER BY executed_at DESC LIMIT 500
        )`,
      )
      .run(entry.projectId || DEFAULT_PROJECT_ID, entry.projectId || DEFAULT_PROJECT_ID);
    return { id, executedAt, ...entry };
  }

  listHistory(projectId = DEFAULT_PROJECT_ID, limit = 100): QueryHistoryEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM query_history WHERE project_id = ? ORDER BY executed_at DESC LIMIT ?')
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      connectionId: String(r.connection_id),
      connectionName: String(r.connection_name),
      sql: String(r.sql_text),
      durationMs: Number(r.duration_ms),
      rowCount: Number(r.row_count),
      status: String(r.status) as QueryHistoryEntry['status'],
      error: r.error_text ? String(r.error_text) : undefined,
      executedAt: Number(r.executed_at),
    }));
  }
}
