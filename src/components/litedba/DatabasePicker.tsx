import type { DbConnection } from '../../../shared/litedba';
import { forgetDatabases, useDatabases } from '../../lib/useDatabases';
/**
 * Which database of the active connection the queries run on. Lives in the app header.
 * `value` empty = the database saved in the connection.
 */
export default function DatabasePicker({ conn, value, onChange }: { conn: DbConnection | null; value: string; onChange: (database: string) => void }) {
  const usable = Boolean(conn && !conn.disabled && conn.driver !== 'unsupported' && conn.driver !== 'sqlite');
  const dbs = useDatabases(conn?.id, usable);
  if (!conn || !usable) return null;
  const shown = value || conn.database || dbs.names[0] || '';
  // A database typed in the connection form may not be in the server list (no permission to list it); keep it selectable.
  const options = shown && !dbs.names.includes(shown) ? [shown, ...dbs.names] : dbs.names;
  return (
    <div className="flex items-center gap-1" data-testid="litedba-db-picker">
      <label className="flex items-center gap-1.5 text-xs text-on-surface-variant">
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <ellipse cx="12" cy="5" rx="8" ry="3" />
          <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
          <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
        </svg>
        <span className="sr-only">Database of {conn.name}</span>
        <select
          aria-label="Database"
          data-testid="litedba-db-select"
          title={dbs.error ? `Could not list databases: ${dbs.error}` : `Database on ${conn.name}`}
          value={shown}
          disabled={dbs.loading || options.length === 0}
          onChange={(e) => onChange(e.target.value)}
          className={`max-w-[12rem] rounded-[10px] border bg-surface-lowest px-2 py-1 font-mono text-xs text-on-surface outline-none focus:border-accent disabled:opacity-60 ${dbs.error ? 'border-error/60' : 'border-control'}`}
        >
          {options.length === 0 && <option value="">{dbs.loading ? 'Loading databases…' : dbs.error ? 'Databases unavailable' : 'No database'}</option>}
          {options.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        title="Reload the list of databases"
        aria-label="Reload databases"
        onClick={() => {
          forgetDatabases(conn.id);
          dbs.reload();
        }}
        className="rounded-[8px] px-1.5 py-1 text-xs text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
      >
        ↻
      </button>
    </div>
  );
}
