import type { ConnectionEnvType, DbConnectionInput, DbDriverType, SslConfig } from '../../../../shared/litedba.js';
import { ENV_TYPE_DEFAULTS } from '../../../../shared/litedba.js';
import { parseJdbcUrl } from './jdbcUrl.js';
import type { DbeaverConnection, DbeaverConnectionType } from './parse.js';

type Obj = Record<string, unknown>;
export interface MappedConnection {
  dbeaverId: string;
  folderPath: string | null;
  /** Everything except folderId/projectId. Never contains a password. */
  input: DbConnectionInput;
  warnings: string[];
}

const SECRET_KEY = /password|passwd|pwd|credential|secret|passphrase|token/i;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Deep copy without any secret-looking keys. */
export function sanitize<T>(v: T): T {
  if (Array.isArray(v)) return v.map(sanitize) as T;
  if (!isObj(v)) return v;
  const out: Obj = {};
  for (const [k, val] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = sanitize(val);
  return out as T;
}

export function driverOf(provider: string, driver: string): DbDriverType {
  const p = provider.toLowerCase();
  const d = driver.toLowerCase();
  if (p === 'postgresql' || p === 'postgres') return 'postgresql';
  if (p === 'mysql' || p === 'mariadb') return 'mysql';
  if (p === 'sqlite' || (p === 'generic' && d.includes('sqlite'))) return 'sqlite';
  return 'unsupported';
}

/** `"r,g,b"` -> `#rrggbb`. */
export function rgbToHex(rgb: string | undefined): string | undefined {
  const m = rgb && /^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/.exec(rgb);
  if (!m) return undefined;
  const parts = m.slice(1, 4).map(Number);
  if (parts.some((n) => n > 255)) return undefined;
  return `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

function envOf(typeId: string | undefined, types: Record<string, DbeaverConnectionType>): ConnectionEnvType {
  if (typeId === 'prod' || typeId === 'test' || typeId === 'dev') return typeId;
  if (typeId && types[typeId]?.confirmExecute) return 'prod';
  return 'dev';
}

function sslOf(handlers: Obj, warnings: string[]): SslConfig | undefined {
  for (const id of ['postgre_ssl', 'mysql_ssl', 'openssl', 'ssl']) {
    const h = handlers[id];
    if (!isObj(h) || h.enabled !== true) continue;
    const props = isObj(h.properties) ? h.properties : {};
    const raw = str(props.sslMode) ?? str(props['ssl.mode']) ?? str(props.sslmode);
    let mode: SslConfig['mode'] = 'require';
    if (raw && ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(raw.toLowerCase())) mode = raw.toLowerCase() as SslConfig['mode'];
    else if (!raw && props['ssl.verify.server'] === true) mode = 'verify-full';
    else if (raw && raw.toLowerCase() !== 'require') warnings.push(`SSL mode "${raw}" is not supported; "require" is used.`);
    if (Object.entries(props).some(([k, v]) => /cert|\bca\b|key/i.test(k) && typeof v === 'string' && v.trim())) {
      warnings.push('Select the SSL certificate files again (file paths were kept, contents are not imported).');
    }
    return { mode };
  }
  return undefined;
}

function sshOf(handlers: Obj, warnings: string[]): DbConnectionInput['ssh'] | undefined {
  const h = handlers.ssh_tunnel;
  if (!isObj(h) || h.enabled !== true) return undefined;
  const props = isObj(h.properties) ? h.properties : {};
  const authType = String(props.authType ?? '').toUpperCase();
  const port = Number(props.port);
  const username = str(props.user) ?? str(props.username) ?? str(h.user);
  if (str(props.keyPath)) warnings.push(`Select the SSH private key again (DBeaver used ${str(props.keyPath)}).`);
  if (!username) warnings.push('SSH username is not in the file (DBeaver stores it with the password).');
  return {
    enabled: true,
    host: str(props.host) ?? '',
    port: port > 0 && port < 65536 ? port : 22,
    username: username ?? '',
    authMethod: authType === 'PUBLIC_KEY' ? 'privateKey' : 'password',
  };
}

function propertiesOf(cfg: Obj): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const key of ['provider-properties', 'user-properties', 'properties']) {
    const p = cfg[key];
    if (!isObj(p)) continue;
    for (const [k, v] of Object.entries(p)) if (typeof v === 'string' && !SECRET_KEY.test(k)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** DBeaver connection -> Lite DBA connection input (R4, R5, R6). Passwords are never read. */
export function mapConnection(c: DbeaverConnection, types: Record<string, DbeaverConnectionType>): MappedConnection {
  const warnings: string[] = [];
  const cfg = c.configuration;
  const handlers = isObj(cfg.handlers) ? cfg.handlers : {};
  const driver = driverOf(c.provider, c.driver);
  const originalDriver = [c.provider, c.driver].filter(Boolean).join('/') || 'unknown';
  const typeId = str(cfg.type);
  const envType = envOf(typeId, types);
  const type = typeId ? types[typeId] : undefined;
  let host = str(cfg.host);
  const portNum = Number(cfg.port);
  let port = str(String(cfg.port ?? '')) && portNum > 0 && portNum < 65536 ? portNum : undefined;
  let database = str(cfg.database);
  let disabled = false;
  const url = str(cfg.url);
  if (driver !== 'unsupported' && url && (cfg.configurationType === 'URL' || (!host && !database))) {
    const parts = parseJdbcUrl(url, driver);
    if (parts) {
      host = parts.host ?? host;
      port = parts.port ?? port;
      database = parts.database ?? database;
    } else {
      disabled = true;
      warnings.push('Could not read JDBC URL; the connection was imported disabled.');
    }
  }
  if (driver === 'postgresql') port ??= 5432;
  if (driver === 'mysql') port ??= 3306;
  if (driver === 'sqlite') {
    host = undefined;
    port = undefined;
  }
  if (driver === 'unsupported') {
    disabled = true;
    warnings.push(`Unsupported driver ${originalDriver}; imported disabled.`);
  }
  const username = str(cfg.user);
  if (!username && driver !== 'sqlite' && driver !== 'unsupported') warnings.push('Username is not in the file (DBeaver stores it with the password).');
  const ssl = driver === 'sqlite' ? undefined : sslOf(handlers, warnings);
  const ssh = driver === 'sqlite' ? undefined : sshOf(handlers, warnings);
  const input: DbConnectionInput = {
    name: c.name,
    driver,
    originalDriver,
    envType,
    color: rgbToHex(type?.color) ?? ENV_TYPE_DEFAULTS[envType].color,
    confirmBeforeWrite: type?.confirmExecute ?? ENV_TYPE_DEFAULTS[envType].confirmBeforeWrite,
    readOnly: c.readOnly,
    disabled,
    raw: sanitize(c.raw),
    source: { dbeaverId: c.id, dbeaverProject: '' },
    notes: warnings.length ? [...warnings] : undefined,
  };
  if (host) input.host = host;
  if (port) input.port = port;
  if (database) input.database = database;
  if (username) input.username = username;
  if (ssl) input.ssl = ssl;
  if (ssh) input.ssh = ssh;
  const properties = propertiesOf(cfg);
  if (properties) input.properties = properties;
  return { dbeaverId: c.id, folderPath: c.folder, input, warnings: warnings.map((w) => `${c.name}: ${w}`) };
}
