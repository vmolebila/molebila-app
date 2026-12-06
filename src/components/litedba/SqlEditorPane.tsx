import Editor, { type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { useEffect, useRef, useState } from 'react';
import { format as formatSql } from 'sql-formatter';
import type { DbConnection, SqlQueryResult } from '../../../shared/litedba';
import { ApiError, liteDbaApi } from '../../lib/liteDbaApi';

export interface SqlTab {
  id: string;
  title: string;
  connectionId: string | null;
  database?: string;
  sql: string;
  scriptId?: string;
  dirty?: boolean;
}

interface Props {
  tabs: SqlTab[];
  activeTabId: string;
  connections: DbConnection[];
  onSelectTab: (id: string) => void;
  onAddTab: () => void;
  onCloseTab: (id: string) => void;
  onUpdateTab: (id: string, patch: Partial<SqlTab>) => void;
  onSaveScript: (tab: SqlTab) => void;
  onQueryExecuted: () => void;
}

export default function SqlEditorPane({
  tabs,
  activeTabId,
  connections,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onUpdateTab,
  onSaveScript,
  onQueryExecuted,
}: Props) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const completionDisposableRef = useRef<{ dispose: () => void } | null>(null);

  const [runningQueryId, setRunningQueryId] = useState<string | null>(null);
  const [result, setResult] = useState<SqlQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingProdSql, setPendingProdSql] = useState<{ sql: string; explain: boolean } | null>(null);

  const activeConn = connections.find((c) => c.id === activeTab?.connectionId) ?? null;

  // Register schema-aware autocomplete when connection changes
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco || !activeConn || activeConn.disabled) return;

    let cancelled = false;
    void liteDbaApi
      .getAutocomplete(activeConn.id, activeTab?.database)
      .then((schema) => {
        if (cancelled) return;
        completionDisposableRef.current?.dispose();
        completionDisposableRef.current = monaco.languages.registerCompletionItemProvider('sql', {
          provideCompletionItems: (model: Monaco.editor.ITextModel, position: Monaco.Position) => {
            const word = model.getWordUntilPosition(position);
            const range = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: word.startColumn,
              endColumn: word.endColumn,
            };
            const suggestions = [
              ...schema.tables.map((t) => ({
                label: t,
                kind: monaco.languages.CompletionItemKind.Class,
                insertText: t,
                detail: 'Table / View',
                range,
              })),
              ...Object.entries(schema.columnsByTable).flatMap(([tbl, cols]) =>
                cols.map((col) => ({
                  label: col,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col,
                  detail: `Column (${tbl})`,
                  range,
                })),
              ),
            ];
            return { suggestions };
          },
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeConn?.id, activeConn?.disabled, activeTab?.database]);

  useEffect(() => {
    return () => {
      completionDisposableRef.current?.dispose();
    };
  }, []);

  const getSqlToRun = (): string => {
    const ed = editorRef.current;
    if (ed) {
      const sel = ed.getSelection();
      if (sel && !sel.isEmpty()) {
        const selectedText = ed.getModel()?.getValueInRange(sel);
        if (selectedText?.trim()) return selectedText.trim();
      }
    }
    return activeTab?.sql?.trim() ?? '';
  };

  const runQuery = async (explain = false, confirmProdWrite = false, overrideSql?: string) => {
    if (!activeTab?.connectionId) {
      setError('Select a connection first.');
      return;
    }
    const sql = overrideSql ?? getSqlToRun();
    if (!sql) {
      setError('SQL editor is empty.');
      return;
    }

    const qid = crypto.randomUUID();
    setRunningQueryId(qid);
    setError(null);
    setPendingProdSql(null);
    try {
      const res = await liteDbaApi.executeQuery({
        connectionId: activeTab.connectionId,
        database: activeTab.database,
        sql,
        explain,
        confirmProdWrite,
        queryId: qid,
      });
      setResult(res);
      onQueryExecuted();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data?.requiresConfirmation) {
        setPendingProdSql({ sql, explain });
      } else {
        setError(err instanceof Error ? err.message : String(err));
        onQueryExecuted();
      }
    } finally {
      setRunningQueryId(null);
    }
  };

  const handleCancel = async () => {
    if (!runningQueryId) return;
    await liteDbaApi.cancelQuery(runningQueryId).catch(() => {});
  };

  const handleFormat = () => {
    if (!activeTab?.sql) return;
    try {
      const dialect =
        activeConn?.driver === 'postgresql'
          ? 'postgresql'
          : activeConn?.driver === 'mysql'
            ? 'mysql'
            : 'sqlite';
      const formatted = formatSql(activeTab.sql, { language: dialect });
      onUpdateTab(activeTab.id, { sql: formatted, dirty: true });
    } catch {
      // Ignore formatting errors on partial/invalid SQL
    }
  };

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      void runQuery(false, false);
    });
  };

  if (!activeTab) return null;

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[#060813]">
      {/* Tab Bar */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-white/10 bg-[#080c19] px-2 pt-1.5">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTab.id;
          return (
            <div
              key={tab.id}
              className={`group flex items-center gap-2 rounded-t-lg border-t border-x px-3 py-1.5 text-xs transition ${
                isActive
                  ? 'border-white/15 bg-[#060813] text-white'
                  : 'border-transparent bg-transparent text-slate-400 hover:bg-white/5 hover:text-slate-200'
              }`}
            >
              <button type="button" onClick={() => onSelectTab(tab.id)} className="max-w-[160px] truncate">
                {tab.title}
                {tab.dirty ? ' •' : ''}
              </button>
              {tabs.length > 1 && (
                <button
                  type="button"
                  onClick={() => onCloseTab(tab.id)}
                  className="text-[10px] text-slate-500 hover:text-white"
                >
                  ✕
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={onAddTab}
          className="mb-1 rounded px-2 py-1 text-xs text-slate-400 hover:bg-white/5 hover:text-neon-cyan"
          title="New SQL Tab"
        >
          +
        </button>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-white/[0.02] px-3 py-2 text-xs">
        <select
          value={activeTab.connectionId ?? ''}
          onChange={(e) => onUpdateTab(activeTab.id, { connectionId: e.target.value || null })}
          className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1 text-xs text-white outline-none focus:border-neon-cyan"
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

        {runningQueryId ? (
          <button
            type="button"
            onClick={handleCancel}
            className="rounded-lg bg-red-500/80 px-3 py-1 font-medium text-white hover:bg-red-500"
          >
            ■ Cancel
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void runQuery(false, false)}
            className="rounded-lg bg-neon-cyan px-3 py-1 font-semibold text-slate-950 hover:bg-cyan-300"
            title="Run SQL or Selection (Cmd/Ctrl + Enter)"
          >
            ▶ Run
          </button>
        )}

        <button
          type="button"
          onClick={() => void runQuery(true, false)}
          disabled={Boolean(runningQueryId)}
          className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-slate-200 hover:border-neon-cyan/50 disabled:opacity-50"
        >
          Explain
        </button>
        <button
          type="button"
          onClick={handleFormat}
          className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-slate-200 hover:border-neon-cyan/50"
        >
          Format
        </button>
        <button
          type="button"
          onClick={() => onSaveScript(activeTab)}
          className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-slate-200 hover:border-neon-cyan/50"
        >
          Save Script
        </button>

        {activeConn?.readOnly && (
          <span className="ml-auto rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
            READ-ONLY
          </span>
        )}
      </div>

      {/* Monaco Editor */}
      <div className="h-64 min-h-[180px] border-b border-white/10">
        <Editor
          height="100%"
          defaultLanguage="sql"
          theme="vs-dark"
          value={activeTab.sql}
          onChange={(val) => onUpdateTab(activeTab.id, { sql: val ?? '', dirty: true })}
          onMount={handleMount}
          options={{
            minimap: { enabled: false },
            fontSize: 13,
            fontFamily: 'JetBrains Mono, monospace',
            automaticLayout: true,
            scrollBeyondLastLine: false,
            tabSize: 2,
          }}
        />
      </div>

      {/* Results / Explain / Error */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-white/10 bg-[#080c19] px-3 py-1.5 font-mono text-[11px] text-slate-400">
          <span>
            {runningQueryId
              ? 'Executing query…'
              : result
                ? `${result.rowCount} row(s)${result.affectedRows !== undefined ? ` · ${result.affectedRows} affected` : ''} · ${result.durationMs} ms${result.truncated ? ' (truncated)' : ''}`
                : 'Ready'}
          </span>
        </div>

        {error && (
          <div className="m-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 font-mono text-xs text-red-300">
            {error}
          </div>
        )}

        {result?.explainPlan ? (
          <pre className="flex-1 overflow-auto p-3 font-mono text-xs text-cyan-200">{result.explainPlan}</pre>
        ) : result && result.columns.length > 0 ? (
          <div className="flex-1 overflow-auto">
            <table className="w-full border-collapse text-left font-mono text-xs">
              <thead className="sticky top-0 bg-[#0d1326] text-slate-300">
                <tr>
                  <th className="border-b border-r border-white/10 px-2.5 py-1.5 text-[10px] text-slate-500">#</th>
                  {result.columns.map((c) => (
                    <th key={c.name} className="border-b border-r border-white/10 px-2.5 py-1.5 font-semibold">
                      {c.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, idx) => (
                  <tr key={idx} className="border-b border-white/5 hover:bg-white/[0.03]">
                    <td className="border-r border-white/10 px-2.5 py-1 text-[10px] text-slate-500">{idx + 1}</td>
                    {result.columns.map((c) => {
                      const val = row[c.name];
                      return (
                        <td key={c.name} className="max-w-xs truncate border-r border-white/10 px-2.5 py-1 text-slate-200">
                          {val === null || val === undefined ? (
                            <span className="italic text-slate-600">NULL</span>
                          ) : typeof val === 'object' ? (
                            JSON.stringify(val)
                          ) : (
                            String(val)
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : result ? (
          <div className="p-4 font-mono text-xs text-emerald-300">
            Query executed successfully ({result.affectedRows ?? 0} rows affected, {result.durationMs} ms).
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-xs text-slate-600">
            Run a SQL query (Cmd/Ctrl + Enter) to see results.
          </div>
        )}
      </div>

      {/* Prod Write Guard Modal */}
      {pendingProdSql && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-red-500/40 bg-[#0b1020] p-5 text-slate-200 shadow-2xl">
            <h3 className="font-display text-sm font-bold text-red-400">Confirm Write on Production Connection</h3>
            <p className="mt-2 text-xs text-slate-300">
              You are about to execute a write/DDL statement on <strong className="text-white">{activeConn?.name}</strong>:
            </p>
            <pre className="mt-2 max-h-32 overflow-auto rounded-lg border border-white/10 bg-black/50 p-2 font-mono text-[11px] text-amber-200">
              {pendingProdSql.sql}
            </pre>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingProdSql(null)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void runQuery(pendingProdSql.explain, true, pendingProdSql.sql)}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500"
              >
                Confirm & Execute
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
