import type { DbConnection } from '../../../shared/litedba';
/** The connection the open SQL tab runs on. Lives in the app header. */
export default function ConnectionPicker({ connections, value, onChange }: { connections: DbConnection[]; value: string | null; onChange: (id: string | null) => void }) {
  const missing = Boolean(value) && !connections.some((c) => c.id === value);
  return (
    <div className="flex items-center gap-1.5 text-xs text-on-surface-variant">
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
        <path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" />
      </svg>
      <label className="sr-only" htmlFor="litedba-tab-connection">
        Connection
      </label>
      <select
        id="litedba-tab-connection"
        data-testid="litedba-tab-connection"
        title="Connection of the open SQL tab"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
        className="max-w-[16rem] rounded-[10px] border border-control bg-surface-lowest px-2 py-1 text-xs text-on-surface outline-none focus:border-accent"
      >
        <option value="">-- Select Connection --</option>
        {connections
          .filter((c) => !c.disabled)
          .map((c) => (
            <option key={c.id} value={c.id}>
              [{c.envType.toUpperCase()}] {c.name} ({c.driver})
            </option>
          ))}
      </select>
      {missing && (
        <span className="text-warning" data-testid="litedba-tab-foreign-conn">
          Connection not in this project
        </span>
      )}
    </div>
  );
}
