import { useState } from 'react';
import {
  ENV_TYPE_DEFAULTS,
  type ConnectionEnvType,
  type ConnectionFolder,
  type ConnectionTestResult,
  type DbConnection,
  type DbConnectionInput,
  type DbDriverType,
  type SslConfig,
} from '../../../shared/litedba';
import { folderLabels } from '../../lib/liteDbaFolders';
import { liteDbaApi } from '../../lib/liteDbaApi';

interface Props {
  initial?: DbConnection | null;
  folders: ConnectionFolder[];
  onClose: () => void;
  onSaved: (conn: DbConnection) => void;
  /** Project for new connections. */
  projectId?: string;
  /** Focus the password field on open ("Password needed" hint). */
  focusPassword?: boolean;
}

const DEFAULT_PORTS: Record<DbDriverType, number | undefined> = {
  postgresql: 5432,
  mysql: 3306,
  sqlite: undefined,
  unsupported: undefined,
};

export default function ConnectionModal({ initial, folders, onClose, onSaved, projectId, focusPassword }: Props) {
  const labels = folderLabels(folders);
  const [name, setName] = useState(initial?.name ?? '');
  const [driver, setDriver] = useState<DbDriverType>(initial?.driver ?? 'postgresql');
  const [folderId, setFolderId] = useState<string>(initial?.folderId ?? '');
  const [envType, setEnvType] = useState<ConnectionEnvType>(initial?.envType ?? 'dev');
  const [confirmBeforeWrite, setConfirmBeforeWrite] = useState<boolean>(
    initial?.confirmBeforeWrite ?? ENV_TYPE_DEFAULTS[initial?.envType ?? 'dev'].confirmBeforeWrite,
  );
  const [readOnly, setReadOnly] = useState<boolean>(initial?.readOnly ?? false);

  const [host, setHost] = useState(initial?.host ?? '127.0.0.1');
  const [port, setPort] = useState<string>(initial?.port ? String(initial.port) : '5432');
  const [database, setDatabase] = useState(initial?.database ?? (driver === 'sqlite' ? '' : 'postgres'));
  const [username, setUsername] = useState(initial ? initial.username ?? '' : 'postgres');
  const [password, setPassword] = useState('');

  const [showSsl, setShowSsl] = useState(Boolean(initial?.ssl && initial.ssl.mode !== 'disable'));
  const [sslMode, setSslMode] = useState<SslConfig['mode']>(initial?.ssl?.mode ?? 'disable');

  const [showSsh, setShowSsh] = useState(Boolean(initial?.ssh?.enabled));
  const [sshEnabled, setSshEnabled] = useState(Boolean(initial?.ssh?.enabled));
  const [sshHost, setSshHost] = useState(initial?.ssh?.host ?? '');
  const [sshPort, setSshPort] = useState(String(initial?.ssh?.port ?? 22));
  const [sshUsername, setSshUsername] = useState(initial?.ssh?.username ?? '');
  const [sshAuthMethod, setSshAuthMethod] = useState<'password' | 'privateKey'>(initial?.ssh?.authMethod ?? 'password');
  const [sshPassword, setSshPassword] = useState('');
  const [sshPrivateKey, setSshPrivateKey] = useState('');

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDriverChange = (next: DbDriverType) => {
    setDriver(next);
    const defPort = DEFAULT_PORTS[next];
    if (defPort) setPort(String(defPort));
    if (next === 'postgresql' && (!database || database === 'mysql')) setDatabase('postgres');
    if (next === 'mysql' && database === 'postgres') setDatabase('');
  };

  const handleEnvChange = (next: ConnectionEnvType) => {
    setEnvType(next);
    setConfirmBeforeWrite(ENV_TYPE_DEFAULTS[next].confirmBeforeWrite);
  };

  const buildPayload = (): DbConnectionInput => ({
    name: name.trim(),
    driver,
    folderId: folderId || null,
    envType,
    // Keep a custom colour (e.g. from DBeaver) unless the environment changes.
    color: initial?.color && envType === initial.envType ? initial.color : ENV_TYPE_DEFAULTS[envType].color,
    // Unsupported connections stay disabled; saving any other driver enables the connection.
    disabled: driver === 'unsupported',
    confirmBeforeWrite,
    readOnly,
    host: driver === 'sqlite' ? undefined : host.trim(),
    port: driver === 'sqlite' ? undefined : Number(port) || DEFAULT_PORTS[driver],
    database: database.trim() || undefined,
    username: driver === 'sqlite' ? undefined : username.trim(),
    password: password || undefined,
    ssl: driver === 'sqlite' ? undefined : { mode: sslMode },
    ssh:
      driver === 'sqlite' || !sshEnabled
        ? undefined
        : {
            enabled: true,
            host: sshHost.trim(),
            port: Number(sshPort) || 22,
            username: sshUsername.trim(),
            authMethod: sshAuthMethod,
            password: sshPassword || undefined,
            privateKey: sshPrivateKey || undefined,
          },
  });

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const res = await liteDbaApi.testConnectionPayload({ ...buildPayload(), id: initial?.id });
      setTestResult(res);
    } catch (err) {
      setTestResult({ ok: false, latencyMs: 0, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Connection name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = buildPayload();
      const res = initial
        ? await liteDbaApi.updateConnection(initial.id, payload)
        : await liteDbaApi.createConnection({ ...payload, projectId });
      onSaved(res.connection);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <form
        onSubmit={handleSave}
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-white/15 bg-surface-low p-6 text-slate-200 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <h2 className="font-display text-base font-bold text-white">
            {initial ? 'Edit Connection' : 'New Database Connection'}
          </h2>
          <button type="button" onClick={onClose} className="text-sm text-slate-400 hover:text-white">
            ✕
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          {initial?.notes && initial.notes.length > 0 && (
            <ul className="space-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-warning" data-testid="litedba-conn-notes">
              {initial.notes.map((n) => (
                <li key={n}>• {n}</li>
              ))}
            </ul>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-slate-400">Name *</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Local Postgres"
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-white outline-none focus:border-neon-cyan"
                required
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-slate-400">Driver</span>
              <select
                value={driver}
                onChange={(e) => handleDriverChange(e.target.value as DbDriverType)}
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-white outline-none focus:border-neon-cyan"
              >
                <option value="postgresql">PostgreSQL</option>
                <option value="mysql">MySQL / MariaDB</option>
                <option value="sqlite">SQLite</option>
                {initial?.driver === 'unsupported' && (
                  <option value="unsupported">Unsupported: {initial.originalDriver ?? 'unknown'} (disabled)</option>
                )}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-slate-400">Folder</span>
              <select
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-white outline-none focus:border-neon-cyan"
              >
                <option value="">(Root)</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {labels.get(f.id) ?? f.name}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <span className="mb-1 block text-slate-400">Connection Type</span>
              <div className="flex gap-2">
                {(['dev', 'test', 'prod'] as ConnectionEnvType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleEnvChange(t)}
                    className={`flex-1 rounded-lg border px-2 py-2 font-mono text-[11px] uppercase transition ${
                      envType === t
                        ? 'border-white/50 bg-white/10 text-white'
                        : 'border-white/10 bg-black/30 text-slate-400 hover:text-white'
                    }`}
                    style={envType === t ? { borderColor: ENV_TYPE_DEFAULTS[t].color } : undefined}
                  >
                    {ENV_TYPE_DEFAULTS[t].label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {driver === 'sqlite' ? (
            <label className="block">
              <span className="mb-1 block text-slate-400">Database File Path *</span>
              <input
                value={database}
                onChange={(e) => setDatabase(e.target.value)}
                placeholder="/path/to/database.sqlite"
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white outline-none focus:border-neon-cyan"
                required
              />
            </label>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-3">
                <label className="col-span-2 block">
                  <span className="mb-1 block text-slate-400">Host</span>
                  <input
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white outline-none focus:border-neon-cyan"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-slate-400">Port</span>
                  <input
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    type="number"
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white outline-none focus:border-neon-cyan"
                  />
                </label>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <label className="block">
                  <span className="mb-1 block text-slate-400">Database</span>
                  <input
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white outline-none focus:border-neon-cyan"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-slate-400">Username</span>
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white outline-none focus:border-neon-cyan"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-slate-400">
                    Password {initial?.hasPassword ? '(saved)' : ''}
                  </span>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={initial?.hasPassword ? '••••••••' : ''}
                    autoFocus={focusPassword}
                    data-testid="litedba-conn-password"
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-white outline-none focus:border-neon-cyan"
                  />
                </label>
              </div>
            </>
          )}

          <div className="flex flex-wrap gap-4 rounded-lg border border-white/10 bg-black/25 px-3 py-2.5">
            <label className="flex cursor-pointer items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={confirmBeforeWrite}
                onChange={(e) => setConfirmBeforeWrite(e.target.checked)}
                className="accent-red-500"
              />
              Confirm before write (Prod guard)
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                className="accent-neon-cyan"
              />
              Read-Only Mode
            </label>
          </div>

          {driver !== 'sqlite' && (
            <div className="space-y-2">
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setShowSsl((s) => !s)}
                  className="font-mono text-[11px] text-neon-cyan hover:underline"
                >
                  {showSsl ? '▾ Hide SSL' : '▸ SSL Options'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowSsh((s) => !s)}
                  className="font-mono text-[11px] text-neon-cyan hover:underline"
                >
                  {showSsh ? '▾ Hide SSH Tunnel' : '▸ SSH Tunnel'}
                </button>
              </div>

              {showSsl && (
                <div className="rounded-lg border border-white/10 bg-black/30 p-3">
                  <label className="block">
                    <span className="mb-1 block text-slate-400">SSL Mode</span>
                    <select
                      value={sslMode}
                      onChange={(e) => setSslMode(e.target.value as SslConfig['mode'])}
                      className="w-full rounded border border-white/15 bg-black/40 px-2 py-1.5 text-white"
                    >
                      <option value="disable">Disable</option>
                      <option value="require">Require</option>
                      <option value="verify-ca">Verify CA</option>
                      <option value="verify-full">Verify Full</option>
                    </select>
                  </label>
                </div>
              )}

              {showSsh && (
                <div className="space-y-2 rounded-lg border border-white/10 bg-black/30 p-3">
                  <label className="flex items-center gap-2 text-slate-300">
                    <input
                      type="checkbox"
                      checked={sshEnabled}
                      onChange={(e) => setSshEnabled(e.target.checked)}
                      className="accent-neon-cyan"
                    />
                    Enable SSH Tunnel
                  </label>
                  {sshEnabled && (
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        value={sshHost}
                        onChange={(e) => setSshHost(e.target.value)}
                        placeholder="SSH Host"
                        className="col-span-2 rounded border border-white/15 bg-black/40 px-2 py-1.5 font-mono text-white"
                      />
                      <input
                        value={sshPort}
                        onChange={(e) => setSshPort(e.target.value)}
                        placeholder="22"
                        className="rounded border border-white/15 bg-black/40 px-2 py-1.5 font-mono text-white"
                      />
                      <input
                        value={sshUsername}
                        onChange={(e) => setSshUsername(e.target.value)}
                        placeholder="SSH User"
                        className="rounded border border-white/15 bg-black/40 px-2 py-1.5 font-mono text-white"
                      />
                      <select
                        value={sshAuthMethod}
                        onChange={(e) => setSshAuthMethod(e.target.value as 'password' | 'privateKey')}
                        className="rounded border border-white/15 bg-black/40 px-2 py-1.5 text-white"
                      >
                        <option value="password">Password</option>
                        <option value="privateKey">Private Key</option>
                      </select>
                      {sshAuthMethod === 'password' ? (
                        <input
                          type="password"
                          value={sshPassword}
                          onChange={(e) => setSshPassword(e.target.value)}
                          placeholder="SSH Password"
                          className="rounded border border-white/15 bg-black/40 px-2 py-1.5 font-mono text-white"
                        />
                      ) : (
                        <textarea
                          value={sshPrivateKey}
                          onChange={(e) => setSshPrivateKey(e.target.value)}
                          placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                          rows={2}
                          className="col-span-3 rounded border border-white/15 bg-black/40 px-2 py-1.5 font-mono text-white"
                        />
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {testResult && (
            <div
              className={`rounded-lg border px-3 py-2 font-mono text-[11px] ${
                testResult.ok
                  ? 'border-success/40 bg-success/10 text-success'
                  : 'border-error/40 bg-error/10 text-error'
              }`}
            >
              {testResult.ok
                ? `✓ Connected (${testResult.latencyMs} ms) — ${testResult.serverVersion}`
                : `✕ Failed: ${testResult.error}`}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-error">
              {error}
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between border-t border-white/10 pt-4">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || driver === 'unsupported'}
            className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-slate-200 hover:border-neon-cyan/50 disabled:opacity-50"
          >
            {testing ? 'Testing…' : 'Test Connection'}
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-400 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-neon-cyan px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
