import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PROJECT_ID,
  type ConnectionFolder,
  type DbConnection,
  type LiteDbaProject,
  type QueryHistoryEntry,
  type SavedScript,
} from '../../shared/litedba';
import ConnectionModal from '../components/litedba/ConnectionModal';
import DbeaverImportModal from '../components/litedba/DbeaverImportModal';
import ConnectionPicker from '../components/litedba/ConnectionPicker';
import DatabasePicker from '../components/litedba/DatabasePicker';
import ProjectSwitcher from '../components/litedba/ProjectSwitcher';
import NavigatorTree from '../components/litedba/NavigatorTree';
import SqlEditorPane, { type SqlTab } from '../components/litedba/SqlEditorPane';
import { liteDbaApi } from '../lib/liteDbaApi';
import { readNav, writeNav } from '../lib/liteDbaNavState';
import { restoreTabs, saveTabs } from '../lib/liteDbaTabs';
import { forgetDatabases } from '../lib/useDatabases';
import { ShellActions, ShellNav, ShellTitle } from '../components/shell/ShellContext';

const PROJECT_KEY = 'molebila.litedba.project';
const DB_KEY = 'molebila.litedba.databases';
const storedProject = () => {
  try {
    return localStorage.getItem(PROJECT_KEY) || DEFAULT_PROJECT_ID;
  } catch {
    return DEFAULT_PROJECT_ID;
  }
};

const makeTab = (idx: number, connectionId: string | null = null, sql = '', database?: string): SqlTab => ({
  id: crypto.randomUUID(),
  title: `Query ${idx}`,
  connectionId,
  database,
  sql,
});

