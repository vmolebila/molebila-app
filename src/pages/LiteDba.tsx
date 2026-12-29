import { useCallback, useEffect, useState } from 'react';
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
import ProjectSwitcher from '../components/litedba/ProjectSwitcher';
import NavigatorTree from '../components/litedba/NavigatorTree';
import SqlEditorPane, { type SqlTab } from '../components/litedba/SqlEditorPane';
import { liteDbaApi } from '../lib/liteDbaApi';
import { ShellActions, ShellNav, ShellTitle } from '../components/shell/ShellContext';

const PROJECT_KEY = 'molebila.litedba.project';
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
  const [tabs, setTabs] = useState<SqlTab[]>(() => [makeTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);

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
          <ProjectSwitcher
            projects={projects}
            value={projectId}
            onChange={setProjectId}
            onCreate={() => void handleNewProject()}
            onRename={(p) => void handleRenameProject(p)}
            onDelete={(p) => void handleDeleteProject(p)}
          />
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-400 transition hover:text-white"
          >
            Import DBeaver
          </button>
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
              </ShellActions>

      {warning && (
        <div role="alert" className="shrink-0 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning" data-testid="litedba-warning">
          {warning}
        </div>
      )}
      <ShellNav>
        <NavigatorTree
          connections={connections}
          folders={folders}
          selectedConnectionId={selectedConnectionId}
          onSelectConnection={(c) => setSelectedConnectionId(c.id)}
          onNewConnection={() => {
            setEditingConn(null);
            setFocusPassword(false);
            setShowConnModal(true);
          }}
          onImportDbeaver={() => setShowImport(true)}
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
                          const res = await liteDbaApi.listScripts(projectId);
                          setScripts(res.scripts);
                        }}
                        className="ml-2 hidden text-[10px] text-error group-hover:block"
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
                      <span className={h.status === 'ok' ? 'text-success' : 'text-error'}>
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
