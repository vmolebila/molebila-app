import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ENV_TYPE_DEFAULTS,
  type ConnectionFolder,
  type DbConnection,
  type NavigatorNode,
} from '../../../shared/litedba';
import { childFolders } from '../../lib/liteDbaFolders';
import { liteDbaApi } from '../../lib/liteDbaApi';
import { folderChain, readNav, writeNav } from '../../lib/liteDbaNavState';
import { useDatabases } from '../../lib/useDatabases';
interface Props {
  /** Folders that are open are remembered per project. */
  projectId: string;
  connections: DbConnection[];
  folders: ConnectionFolder[];
  selectedConnectionId: string | null;
  /** The database each connection works on (picked in the app header). */
  databaseByConnection: Record<string, string>;
  onSelectConnection: (conn: DbConnection) => void;
  onNewConnection: () => void;
  onNewFolder: () => void;
  onEditConnection: (conn: DbConnection) => void;
  onDuplicateConnection: (conn: DbConnection) => void;
  onDeleteConnection: (conn: DbConnection) => void;
  onNewQuery: (conn: DbConnection, initialSql?: string, database?: string) => void;
  /** Close the navigator session of a connection (it goes back to IDLE and is no longer reopened on the next visit). */
  onDisconnect: (conn: DbConnection) => void;
  /** "Password needed" hint on imported connections. */
  onPasswordNeeded?: (conn: DbConnection) => void;
}
/** Imported (DBeaver) connection that still needs a password typed in Lite DBA. */
export const needsPassword = (c: DbConnection) => Boolean(c.source) && !c.hasPassword && c.driver !== 'sqlite' && c.driver !== 'unsupported';
const CATEGORIES: Array<{ key: 'tables' | 'views' | 'indexes' | 'functions'; label: string }> = [
  { key: 'tables', label: 'Tables' },
  { key: 'views', label: 'Views' },
  { key: 'indexes', label: 'Indexes' },
  { key: 'functions', label: 'Functions' },
];
const Chevron = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 24 24" className={`h-3 w-3 shrink-0 text-on-surface-variant transition-transform duration-100 ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 6l6 6-6 6" />
  </svg>
);
/** Loads `loader()` once while `enabled`; the result is dropped when `key` changes. */
function useLazy(key: string, enabled: boolean, loader: () => Promise<NavigatorNode[]>) {
  const [state, setState] = useState<{ key: string; nodes: NavigatorNode[] | null; error: string }>({ key, nodes: null, error: '' });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setState({ key, nodes: null, error: '' });
    loader()
      .then((nodes) => alive && setState({ key, nodes, error: '' }))
      .catch((e: unknown) => alive && setState({ key, nodes: [], error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
    // the loader closes over the same values that make up `key`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  const fresh = state.key === key;
  return { nodes: fresh ? state.nodes : null, error: fresh ? state.error : '', loading: enabled && (!fresh || state.nodes === null) };
}
/** Small outline icons (24x24 paths) that replace words in the sidebar. */
const ICONS = {
  server: ['M4 4h16v6H4z', 'M4 14h16v6H4z', 'M8 7h.01', 'M8 17h.01'],
  schema: ['M4 4h6v5H4z', 'M14 4h6v5h-6z', 'M9 15h6v5H9z', 'M7 9v3h10V9', 'M12 12v3'],
  table: ['M4 5h16v14H4z', 'M4 10h16', 'M10 5v14'],
  view: ['M4 5h16v14H4z', 'M4 10h16', 'M4 14.5h16', 'M10 5v14'],
  index: ['M13 2L4 14h7l-1 8 9-12h-7z'],
  func: ['M9 4c-2 0-3 1-3 3v10c0 2-1 3-3 3', 'M6 11h8', 'M15 15l5 5', 'M20 15l-5 5'],
  plus: ['M12 5v14', 'M5 12h14'],
  unplug: ['M9 7V3', 'M15 7V3', 'M6 7h12v4a6 6 0 0 1-12 0z', 'M12 17v4', 'M3 3l18 18'],
  edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M6 6l1 14h10l1-14'],
  key: ['M15 7a4 4 0 1 1-3.9 4.9L3 20v-3l2-2h2v-2l3-3', 'M17 7h.01'],
};
const Ico = ({ name, className = 'h-4 w-4' }: { name: keyof typeof ICONS; className?: string }) => (
  <svg viewBox="0 0 24 24" className={`${className} shrink-0`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICONS[name].map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);
const itemIcon = (type: string, category: string): keyof typeof ICONS => (category === 'indexes' ? 'index' : category === 'functions' ? 'func' : type === 'view' || category === 'views' ? 'view' : 'table');
function CategoryItem({
  conn,
  db,
  schema,
  cat,
  defaultOpen,
  activeItem,
  onOpenItem,
}: {
  conn: DbConnection;
  db: string;
  schema: string;
  cat: (typeof CATEGORIES)[number];
  defaultOpen: boolean;
  activeItem: string | null;
  onOpenItem: (id: string, sql: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const { nodes, loading, error } = useLazy(`${conn.id}:${db}:${schema}:${cat.key}`, open, async () =>
    (await liteDbaApi.listNavigator(conn.id, { level: 'items', database: db, schema, category: cat.key })).nodes,
  );
  return (
    <div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={open ? `Hide ${cat.label.toLowerCase()}` : `Show ${cat.label.toLowerCase()}`} className="flex w-full items-center rounded-[8px] px-2 py-0.5 text-left text-[12px] text-on-surface-variant hover:bg-surface-container">
        {cat.label}
        {nodes ? ` (${nodes.length})` : ''}
      </button>
      {open && (
        <div className="space-y-px">
          {loading && <p className="px-2 py-0.5 text-[11px] text-on-surface-variant">Loading…</p>}
          {error && <p className="px-2 py-0.5 text-[11px] text-error">{error}</p>}
          {nodes && nodes.length === 0 && !error && <p className="px-2 py-0.5 text-[11px] text-muted">(empty)</p>}
          {nodes?.map((item) => {
            const openable = item.type === 'table' || item.type === 'view';
            const active = activeItem === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid="litedba-nav-item"
                aria-current={active ? 'true' : undefined}
                disabled={!openable}
                onClick={() => {
                  if (!openable) return;
                  const qualified = conn.driver === 'postgresql' && schema !== 'public' ? `"${schema}"."${item.name}"` : item.name;
                  onOpenItem(item.id, `SELECT * FROM ${qualified} LIMIT 100;`);
                }}
                className={`flex w-full items-center gap-2 rounded-[8px] px-2 py-1 text-left font-mono text-[12px] disabled:cursor-default ${active ? 'bg-secondary-container font-medium text-on-secondary-container' : 'text-on-surface hover:bg-surface-container disabled:hover:bg-transparent'}`}
                title={item.meta ? `${item.name} (${item.meta})` : item.name}
              >
                <Ico name={itemIcon(item.type, cat.key)} className="h-3.5 w-3.5" />
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {item.meta && <span className="tnum shrink-0 text-[11px] opacity-80">{item.meta}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
function SchemaItem({ conn, db, schema, defaultOpen, activeItem, onOpenItem }: { conn: DbConnection; db: string; schema: string; defaultOpen: boolean; activeItem: string | null; onOpenItem: (id: string, sql: string) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="litedba-schema" className="flex w-full items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-left text-[13px] font-semibold hover:bg-surface-container">
        <Chevron open={open} />
        <Ico name="schema" className="h-4 w-4 text-accent" />
        <span className="truncate">{schema}</span>
      </button>
      {open && (
        <div className="ml-3 space-y-0.5">
          {CATEGORIES.map((cat, i) => (
            <CategoryItem key={cat.key} conn={conn} db={db} schema={schema} cat={cat} defaultOpen={i === 0} activeItem={activeItem} onOpenItem={onOpenItem} />
          ))}
        </div>
      )}
    </div>
  );
}
/** The schemas of the chosen database, shown under the selected connection. The database itself is picked in the app header. */
function ConnectionBody({ conn, database, onNewQuery }: { conn: DbConnection; database: string; onNewQuery: Props['onNewQuery'] }) {
  const dbs = useDatabases(conn.id);
  const shown = database || conn.database || dbs.names[0] || '';
  const [activeItem, setActiveItem] = useState<string | null>(null);
  const schemas = useLazy(`${conn.id}:${shown}`, Boolean(shown) && !dbs.error, async () =>
    (await liteDbaApi.listNavigator(conn.id, { level: 'schemas', database: shown })).nodes,
  );
  const open = (id: string, sql: string) => {
    setActiveItem(id);
    onNewQuery(conn, sql, shown);
  };
  return (
    <div className="mt-1.5 space-y-1" data-testid="litedba-conn-body">
      {dbs.error && (
        <p role="alert" className="break-words px-1 text-[11px] text-error" data-testid="litedba-nav-error">
          {dbs.error}
        </p>
      )}
      {!dbs.error && schemas.loading && <p className="px-1 text-[11px] text-on-surface-variant">Loading schemas…</p>}
      {schemas.error && <p className="break-words px-1 text-[11px] text-error">{schemas.error}</p>}
      {schemas.nodes && (
        <div className="space-y-0.5" key={shown}>
          {schemas.nodes.map((sch, i) => (
            <SchemaItem key={sch.id} conn={conn} db={shown} schema={sch.name} defaultOpen={i === 0} activeItem={activeItem} onOpenItem={open} />
          ))}
          {schemas.nodes.length === 0 && <p className="px-1 text-[11px] text-muted">(no schemas)</p>}
        </div>
      )}
    </div>
  );
}
function ConnectionCard({
  conn,
  selected,
  database,
  props,
}: {
  conn: DbConnection;
  selected: boolean;
  database: string;
  props: Props;
}) {
  const { onSelectConnection, onEditConnection, onDuplicateConnection, onDeleteConnection, onNewQuery, onPasswordNeeded, onDisconnect } = props;
  // Environment colors follow the theme; a custom color (from a DBeaver import) is kept.
  const ENV_TOKEN = { dev: 'rgb(var(--c-accent))', test: 'rgb(var(--c-warning))', prod: 'rgb(var(--c-error))' } as const;
  const custom = conn.color && conn.color !== ENV_TYPE_DEFAULTS[conn.envType]?.color ? conn.color : null;
  const color = custom ?? ENV_TOKEN[conn.envType] ?? 'rgb(var(--c-accent))';
  const dbs = useDatabases(conn.id, selected && !conn.disabled && conn.driver !== 'unsupported');
  const failed = selected && Boolean(dbs.error);
  const state = conn.disabled ? 'OFF' : failed ? 'ERR' : selected && !dbs.loading ? 'ON' : selected ? '…' : 'IDLE';
  const shownDb = database || conn.database || '';
  const act = 'flex h-6 w-6 items-center justify-center rounded-[6px] text-on-surface-variant hover:bg-surface-container hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';
  // One vertical column of icon buttons on the right of the open connection.
  const actions = (
    <div className="flex shrink-0 flex-col items-center gap-0.5 self-start" role="toolbar" aria-orientation="vertical" aria-label={`Actions for ${conn.name}`} data-testid="litedba-conn-actions">
      <button type="button" title="Disconnect" aria-label={`Disconnect ${conn.name}`} data-testid="litedba-disconnect" onClick={() => onDisconnect(conn)} className={`${act} hover:text-warning`}>
        <Ico name="unplug" className="h-3.5 w-3.5" />
      </button>
      {!conn.disabled && (
        <button type="button" title="New SQL tab" aria-label={`New SQL tab on ${conn.name}`} onClick={() => onNewQuery(conn, '', database || undefined)} className={`${act} text-accent`}>
          <Ico name="plus" className="h-3.5 w-3.5" />
        </button>
      )}
      <button type="button" title="Edit connection" aria-label={`Edit ${conn.name}`} onClick={() => onEditConnection(conn)} className={act}>
        <Ico name="edit" className="h-3.5 w-3.5" />
      </button>
      <button type="button" title="Duplicate connection" aria-label={`Duplicate ${conn.name}`} onClick={() => onDuplicateConnection(conn)} className={act}>
        <Ico name="copy" className="h-3.5 w-3.5" />
      </button>
      <button type="button" title="Delete connection" aria-label={`Delete ${conn.name}`} onClick={() => onDeleteConnection(conn)} className={`${act} hover:text-error`}>
        <Ico name="trash" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
  const stateEl = (
    <span
      data-testid="litedba-conn-state"
      title={failed ? dbs.error : state === 'ON' ? 'Connected' : state === 'IDLE' ? 'Not connected. Click to connect.' : undefined}
      className={`tnum shrink-0 font-mono text-[11px] ${state === 'ON' ? 'text-success' : failed ? 'text-error' : 'text-on-surface-variant'}`}
    >
      {state}
    </span>
  );
  return (
    <div
      data-testid="litedba-conn"
      data-conn-id={conn.id}
      aria-current={selected ? 'true' : undefined}
      className={`group relative select-none rounded-[10px] border px-2.5 py-1.5 transition-colors duration-100 ${selected ? 'border-outline-variant bg-surface-lowest shadow-sm' : 'border-transparent hover:bg-surface-container'}`}
    >
      <div className="flex gap-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectConnection(conn)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={`Connection ${conn.name}`}
              title={`${conn.name}${conn.envType ? ` (${conn.envType})` : ''} · ${conn.driver === 'postgresql' ? 'PostgreSQL' : conn.driver === 'mysql' ? 'MySQL' : conn.driver === 'sqlite' ? 'SQLite' : 'Unsupported'}`}
            >
              <span style={{ color }} className="shrink-0">
                <Ico name="server" className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-[13px] font-semibold leading-5 ${conn.disabled ? 'text-on-surface-variant line-through' : ''}`}>{conn.name}</span>
                {conn.driver === 'unsupported' && (
                  <span className="block truncate rounded font-mono text-[11px] leading-4 text-error" title={`Unsupported: ${conn.originalDriver ?? 'unknown'}`} data-testid="litedba-unsupported-badge">
                    Unsupported: {conn.originalDriver ?? '?'}
                  </span>
                )}
              </span>
            </button>
            {conn.readOnly && (
              <span title="Read-only connection" className="shrink-0 rounded bg-warning/15 px-1 font-mono text-[11px] text-warning">
                RO
              </span>
            )}
            {needsPassword(conn) && (
              <button type="button" onClick={() => onPasswordNeeded?.(conn)} title="Imported without a password. Click to enter it." aria-label="Password needed" className="shrink-0 rounded-[6px] bg-warning/15 p-1 text-warning hover:bg-warning/25" data-testid="litedba-password-needed">
                <Ico name="key" className="h-3.5 w-3.5" />
              </button>
            )}
            {!selected && stateEl}
          </div>
          {selected && (
            <div className="flex items-center gap-2 pl-[26px]">
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] leading-4 text-on-surface-variant" data-testid="litedba-conn-db" title={shownDb}>
                {conn.driver === 'unsupported' ? '' : shownDb || '(no database)'}
              </span>
              {stateEl}
            </div>
          )}
          {selected && !conn.disabled && conn.driver !== 'unsupported' && <ConnectionBody conn={conn} database={database} onNewQuery={onNewQuery} />}
        </div>
        {selected && actions}
      </div>
    </div>
  );
}
export default function NavigatorTree(props: Props) {
  const { projectId, connections, folders, selectedConnectionId, databaseByConnection, onNewConnection, onNewFolder } = props;
  const [filter, setFilter] = useState('');
  // Every folder starts closed; the ones the user opened are remembered (per project).
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => new Set(readNav(projectId).openFolders));
  const listRef = useRef<HTMLDivElement>(null);
  const lcFilter = filter.trim().toLowerCase();
  const toggleFolder = (id: string) =>
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeNav(projectId, { openFolders: [...next] });
      return next;
    });
  // The connection in use (remembered from the last visit, or just picked) is always visible: its folders open up.
  useEffect(() => {
    const conn = connections.find((c) => c.id === selectedConnectionId);
    if (!conn?.folderId) return;
    const chain = folderChain(folders, conn.folderId);
    setOpenFolders((prev) => {
      if (chain.every((id) => prev.has(id))) return prev;
      const next = new Set([...prev, ...chain]);
      writeNav(projectId, { openFolders: [...next] });
      return next;
    });
  }, [selectedConnectionId, connections, folders, projectId]);
  // ...and scrolled into view, once per selection (not on every folder toggle).
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedConnectionId) scrolledFor.current = null;
    if (!selectedConnectionId || scrolledFor.current === selectedConnectionId) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-conn-id="${CSS.escape(selectedConnectionId)}"]`);
    if (!el) return; // not rendered yet (connections still loading or its folder is not open yet)
    scrolledFor.current = selectedConnectionId;
    el.scrollIntoView({ block: 'nearest' });
  }, [selectedConnectionId, openFolders, connections]);
  const filteredConns = lcFilter
    ? connections.filter((c) => c.name.toLowerCase().includes(lcFilter) || c.driver.toLowerCase().includes(lcFilter) || (c.database ?? '').toLowerCase().includes(lcFilter))
    : connections;
  const rootConns = filteredConns.filter((c) => !c.folderId);
  const card = (conn: DbConnection) => (
    <ConnectionCard key={conn.id} conn={conn} selected={selectedConnectionId === conn.id} database={databaseByConnection[conn.id] ?? ''} props={props} />
  );
  /** Folders nest by parentId (DBeaver imports can be several levels deep). */
  const renderFolder = (folder: ConnectionFolder, depth: number): ReactNode => {
    const subFolders = childFolders(folders, folder.id);
    const folderConns = filteredConns.filter((c) => c.folderId === folder.id);
    // while filtering, hide folders without a match and open the ones with one
    const hasMatch = (f: ConnectionFolder): boolean => filteredConns.some((c) => c.folderId === f.id) || childFolders(folders, f.id).some(hasMatch);
    if (lcFilter && !hasMatch(folder)) return null;
    const open = lcFilter ? true : openFolders.has(folder.id);
    return (
      <div key={folder.id} data-testid={`litedba-folder-${folder.name}`}>
        <button
          type="button"
          onClick={() => toggleFolder(folder.id)}
          aria-expanded={open}
          data-testid="litedba-folder-toggle"
          className="flex w-full items-center gap-1.5 rounded-[8px] px-2 py-1 text-left text-[12px] font-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
        >
          <Chevron open={open} />
          <span className="truncate">{folder.name}</span>
          <span className="tnum ml-auto font-mono text-[11px] text-muted">{connections.filter((c) => c.folderId === folder.id).length}</span>
        </button>
        {open && (
          <div className="ml-2 space-y-1 border-l border-outline-variant pl-1.5">
            {subFolders.map((sf) => renderFolder(sf, depth + 1))}
            {folderConns.map(card)}
          </div>
        )}
      </div>
    );
  };
  const iconBtn = 'flex h-7 w-7 items-center justify-center rounded-[8px] border border-outline-variant text-on-surface-variant transition-colors duration-100 hover:bg-surface-container hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';
  const Svg = ({ children }: { children: ReactNode }) => (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
  return (
    <div aria-label="Database navigator" role="region" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
        <span className="text-[12px] font-medium text-on-surface-variant">Database Navigator</span>
        {props.connections.find((c) => c.id === selectedConnectionId) && (
          <span className="ml-auto mr-1 font-mono text-[11px] text-success" data-testid="litedba-driver-tag">
            {{ postgresql: 'PG', mysql: 'MY', sqlite: 'SQLITE', unsupported: '' }[props.connections.find((c) => c.id === selectedConnectionId)!.driver]}
          </span>
        )}
        <div className="flex gap-1">
          <button type="button" onClick={onNewFolder} title="Add folder" aria-label="Add folder" data-testid="litedba-new-folder" className={iconBtn}>
            <Svg>
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              <path d="M12 11v5" />
              <path d="M9.5 13.5h5" />
            </Svg>
          </button>
          <button type="button" onClick={onNewConnection} title="Add connection" aria-label="Add connection" data-testid="litedba-new-connection" className={`${iconBtn} border-transparent bg-primary-container text-white hover:bg-primary-container hover:text-on-surface hover:opacity-90`}>
            <Svg>
              <ellipse cx="11" cy="6" rx="6" ry="2.5" />
              <path d="M5 6v8c0 1.4 2.7 2.5 6 2.5" />
              <path d="M5 10c0 1.4 2.7 2.5 6 2.5" />
              <path d="M18 15v6" />
              <path d="M15 18h6" />
            </Svg>
          </button>
        </div>
      </div>
      <div className="px-3 pb-2">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter connections"
          placeholder="Filter connections…"
          className="w-full rounded-[10px] border border-control bg-surface-lowest px-2.5 py-1.5 text-xs text-on-surface placeholder:text-muted outline-none focus:border-accent"
        />
      </div>
      <div ref={listRef} className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3 pm-scroll">
        {childFolders(folders, null).map((f) => renderFolder(f, 0))}
        {rootConns.map(card)}
        {filteredConns.length === 0 && (
          <div className="px-3 py-8 text-center text-xs text-on-surface-variant">
            Belum ada koneksi. Klik <span className="text-accent">+ Conn</span> untuk mulai.
          </div>
        )}
      </div>
    </div>
  );
}