export default function LiteDba() {
  const [projects, setProjects] = useState<LiteDbaProject[]>([]);
  const [projectId, setProjectId] = useState<string>(storedProject);
  const [warning, setWarning] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [focusPassword, setFocusPassword] = useState(false);
  const [connections, setConnections] = useState<DbConnection[]>([]);
  const [folders, setFolders] = useState<ConnectionFolder[]>([]);
  const [scripts, setScripts] = useState<SavedScript[]>([]);
  const [history, setHistory] = useState<QueryHistoryEntry[]>([]);

  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  /** The database each connection works on. Empty = the one saved in the connection. */
  const [dbByConn, setDbByConn] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem(DB_KEY) || '{}') as Record<string, string>;
    } catch {
      return {};
    }
  });
  // The tabs of the last visit come back (what was typed is saved as you go). `restored` holds them until the first render.
  const [restored] = useState(() => restoreTabs(storedProject()));
  const [tabs, setTabs] = useState<SqlTab[]>(() => restored?.tabs ?? [makeTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => restored?.activeTabId ?? tabs[0].id);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(restored?.savedAt || null);

  const [showConnModal, setShowConnModal] = useState(false);
  const [editingConn, setEditingConn] = useState<DbConnection | null>(null);
  const [rightPanel, setRightPanel] = useState<'none' | 'scripts' | 'history'>('scripts');

  const refreshAll = useCallback(async () => {
    const projRes = await liteDbaApi.listProjects();
    setProjects(projRes.projects);
    setWarning(projRes.warning ?? null);
    // A remembered project that no longer exists falls back to the default one.
    if (!projRes.projects.some((p) => p.id === projectId)) {
      setProjectId(DEFAULT_PROJECT_ID);
      return;
    }
    const [connsRes, foldersRes, scriptsRes, histRes] = await Promise.all([
      liteDbaApi.listConnections(projectId),
      liteDbaApi.listFolders(projectId),
      liteDbaApi.listScripts(projectId),
      liteDbaApi.listHistory(projectId),
    ]);
    setConnections(connsRes.connections);
    setFolders(foldersRes.folders);
    setScripts(scriptsRes.scripts);
    setHistory(histRes.history);
  }, [projectId]);
  useEffect(() => {
    try {
      localStorage.setItem(PROJECT_KEY, projectId);
    } catch {
      /* storage unavailable */
    }
    setSelectedConnectionId(null);
  }, [projectId]);

  useEffect(() => {
    void refreshAll().catch(() => {});
  }, [refreshAll]);

  // --- autosave of the SQL tabs (per project) ---
  const latest = useRef({ tabs, activeTabId });
  latest.current = { tabs, activeTabId };
  const tabsOwner = useRef(projectId); // the project the tabs on screen belong to
  const flushTabs = useCallback(() => {
    const at = saveTabs(tabsOwner.current, latest.current.tabs, latest.current.activeTabId);
    if (at) setDraftSavedAt(at);
  }, []);
  useEffect(() => {
    // another project: keep this one's tabs, show the other project's (or a fresh tab)
    if (tabsOwner.current === projectId) return;
    saveTabs(tabsOwner.current, latest.current.tabs, latest.current.activeTabId);
    tabsOwner.current = projectId;
    const r = restoreTabs(projectId);
    const next = r?.tabs ?? [makeTab(1)];
    setTabs(next);
    setActiveTabId(r?.activeTabId ?? next[0].id);
    setDraftSavedAt(r?.savedAt || null);
  }, [projectId]);
  useEffect(() => {
    const h = window.setTimeout(flushTabs, 600); // a short pause after typing
    return () => window.clearTimeout(h);
  }, [tabs, activeTabId, flushTabs]);
  useEffect(() => {
    // closing the tab or window, switching away, or leaving Lite DBA: write right now
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushTabs();
    };
    window.addEventListener('pagehide', flushTabs);
    window.addEventListener('beforeunload', flushTabs);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', flushTabs);
      window.removeEventListener('beforeunload', flushTabs);
      document.removeEventListener('visibilitychange', onHide);
      flushTabs();
    };
  }, [flushTabs]);
  const refreshHistory = useCallback(() => {
    void liteDbaApi.listHistory(projectId).then((r) => setHistory(r.history)).catch(() => {});
  }, [projectId]);

  const handleNewFolder = async () => {
    const name = window.prompt('Folder name:');
    if (!name?.trim()) return;
    await liteDbaApi.createFolder(name.trim(), null, projectId);
    await refreshAll();
  };

  const handleNewProject = async () => {
    const name = window.prompt('Project name:');
    if (!name?.trim()) return;
    const res = await liteDbaApi.createProject(name.trim());
    setProjects((ps) => [...ps, res.project]);
    setProjectId(res.project.id);
  };
  const handleRenameProject = async (p: LiteDbaProject) => {
    const name = window.prompt('Rename project:', p.name);
    if (!name?.trim() || name.trim() === p.name) return;
    await liteDbaApi.renameProject(p.id, name.trim());
    await refreshAll();
  };
  const handleDeleteProject = async (p: LiteDbaProject) => {
    const typed = window.prompt(`Delete project "${p.name}" with all its connections, folders, scripts and history?\nA backup is kept in data/litedba/backups/.\n\nType the project name to confirm:`);
    if (typed !== p.name) return;
    await liteDbaApi.deleteProject(p.id);
    setProjectId(DEFAULT_PROJECT_ID);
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

  /** Remember the database of a connection; the open tab of that connection follows it. */
  const chooseDatabase = (conn: DbConnection, database: string) => {
    setDbByConn((m) => {
      const next = { ...m, [conn.id]: database };
      try {
        localStorage.setItem(DB_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
    setTabs((prev) => prev.map((t) => (t.id === activeTabId && t.connectionId === conn.id ? { ...t, database } : t)));
  };
  // The header picker follows the open tab's connection (else the one selected in the sidebar).
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const headerConn = connections.find((c) => c.id === (activeTab?.connectionId ?? selectedConnectionId)) ?? null;
  /** The connection picker in the header: the open tab moves to that connection (and the sidebar follows). */
  const changeTabConnection = (id: string | null) => {
    setTabs((prev) => prev.map((t) => (t.id === activeTabId ? { ...t, connectionId: id, database: id ? dbByConn[id] || undefined : undefined } : t)));
    if (id) setSelectedConnectionId(id);
  };
  /** Pick a connection in the sidebar: remembered for the next visit, and an empty tab starts on it. */
  const selectConnection = (c: DbConnection) => {
    setSelectedConnectionId(c.id);
    writeNav(projectId, { connectionId: c.id });
    setTabs((prev) => prev.map((t) => (t.id === activeTabId && !t.connectionId ? { ...t, connectionId: c.id, database: dbByConn[c.id] || undefined } : t)));
  };
  /** Disconnect: the connection goes back to IDLE, its cached lists are dropped and it is not reopened on the next visit. Open tabs keep their connection. */
  const disconnectConnection = (c: DbConnection) => {
    forgetDatabases(c.id);
    if (selectedConnectionId === c.id) setSelectedConnectionId(null);
    if (readNav(projectId).connectionId === c.id) writeNav(projectId, { connectionId: null });
  };
  // Coming back to Lite DBA: the connection that was in use last time is selected again (its folders open up in the sidebar).
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (restoredFor.current === projectId || selectedConnectionId !== null) return;
    const own = connections.filter((c) => c.projectId === projectId);
    if (own.length === 0) return; // not loaded yet
    restoredFor.current = projectId;
    const last = own.find((c) => c.id === readNav(projectId).connectionId);
    if (last) selectConnection(last);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connections, projectId, selectedConnectionId]);
  const handleNewQuery = (conn: DbConnection, initialSql = '', database?: string) => {
    const newTab = makeTab(tabs.length + 1, conn.id, initialSql, database ?? (dbByConn[conn.id] || undefined));
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  const handleSaveScript = async (tab: SqlTab) => {
    const name = window.prompt('Script name:', tab.title);
    if (!name?.trim()) return;
    const res = await liteDbaApi.saveScript({
      id: tab.scriptId,
      projectId,
      name: name.trim(),
      connectionId: tab.connectionId,
      sql: tab.sql,
    });
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tab.id ? { ...t, title: res.script.name, scriptId: res.script.id, dirty: false } : t,
      ),
    );
    const scriptsRes = await liteDbaApi.listScripts(projectId);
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
    <div className="flex h-full flex-col overflow-hidden bg-surface text-on-surface">
      <ShellTitle title="Query editor" />
      <ShellActions>
          <ConnectionPicker connections={connections} value={activeTab?.connectionId ?? null} onChange={changeTabConnection} />
          <DatabasePicker
            conn={headerConn}
            value={headerConn ? (activeTab?.connectionId === headerConn.id && activeTab.database) || dbByConn[headerConn.id] || '' : ''}
            onChange={(db) => headerConn && chooseDatabase(headerConn, db)}
          />
          <button
            type="button"
            onClick={() => setRightPanel((p) => (p === 'scripts' ? 'none' : 'scripts'))}
            className={`rounded-[10px] border px-2.5 py-1 text-xs transition ${
              rightPanel === 'scripts'
                ? 'border-accent/50 bg-accent/15 text-accent'
                : 'border-outline-variant text-on-surface-variant hover:text-on-surface'
            }`}
          >
            Scripts ({scripts.length})
          </button>
          <button
            type="button"
            onClick={() => setRightPanel((p) => (p === 'history' ? 'none' : 'history'))}
            className={`rounded-[10px] border px-2.5 py-1 text-xs transition ${
              rightPanel === 'history'
                ? 'border-accent/50 bg-accent/15 text-accent'
                : 'border-outline-variant text-on-surface-variant hover:text-on-surface'
            }`}
          >
            History ({history.length})
          </button>
      </ShellActions>

      {warning && (
        <div role="alert" className="shrink-0 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning" data-testid="litedba-warning">
          {warning}
        </div>
      )}
      <ShellNav>
        <div className="space-y-1.5 border-b border-outline-variant px-3 pb-3 pt-3" data-testid="litedba-workspace">
          <p className="text-[12px] font-medium text-on-surface-variant">Workspace</p>
          <ProjectSwitcher
            projects={projects}
            value={projectId}
            onChange={setProjectId}
            onCreate={() => void handleNewProject()}
            onRename={(p) => void handleRenameProject(p)}
            onDelete={(p) => void handleDeleteProject(p)}
            onImport={() => setShowImport(true)}
          />
        </div>
        <NavigatorTree
          key={projectId}
          projectId={projectId}
          connections={connections}
          folders={folders}
          selectedConnectionId={selectedConnectionId}
          databaseByConnection={dbByConn}
          onSelectConnection={selectConnection}
          onDisconnect={disconnectConnection}
          onNewConnection={() => {
            setEditingConn(null);
            setFocusPassword(false);
            setShowConnModal(true);
          }}
          onPasswordNeeded={(c) => {
            setEditingConn(c);
            setFocusPassword(true);
            setShowConnModal(true);
          }}
          onNewFolder={() => void handleNewFolder()}
          onEditConnection={(c) => {
            setEditingConn(c);
            setFocusPassword(false);
            setShowConnModal(true);
          }}
          onDuplicateConnection={(c) => void handleDuplicate(c)}
          onDeleteConnection={(c) => void handleDelete(c)}
          onNewQuery={handleNewQuery}
        />
      </ShellNav>
      <div className="flex min-h-0 flex-1">


        <SqlEditorPane
          tabs={tabs}
          activeTabId={activeTabId}
          connections={connections}
          databaseByConnection={dbByConn}
          draftSavedAt={draftSavedAt}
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
          <aside className="flex w-72 shrink-0 flex-col border-l border-outline-variant bg-surface-low">
            <div className="border-b border-outline-variant px-3 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
              {rightPanel === 'scripts' ? 'Saved Scripts' : 'Query History'}
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-2 text-xs">
              {rightPanel === 'scripts' ? (
                scripts.length === 0 ? (
                  <p className="p-3 text-center text-on-surface-variant">No saved scripts yet.</p>
                ) : (
                  scripts.map((s) => (
                    <div
                      key={s.id}
                      className="group flex items-center justify-between rounded-lg border border-outline-variant/60 bg-surface-lowest px-2.5 py-2 hover:border-accent/40"
                    >
                      <button
                        type="button"
                        onClick={() => openSavedScript(s)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate font-medium text-on-surface">{s.name}</div>
                        <div className="truncate font-mono text-[11px] text-on-surface-variant">{s.sql}</div>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await liteDbaApi.deleteScript(s.id);
                          const res = await liteDbaApi.listScripts(projectId);
                          setScripts(res.scripts);
                        }}
                        className="ml-2 hidden text-[11px] text-error group-hover:block"
                      >
                        ✕
                      </button>
                    </div>
                  ))
                )
              ) : history.length === 0 ? (
                <p className="p-3 text-center text-on-surface-variant">No query history yet.</p>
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
                    className="block w-full rounded-lg border border-outline-variant/60 bg-surface-lowest p-2 text-left hover:border-accent/40"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="truncate font-semibold text-on-surface">{h.connectionName}</span>
                      <span className={h.status === 'ok' ? 'text-success' : 'text-error'}>
                        {h.status} · {h.durationMs}ms
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-on-surface-variant">{h.sql}</div>
                  </button>
                ))
              )}
            </div>
          </aside>
        )}
      </div>

      {showImport && (
        <DbeaverImportModal
          onClose={() => setShowImport(false)}
          onImported={(id) => {
            setShowImport(false);
            if (id && id !== projectId) setProjectId(id);
            else void refreshAll();
          }}
        />
      )}
      {showConnModal && (
        <ConnectionModal
          initial={editingConn}
          folders={folders}
          projectId={projectId}
          focusPassword={focusPassword}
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
