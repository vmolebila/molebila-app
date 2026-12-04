export interface SecretEnvironment {
  slug: string;
  name: string;
}

export interface SecretVersion {
  version: number;
  value: string;
  comment?: string;
  updatedAt: string;
  actor: string;
}

export interface SecretItem {
  id: string;
  key: string;
  value: string;
  comment: string;
  tags: string[];
  environment: string;
  path: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  history: SecretVersion[];
}

export interface SecretFolder {
  id: string;
  name: string;
  path: string;
  environment: string;
  createdAt: string;
}

export interface SecretAuditLog {
  id: string;
  timestamp: string;
  actor: string;
  action:
    | 'project.create'
    | 'project.rename'
    | 'env.create'
    | 'env.delete'
    | 'folder.create'
    | 'folder.delete'
    | 'secret.create'
    | 'secret.update'
    | 'secret.delete'
    | 'secret.rollback'
    | 'secret.import'
    | 'secret.export';
  environment?: string;
  path?: string;
  target?: string;
  detail: string;
}

export interface SecretProjectSummary {
  id: string;
  name: string;
  description: string;
  environments: SecretEnvironment[];
  secretCount: number;
  updatedAt: string;
}

export interface SecretProject extends SecretProjectSummary {
  schemaVersion: 1;
  createdAt: string;
  folders: SecretFolder[];
  secrets: SecretItem[];
  auditLogs: SecretAuditLog[];
}

export function normalizeFolderPath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!cleaned || cleaned === '/') return '/';
  const withLead = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  return withLead.length > 1 && withLead.endsWith('/') ? withLead.slice(0, -1) : withLead;
}

export function slugifyEnv(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

/** Parse `.env` text into key/value pairs (supports comments, `export `, single/double quotes). */
export function parseDotEnv(content: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = stripped.indexOf('=');
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) continue;
    let val = stripped.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      const quote = val[0];
      val = val.slice(1, -1);
      if (quote === '"') {
        val = val.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    } else {
      const hashIdx = val.indexOf(' #');
      if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
    }
    out.push({ key, value: val });
  }
  return out;
}

/** Format secrets as a `.env` file string. */
export function formatDotEnv(secrets: Pick<SecretItem, 'key' | 'value' | 'comment'>[]): string {
  return secrets
    .map((s) => {
      const needsQuotes = /[\s#"'\\]/.test(s.value) || s.value.includes('\n');
      const escaped = needsQuotes
        ? `"${s.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
        : s.value;
      const comment = s.comment ? `# ${s.comment.replace(/\r?\n/g, ' ')}\n` : '';
      return `${comment}${s.key}=${escaped}`;
    })
    .join('\n');
}

/**
 * Resolve Infisical-style `${KEY}` or `${env.KEY}` references within a project's secrets.
 * Protects against cycles with a visited set.
 */
export function resolveSecretValue(
  secret: Pick<SecretItem, 'key' | 'value' | 'environment' | 'path'>,
  allSecrets: Pick<SecretItem, 'key' | 'value' | 'environment' | 'path'>[],
  visited = new Set<string>(),
): { resolved: string; hasRefs: boolean; unresolved: string[] } {
  const unresolved: string[] = [];
  let hasRefs = false;
  const selfId = `${secret.environment}:${secret.path}:${secret.key}`;
  const nextVisited = new Set(visited);
  nextVisited.add(selfId);

  const resolved = secret.value.replace(/\$\{([A-Za-z0-9_.-]+(?:\.[A-Za-z0-9_.-]+)?)\}/g, (full, expr: string) => {
    hasRefs = true;
    let targetEnv = secret.environment;
    let targetKey = expr;
    const dot = expr.indexOf('.');
    if (dot > 0) {
      targetEnv = expr.slice(0, dot);
      targetKey = expr.slice(dot + 1);
    }
    const match =
      allSecrets.find((s) => s.environment === targetEnv && s.path === secret.path && s.key === targetKey) ??
      allSecrets.find((s) => s.environment === targetEnv && s.path === '/' && s.key === targetKey);
    if (!match) {
      unresolved.push(expr);
      return full;
    }
    const targetId = `${match.environment}:${match.path}:${match.key}`;
    if (nextVisited.has(targetId)) {
      unresolved.push(`${expr} (cycle)`);
      return full;
    }
    const sub = resolveSecretValue(match, allSecrets, nextVisited);
    unresolved.push(...sub.unresolved);
    return sub.resolved;
  });

  return { resolved, hasRefs, unresolved };
}
