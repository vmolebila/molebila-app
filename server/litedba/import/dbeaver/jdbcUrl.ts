export interface JdbcParts {
  host?: string;
  port?: number;
  database?: string;
}

/**
 * Host, port and database from a JDBC URL for the drivers Lite DBA supports.
 * `jdbc:postgresql://h[:p][/db][?…]`, `jdbc:mysql://…`, `jdbc:mariadb://…`, `jdbc:sqlite:<path>`.
 * Returns null when the URL has another shape (multi-host, unknown driver, …).
 */
export function parseJdbcUrl(url: string, kind: 'postgresql' | 'mysql' | 'sqlite'): JdbcParts | null {
  const u = url.trim();
  if (kind === 'sqlite') {
    const m = /^jdbc:sqlite:(.+)$/i.exec(u);
    return m && m[1].trim() ? { database: m[1].trim() } : null;
  }
  const scheme = kind === 'postgresql' ? 'postgresql' : '(?:mysql|mariadb)';
  const m = new RegExp(`^jdbc:${scheme}://(\\[[^\\]]+\\]|[^/:?;,]+)(?::(\\d{1,5}))?(?:/([^?;]*))?(?:[?;].*)?$`, 'i').exec(u);
  if (!m) return null;
  const parts: JdbcParts = { host: m[1].replace(/^\[|\]$/g, '') };
  if (m[2]) {
    const port = Number(m[2]);
    if (!(port > 0 && port < 65536)) return null;
    parts.port = port;
  }
  if (m[3]) {
    try {
      parts.database = decodeURIComponent(m[3]);
    } catch {
      parts.database = m[3];
    }
  }
  return parts;
}
