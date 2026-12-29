import { useState, type ReactNode } from 'react';
import {
  ENV_TYPE_DEFAULTS,
  type ConnectionFolder,
  type DbConnection,
  type NavigatorNode,
} from '../../../shared/litedba';
import { childFolders } from '../../lib/liteDbaFolders';
import { liteDbaApi } from '../../lib/liteDbaApi';

interface Props {
  connections: DbConnection[];
  folders: ConnectionFolder[];
  selectedConnectionId: string | null;
  onSelectConnection: (conn: DbConnection) => void;
  onNewConnection: () => void;
  onNewFolder: () => void;
  onEditConnection: (conn: DbConnection) => void;
  onDuplicateConnection: (conn: DbConnection) => void;
  onDeleteConnection: (conn: DbConnection) => void;
  onNewQuery: (conn: DbConnection, initialSql?: string, database?: string) => void;
  /** Opens the DBeaver import dialog. */
  onImportDbeaver?: () => void;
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

export default function NavigatorTree({
  connections,
  folders,
  selectedConnectionId,
  onSelectConnection,
  onNewConnection,
  onNewFolder,
  onEditConnection,
  onDuplicateConnection,
  onDeleteConnection,
  onNewQuery,
  onImportDbeaver,
  onPasswordNeeded,
}: Props) {
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenMap, setChildrenMap] = useState<Record<string, NavigatorNode[]>>({});
  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});

  const toggle = async (key: string, loader?: () => Promise<NavigatorNode[]>) => {
    const next = !expanded[key];
    setExpanded((prev) => ({ ...prev, [key]: next }));
    if (next && loader && !childrenMap[key]) {
      setLoadingMap((prev) => ({ ...prev, [key]: true }));
      setErrorMap((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      try {
        const nodes = await loader();
        setChildrenMap((prev) => ({ ...prev, [key]: nodes }));
      } catch (err) {
        setErrorMap((prev) => ({
          ...prev,
          [key]: err instanceof Error ? err.message : String(err),
        }));
      } finally {
        setLoadingMap((prev) => ({ ...prev, [key]: false }));
      }
    }
  };

  const lcFilter = filter.trim().toLowerCase();
  const filteredConns = lcFilter
    ? connections.filter(
        (c) =>
          c.name.toLowerCase().includes(lcFilter) ||
          c.driver.toLowerCase().includes(lcFilter) ||
          (c.database ?? '').toLowerCase().includes(lcFilter),
      )
    : connections;

  const rootConns = filteredConns.filter((c) => !c.folderId);

  const renderConnection = (conn: DbConnection) => {
    const connKey = `conn:${conn.id}`;
    const isExpanded = Boolean(expanded[connKey]);
    const color = conn.color || ENV_TYPE_DEFAULTS[conn.envType]?.color || '#22d3ee';
    const dbs = childrenMap[connKey] ?? [];
    const isSelected = selectedConnectionId === conn.id;

    return (
      <div key={conn.id} className="select-none">
        <div
          className={`group flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition ${
            isSelected ? 'bg-neon-cyan/15 text-white' : 'text-slate-300 hover:bg-white/5'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              onSelectConnection(conn);
              if (!conn.disabled) {
                void toggle(connKey, async () => {
                  const res = await liteDbaApi.listNavigator(conn.id, { level: 'databases' });
                  return res.nodes;
                });
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <span className="w-3 text-[10px] text-slate-500">
              {conn.disabled ? '•' : isExpanded ? '▾' : '▸'}
            </span>
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
              title={conn.envType.toUpperCase()}
            />
            <span className={`truncate font-medium ${conn.disabled ? 'text-slate-500 line-through' : ''}`}>
              {conn.name}
            </span>
            {status === 'connected' && (
              <span className="shrink-0 text-[10px] text-success" title="Connected" data-testid="litedba-connected">
                ✓
              </span>
            )}
            {status === 'error' && (
              <span className="shrink-0 text-[10px] text-error" title="Connection failed">
                !
              </span>
            )}
            {conn.driver === 'unsupported' ? (
              <span
                className="truncate rounded bg-error/15 px-1 font-mono text-[9px] text-error"
                title={`Unsupported: ${conn.originalDriver ?? 'unknown'}`}
                data-testid="litedba-unsupported-badge"
              >
                Unsupported: {conn.originalDriver ?? '?'}
              </span>
            ) : (
              <span className="rounded bg-white/5 px-1 font-mono text-[9px] uppercase text-slate-400">
                {conn.driver === 'postgresql' ? 'pg' : conn.driver === 'mysql' ? 'my' : 'sq'}
              </span>
            )}
            {conn.readOnly && (
              <span className="rounded bg-warning/20 px-1 font-mono text-[9px] text-warning">RO</span>
            )}
          </button>
          {needsPassword(conn) && (
            <button
              type="button"
              onClick={() => onPasswordNeeded?.(conn)}
              title="Imported without a password. Click to enter it."
              className="ml-1 shrink-0 rounded bg-warning/15 px-1 text-[9px] text-warning hover:bg-warning/25"
              data-testid="litedba-password-needed"
            >
              Password needed
            </button>
          )}

          <div className="hidden shrink-0 items-center gap-1 group-hover:flex">
            {!conn.disabled && (
              <button
                type="button"
                title="New SQL Tab"
                onClick={() => onNewQuery(conn)}
                className="rounded px-1 text-[10px] text-neon-cyan hover:bg-white/10"
              >
                SQL
              </button>
            )}
            <button
              type="button"
              title="Edit"
              onClick={() => onEditConnection(conn)}
              className="rounded px-1 text-[10px] text-slate-400 hover:bg-white/10 hover:text-white"
            >
              ✎
            </button>
            <button
              type="button"
              title="Duplicate"
              onClick={() => onDuplicateConnection(conn)}
              className="rounded px-1 text-[10px] text-slate-400 hover:bg-white/10 hover:text-white"
            >
              ⧉
            </button>
            <button
              type="button"
              title="Delete"
              onClick={() => onDeleteConnection(conn)}
              className="rounded px-1 text-[10px] text-error hover:bg-error/20"
            >
              ✕
            </button>
          </div>
        </div>

        {isExpanded && (
          <div className="ml-4 border-l border-white/10 pl-2">
            {loadingMap[connKey] && <p className="py-1 text-[11px] text-slate-500">Loading databases…</p>}
            {errorMap[connKey] && <p className="py-1 text-[11px] text-error">{errorMap[connKey]}</p>}
            {dbs.map((db) => {
              const dbKey = `db:${conn.id}:${db.name}`;
              const dbExpanded = Boolean(expanded[dbKey]);
              const schemas = childrenMap[dbKey] ?? [];
              return (
                <div key={db.id}>
                  <button
                    type="button"
                    onClick={() =>
                      void toggle(dbKey, async () => {
                        const res = await liteDbaApi.listNavigator(conn.id, {
                          level: 'schemas',
                          database: db.name,
                        });
                        return res.nodes;
                      })
                    }
                    className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] text-slate-300 hover:bg-white/5"
                  >
                    <span className="w-3 text-[10px] text-slate-500">{dbExpanded ? '▾' : '▸'}</span>
                    <span className="truncate font-mono">{db.name}</span>
                  </button>

                  {dbExpanded && (
                    <div className="ml-3 border-l border-white/10 pl-2">
                      {loadingMap[dbKey] && <p className="py-1 text-[11px] text-slate-500">Loading…</p>}
                      {schemas.map((sch) => {
                        const schKey = `sch:${conn.id}:${db.name}:${sch.name}`;
                        const schExpanded = Boolean(expanded[schKey]);
                        return (
                          <div key={sch.id}>
                            <button
                              type="button"
                              onClick={() => void toggle(schKey)}
                              className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] text-slate-400 hover:bg-white/5 hover:text-slate-200"
                            >
                              <span className="w-3 text-[10px] text-slate-500">{schExpanded ? '▾' : '▸'}</span>
                              <span className="truncate">{sch.name}</span>
                            </button>

                            {schExpanded && (
                              <div className="ml-3 border-l border-white/10 pl-2">
                                {CATEGORIES.map((cat) => {
                                  const catKey = `cat:${conn.id}:${db.name}:${sch.name}:${cat.key}`;
                                  const catExpanded = Boolean(expanded[catKey]);
                                  const items = childrenMap[catKey] ?? [];
                                  return (
                                    <div key={cat.key}>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void toggle(catKey, async () => {
                                            const res = await liteDbaApi.listNavigator(conn.id, {
                                              level: 'items',
                                              database: db.name,
                                              schema: sch.name,
                                              category: cat.key,
                                            });
                                            return res.nodes;
                                          })
                                        }
                                        className="flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-[11px] text-slate-400 hover:bg-white/5 hover:text-slate-200"
                                      >
                                        <span className="w-3 text-[10px] text-slate-500">
                                          {catExpanded ? '▾' : '▸'}
                                        </span>
                                        <span>{cat.label}</span>
                                      </button>

                                      {catExpanded && (
                                        <div className="ml-3 border-l border-white/10 pl-2">
                                          {loadingMap[catKey] && (
                                            <p className="py-0.5 text-[10px] text-slate-500">Loading…</p>
                                          )}
                                          {items.length === 0 && !loadingMap[catKey] && (
                                            <p className="py-0.5 text-[10px] text-slate-600">(empty)</p>
                                          )}
                                          {items.map((item) => (
                                            <button
                                              key={item.id}
                                              type="button"
                                              onClick={() => {
                                                if (item.type === 'table' || item.type === 'view') {
                                                  const qualified =
                                                    conn.driver === 'postgresql' && sch.name !== 'public'
                                                      ? `"${sch.name}"."${item.name}"`
                                                      : item.name;
                                                  onNewQuery(
                                                    conn,
                                                    `SELECT * FROM ${qualified} LIMIT 100;`,
                                                    db.name,
                                                  );
                                                }
                                              }}
                                              className="flex w-full items-center justify-between rounded px-1.5 py-0.5 text-left font-mono text-[11px] text-slate-300 hover:bg-neon-cyan/10 hover:text-white"
                                              title={item.meta || item.name}
                                            >
                                              <span className="truncate">{item.name}</span>
                                              {item.meta && (
                                                <span className="ml-1 shrink-0 text-[9px] text-slate-500">
                                                  {item.meta}
                                                </span>
                                              )}
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  /** Folders nest by parentId (DBeaver imports can be several levels deep). */
  const renderFolder = (folder: ConnectionFolder, depth: number): ReactNode => {
    const fKey = `folder:${folder.id}`;
    const fExpanded = expanded[fKey] ?? true;
    const folderConns = filteredConns.filter((c) => c.folderId === folder.id);
    const subFolders = childFolders(folders, folder.id);
    return (
      <div key={folder.id} data-testid={`litedba-folder-${folder.name}`}>
        <button
          type="button"
          onClick={() => void toggle(fKey)}
          aria-expanded={fExpanded}
          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs font-medium text-slate-400 hover:bg-white/5 hover:text-slate-200"
        >
          <span className="text-[10px]">{fExpanded ? '▾' : '▸'}</span>
          <span className="truncate">📁 {folder.name}</span>
          <span className="ml-auto font-mono text-[10px] text-slate-600">{folderConns.length}</span>
        </button>
        {fExpanded && (
          <div className="ml-2 space-y-0.5 border-l border-white/5 pl-1">
            {subFolders.map((sf) => renderFolder(sf, depth + 1))}
            {folderConns.map(renderConnection)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div aria-label="Database navigator" role="region" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2.5">
        <span className="text-[12px] font-medium text-on-surface-variant">
          Database Navigator
        </span>
        <div className="flex gap-1.5">
          {onImportDbeaver && (
            <button
              type="button"
              onClick={onImportDbeaver}
              title="Import DBeaver projects"
              data-testid="litedba-import-open"
              className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-slate-300 hover:border-neon-cyan/50 hover:text-white"
            >
              ⇪ DBeaver
            </button>
          )}
          <button
            type="button"
            onClick={onNewFolder}
            title="New Folder"
            className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-slate-300 hover:border-neon-cyan/50 hover:text-white"
          >
            + Folder
          </button>
          <button
            type="button"
            onClick={onNewConnection}
            title="New Connection"
            className="rounded bg-neon-cyan/20 px-2 py-0.5 text-[11px] font-medium text-neon-cyan hover:bg-neon-cyan/30"
          >
            + Conn
          </button>
        </div>
      </div>

      <div className="border-b border-white/10 p-2">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter connections…"
          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500 outline-none focus:border-neon-cyan"
        />
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {childFolders(folders, null).map((f) => renderFolder(f, 0))}

        {rootConns.map(renderConnection)}

        {filteredConns.length === 0 && (
          <div className="px-3 py-8 text-center text-xs text-slate-500">
            Belum ada koneksi. Klik <span className="text-neon-cyan">+ Conn</span> untuk mulai.
          </div>
        )}
      </div>
    </div>
  );
}
