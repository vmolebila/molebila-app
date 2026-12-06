import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  ConnectionFolder,
  DbConnection,
  QueryHistoryEntry,
  SavedScript,
} from '../../shared/litedba';
import AccountMenu from '../components/AccountMenu';
import ConnectionModal from '../components/litedba/ConnectionModal';
import NavigatorTree from '../components/litedba/NavigatorTree';
import SqlEditorPane, { type SqlTab } from '../components/litedba/SqlEditorPane';
import { liteDbaApi } from '../lib/liteDbaApi';

const makeTab = (idx: number, connectionId: string | null = null, sql = '', database?: string): SqlTab => ({
  id: crypto.randomUUID(),
  title: `Query ${idx}`,
  connectionId,
  database,
  sql,
});

export default function LiteDba() {
  const [connections, setConnections] = useState<DbConnection[]>([]);
  const [folders, setFolders] = useState<ConnectionFolder[]>([]);
  const [scripts, setScripts] = useState<SavedScript[]>([]);
  const [history, setHistory] = useState<QueryHistoryEntry[]>([]);

  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<SqlTab[]>(() => [makeTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);

  const [showConnModal, setShowConnModal] = useState(false);
  const [editingConn, setEditingConn] = useState<DbConnection | null>(null);
  const [rightPanel, setRightPanel] = useState<'none' | 'scripts' | 'history'>('scripts');

  const refreshAll = useCallback(async () => {
    const [connsRes, foldersRes, scriptsRes, histRes] = await Promise.all([
      liteDbaApi.listConnections(),
      liteDbaApi.listFolders(),
      liteDbaApi.listScripts(),
      liteDbaApi.listHistory(),
    ]);
    setConnections(connsRes.connections);
    setFolders(foldersRes.folders);
    setScripts(scriptsRes.scripts);
    setHistory(histRes.history);
  }, []);

  useEffect(() => {
    void refreshAll().catch(() => {});
  }, [refreshAll]);

  const refreshHistory = useCallback(() => {
    void liteDbaApi.listHistory().then((r) => setHistory(r.history)).catch(() => {});
  }, []);

  const handleNewFolder = async () => {
    const name = window.prompt('Folder name:');
    if (!name?.trim()) return;
    await liteDbaApi.createFolder(name.trim());
    await refreshAll();
  };

  const handleDuplicate = async (conn: DbConnection) => {
    await liteDbaApi.duplicateConnection(conn.id);
    await refreshAll();
  };

  const handleDelete = async (conn: DbConnection) => {
    if (!window.confirm(`Delete connection "${conn.name}"?`)) return;
    await liteDbaApi.deleteConnection(conn.id);
    if (selectedConnectionId === conn.id) setSelectedConnectionId(null);
    await refreshAll();
  };

  const handleNewQuery = (conn: DbConnection, initialSql = '', database?: string) => {
    const newTab = makeTab(tabs.length + 1, conn.id, initialSql, database);
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  const handleSaveScript = async (tab: SqlTab) => {
    const name = window.prompt('Script name:', tab.title);
    if (!name?.trim()) return;
    const res = await liteDbaApi.saveScript({
      id: tab.scriptId,
      name: name.trim(),
      connectionId: tab.connectionId,
      sql: tab.sql,
    });
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tab.id ? { ...t, title: res.script.name, scriptId: res.script.id, dirty: false } : t,
      ),
    );
    const scriptsRes = await liteDbaApi.listScripts();
    setScripts(scriptsRes.scripts);
  };

  const openSavedScript = (s: SavedScript) => {
    const existing = tabs.find((t) => t.scriptId === s.id);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const tab: SqlTab = {
      id: crypto.randomUUID(),
      title: s.name,
      connectionId: s.connectionId,
      sql: s.sql,
      scriptId: s.id,
      dirty: false,
    };
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(tab.id);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#060813] text-slate-200">
      <header className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.02] px-4 py-2 backdrop-blur">
        <div className="flex items-center gap-3">
          <Link
            to="/"
            className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-xs text-slate-300 transition hover:border-neon-cyan/50 hover:text-white"
          >
            ← molebila
          </Link>
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-neon-cyan shadow-[0_0_8px_rgba(34,211,238,0.8)]" />
            <h1 className="font-display text-sm font-bold tracking-wider text-white">Lite DBA</h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRightPanel((p) => (p === 'scripts' ? 'none' : 'scripts'))}
            className={`rounded-lg border px-2.5 py-1 text-xs transition ${
              rightPanel === 'scripts'
                ? 'border-neon-cyan/50 bg-neon-cyan/15 text-neon-cyan'
                : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
            }`}
          >
            Scripts ({scripts.length})
          </button>
          <button
            type="button"
            onClick={() => setRightPanel((p) => (p === 'history' ? 'none' : 'history'))}
            className={`rounded-lg border px-2.5 py-1 text-xs transition ${
              rightPanel === 'history'
                ? 'border-neon-cyan/50 bg-neon-cyan/15 text-neon-cyan'
                : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
            }`}
          >
            History ({history.length})
          </button>
          <AccountMenu />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <NavigatorTree
          connections={connections}
          folders={folders}
          selectedConnectionId={selectedConnectionId}
          onSelectConnection={(c) => setSelectedConnectionId(c.id)}
          onNewConnection={() => {
            setEditingConn(null);
            setShowConnModal(true);
          }}
          onNewFolder={() => void handleNewFolder()}
          onEditConnection={(c) => {
            setEditingConn(c);
            setShowConnModal(true);
          }}
          onDuplicateConnection={(c) => void handleDuplicate(c)}
          onDeleteConnection={(c) => void handleDelete(c)}
          onNewQuery={handleNewQuery}
        />

        <SqlEditorPane
          tabs={tabs}
          activeTabId={activeTabId}
          connections={connections}
          onSelectTab={setActiveTabId}
          onAddTab={() => {
            const t = makeTab(tabs.length + 1, selectedConnectionId);
            setTabs((prev) => [...prev, t]);
            setActiveTabId(t.id);
          }}
          onCloseTab={(id) => {
            setTabs((prev) => {
              const next = prev.filter((t) => t.id !== id);
              if (activeTabId === id && next[0]) setActiveTabId(next[0].id);
              return next;
            });
          }}
          onUpdateTab={(id, patch) => {
            setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
          }}
          onSaveScript={(tab) => void handleSaveScript(tab)}
          onQueryExecuted={refreshHistory}
        />

        {rightPanel !== 'none' && (
          <aside className="flex w-72 shrink-0 flex-col border-l border-white/10 bg-[#080c19]">
            <div className="border-b border-white/10 px-3 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {rightPanel === 'scripts' ? 'Saved Scripts' : 'Query History'}
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-2 text-xs">
              {rightPanel === 'scripts' ? (
                scripts.length === 0 ? (
                  <p className="p-3 text-center text-slate-500">No saved scripts yet.</p>
                ) : (
                  scripts.map((s) => (
                    <div
                      key={s.id}
                      className="group flex items-center justify-between rounded-lg border border-white/5 bg-black/30 px-2.5 py-2 hover:border-neon-cyan/40"
                    >
                      <button
                        type="button"
                        onClick={() => openSavedScript(s)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate font-medium text-slate-200">{s.name}</div>
                        <div className="truncate font-mono text-[10px] text-slate-500">{s.sql}</div>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await liteDbaApi.deleteScript(s.id);
                          const res = await liteDbaApi.listScripts();
                          setScripts(res.scripts);
                        }}
                        className="ml-2 hidden text-[10px] text-red-400 group-hover:block"
                      >
                        ✕
                      </button>
                    </div>
                  ))
                )
              ) : history.length === 0 ? (
                <p className="p-3 text-center text-slate-500">No query history yet.</p>
              ) : (
                history.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => {
                      const t = makeTab(tabs.length + 1, h.connectionId, h.sql);
                      setTabs((prev) => [...prev, t]);
                      setActiveTabId(t.id);
                    }}
                    className="block w-full rounded-lg border border-white/5 bg-black/30 p-2 text-left hover:border-neon-cyan/40"
                  >
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="truncate font-semibold text-slate-300">{h.connectionName}</span>
                      <span className={h.status === 'ok' ? 'text-emerald-400' : 'text-red-400'}>
                        {h.status} · {h.durationMs}ms
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-slate-400">{h.sql}</div>
                  </button>
                ))
              )}
            </div>
          </aside>
        )}
      </div>

      {showConnModal && (
        <ConnectionModal
          initial={editingConn}
          folders={folders}
          onClose={() => setShowConnModal(false)}
          onSaved={() => {
            setShowConnModal(false);
            void refreshAll();
          }}
        />
      )}
    </div>
  );
}
