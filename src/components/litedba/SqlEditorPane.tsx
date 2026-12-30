import Editor, { type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { useEffect, useRef, useState, type ReactNode, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { format as formatSql } from 'sql-formatter';
import type { DbConnection, SqlQueryResult } from '../../../shared/litedba';
import { ApiError, liteDbaApi } from '../../lib/liteDbaApi';
import { useTheme } from '../../lib/theme';

const EDITOR_H_KEY = 'molebila.litedba.editorHeight';
const MIN_EDITOR_H = 120;
const MIN_RESULT_H = 160;
/** What Execute runs. The selection if there is one, else only the line the cursor is on (`all` runs the whole editor). */
export type RunScope = { kind: 'selection' } | { kind: 'line'; line: number } | { kind: 'all' };
export function pickSql(input: { selection: string; cursorLine: { number: number; text: string } | null; all: string }, all = false): { sql: string; scope: RunScope } {
  if (all) return { sql: input.all.trim(), scope: { kind: 'all' } };
  const sel = input.selection.trim();
  if (sel) return { sql: sel, scope: { kind: 'selection' } };
  // editor not ready (no cursor yet): behave like before and use everything
  if (!input.cursorLine) return { sql: input.all.trim(), scope: { kind: 'all' } };
  return { sql: input.cursorLine.text.trim(), scope: { kind: 'line', line: input.cursorLine.number } };
}
export const scopeLabel = (s: RunScope | null) => (!s ? '' : s.kind === 'line' ? `line ${s.line}` : s.kind === 'selection' ? 'selection' : 'all');
/** Editor card height limits: never below 120 px, and the results card keeps at least 160 px. */
export function clampEditorHeight(h: number, paneHeight: number | null): number {
  const room = paneHeight === null ? Infinity : paneHeight - MIN_RESULT_H - 120; // 120 = tab bar, toolbar, handle and padding
  return Math.round(Math.max(MIN_EDITOR_H, Math.min(h, Math.max(MIN_EDITOR_H, room))));
}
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
  /** The database each connection works on (shared with the navigator). */
  databaseByConnection?: Record<string, string>;
  /** When the open tabs were last autosaved (ms), shown next to the tabs. */
  draftSavedAt?: number | null;
  onSelectTab: (id: string) => void;
  onAddTab: () => void;
  onCloseTab: (id: string) => void;
  onUpdateTab: (id: string, patch: Partial<SqlTab>) => void;
  onSaveScript: (tab: SqlTab) => void;
  onQueryExecuted: () => void;
}

/** Icon-only toolbar button; the label is the tooltip and the accessible name. */
function IconButton({ label, onClick, children, tone, disabled, testId }: { label: string; onClick: () => void; children: ReactNode; tone?: 'primary' | 'danger'; disabled?: boolean; testId?: string }) {
  const cls =
    tone === 'primary'
      ? 'bg-primary-container text-white hover:opacity-90'
      : tone === 'danger'
        ? 'bg-error text-on-primary hover:opacity-90'
        : 'border border-outline-variant text-on-surface hover:bg-surface-container';
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${cls}`}
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill={tone ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}
export default function SqlEditorPane({
  tabs,
  activeTabId,
  connections,
  databaseByConnection = {},
  draftSavedAt = null,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onUpdateTab,
  onSaveScript,
  onQueryExecuted,
}: Props) {
  const dark = useTheme()[0] === 'dark';
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const completionDisposableRef = useRef<{ dispose: () => void } | null>(null);

  const [runningQueryId, setRunningQueryId] = useState<string | null>(null);
  const [result, setResult] = useState<SqlQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingProdSql, setPendingProdSql] = useState<{ sql: string; explain: boolean } | null>(null);

  const activeConn = connections.find((c) => c.id === activeTab?.connectionId) ?? null;
  const [resultTab, setResultTab] = useState<'rows' | 'columns' | 'plan'>('rows');
  /** The database this tab runs on: its own choice, else the one picked for the connection, else the saved one. */
  const effectiveDb = activeTab?.database || (activeConn ? databaseByConnection[activeConn.id] || activeConn.database || '' : '');
  // Height of the editor card; the handle between the two cards changes it. Remembered between visits.
  const [editorH, setEditorH] = useState(() => {
    const n = Number(localStorage.getItem(EDITOR_H_KEY));
    return Number.isFinite(n) && n >= MIN_EDITOR_H ? n : 256;
  });
  const paneRef = useRef<HTMLDivElement>(null);
  const resizing = useRef<{ startY: number; startH: number } | null>(null);
  const clampH = (h: number) => clampEditorHeight(h, paneRef.current?.clientHeight ?? null);
  const saveH = (h: number) => {
    try {
      localStorage.setItem(EDITOR_H_KEY, String(h));
    } catch {
      /* storage unavailable */
    }
  };
  const onHandleDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    resizing.current = { startY: e.clientY, startH: editorH };
  };
  const onHandleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = resizing.current;
    if (r) setEditorH(clampH(r.startH + e.clientY - r.startY));
  };
  const onHandleUp = () => {
    if (resizing.current) saveH(editorH);
    resizing.current = null;
  };
  const onHandleKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 80 : 20;
    let next: number | null = null;
    if (e.key === 'ArrowUp') next = editorH - step;
    else if (e.key === 'ArrowDown') next = editorH + step;
    else if (e.key === 'Home') next = MIN_EDITOR_H;
    else if (e.key === 'End') next = 10_000;
    if (next === null) return;
    e.preventDefault();
    const h = clampH(next);
    setEditorH(h);
    saveH(h);
  };

  // Register schema-aware autocomplete when connection changes
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco || !activeConn || activeConn.disabled) return;

    let cancelled = false;
    void liteDbaApi
      .getAutocomplete(activeConn.id, activeTab?.database || databaseByConnection[activeConn.id] || undefined)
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
  }, [activeConn?.id, activeConn?.disabled, activeTab?.database, activeConn ? databaseByConnection[activeConn.id] : undefined]);

  useEffect(() => {
    return () => {
      completionDisposableRef.current?.dispose();
    };
  }, []);

  const getSqlToRun = (all = false): { sql: string; scope: RunScope } => {
    const ed = editorRef.current;
    const model = ed?.getModel();
    const sel = ed?.getSelection();
    const pos = ed?.getPosition();
    return pickSql(
      {
        selection: sel && !sel.isEmpty() && model ? model.getValueInRange(sel) : '',
        cursorLine: model && pos ? { number: pos.lineNumber, text: model.getLineContent(pos.lineNumber) } : null,
        all: activeTab?.sql ?? '',
      },
      all,
    );
  };
  const [ranScope, setRanScope] = useState<RunScope | null>(null);
  const runQuery = async (explain = false, confirmProdWrite = false, overrideSql?: string, all = false) => {
    if (!activeTab?.connectionId) {
      setError('Select a connection first.');
      return;
    }
    const picked = overrideSql === undefined ? getSqlToRun(all) : null;
    const sql = overrideSql ?? picked!.sql;
    if (!sql) {
      setError(
        picked?.scope.kind === 'line'
          ? `Line ${picked.scope.line} is empty. Put the cursor on a SQL line, select the text to run, or press Shift + Cmd/Ctrl + Enter to run everything.`
          : 'SQL editor is empty.',
      );
      return;
    }
    if (picked) setRanScope(picked.scope);

    const qid = crypto.randomUUID();
    setRunningQueryId(qid);
    setError(null);
    setPendingProdSql(null);
    try {
      const res = await liteDbaApi.executeQuery({
        connectionId: activeTab.connectionId,
        database: activeTab.database || databaseByConnection[activeTab.connectionId] || undefined,
        sql,
        explain,
        confirmProdWrite,
        queryId: qid,
      });
      setResult(res);
      setResultTab(explain ? 'plan' : 'rows');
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

  const runRef = useRef<typeof runQuery>(runQuery);
  runRef.current = runQuery;
  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    // monaco keeps the first closure it gets, so the shortcuts call the latest runQuery through a ref
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      void runRef.current(false, false);
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => {
      void runRef.current(false, false, undefined, true);
    });
  };

  if (!activeTab) return null;
  const hasPlan = Boolean(result?.explainPlan);
  const tabsNow: { id: 'rows' | 'columns' | 'plan'; label: string; show: boolean }[] = [
    { id: 'rows', label: 'Result Set', show: true },
    { id: 'columns', label: 'Columns', show: Boolean(result && result.columns.length > 0) },
    { id: 'plan', label: 'Execution Plan', show: hasPlan },
  ];
  const view = resultTab === 'plan' && !hasPlan ? 'rows' : resultTab === 'columns' && !(result && result.columns.length > 0) ? 'rows' : resultTab;
  return (
    <div ref={paneRef} className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-surface p-6">
      {/* Tab Bar + the target of the active tab */}
      <div className="mb-4 flex shrink-0 items-center gap-1 overflow-x-auto border-b border-outline-variant pb-2">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTab.id;
          return (
            <div
              key={tab.id}
              className={`group flex items-center gap-2 rounded-[10px] border px-3 py-1.5 font-mono text-[12px] transition-colors duration-100 ${isActive ? 'border-outline-variant bg-surface-lowest text-on-surface' : 'border-transparent text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
            >
              <button type="button" onClick={() => onSelectTab(tab.id)} className="max-w-[160px] truncate">
                {tab.title}
                {tab.dirty ? ' •' : ''}
              </button>
              {tabs.length > 1 && (
                <button type="button" aria-label={`Close ${tab.title}`} onClick={() => onCloseTab(tab.id)} className="text-[11px] text-on-surface-variant hover:text-on-surface">
                  ✕
                </button>
              )}
            </div>
          );
        })}
        <button type="button" onClick={onAddTab} className="rounded-[10px] px-2.5 py-1 text-sm text-on-surface-variant hover:bg-surface-container hover:text-accent" title="New SQL Tab">
          +
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-3">
        {draftSavedAt !== null && (
          <span role="status" data-testid="litedba-autosave" title="The SQL in your tabs is saved in this browser as you type" className="whitespace-nowrap text-[11px] text-on-surface-variant tnum">
            Draft saved {new Date(draftSavedAt).toLocaleTimeString('en-GB', { hour12: false })}
          </span>
        )}
        {activeConn && (
          <span data-testid="litedba-target" className="shrink-0 whitespace-nowrap rounded-full border border-outline-variant bg-secondary-container/40 px-3 py-1 font-mono text-[12px]">
            {activeConn.name}
            {effectiveDb ? ` · ${effectiveDb}` : ''}
          </span>
        )}
        </div>
      </div>
      {/* Editor card: toolbar + Monaco */}
      <div className="shrink-0 overflow-hidden rounded-[10px] border border-outline-variant bg-surface-lowest">
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 text-xs">
          {runningQueryId ? (
            <IconButton label="Cancel query" onClick={handleCancel} tone="danger" testId="litedba-cancel">
              <path d="M6 6h12v12H6z" />
            </IconButton>
          ) : (
            <IconButton label="Execute SQL: the selection, or the line at the cursor (Cmd/Ctrl + Enter). Shift + Cmd/Ctrl + Enter runs the whole editor." onClick={() => void runQuery(false, false)} tone="primary" testId="litedba-execute">
              <path d="M7 4l13 8-13 8z" />
            </IconButton>
          )}
          <IconButton label="Explain Plan" onClick={() => void runQuery(true, false)} disabled={Boolean(runningQueryId)} testId="litedba-explain">
            <path d="M5 4h4v4H5z" />
            <path d="M15 4h4v4h-4z" />
            <path d="M10 16h4v4h-4z" />
            <path d="M7 8v3h10V8" />
            <path d="M12 11v5" />
          </IconButton>
          <IconButton label="Format SQL" onClick={handleFormat} testId="litedba-format">
            <path d="M4 6h16" />
            <path d="M4 12h10" />
            <path d="M4 18h16" />
          </IconButton>
          <IconButton label="Save Script" onClick={() => onSaveScript(activeTab)} testId="litedba-save-script">
            <path d="M5 4h11l3 3v13H5z" />
            <path d="M8 4v5h7V4" />
            <path d="M8 20v-6h8v6" />
          </IconButton>
          {activeConn?.readOnly && <span className="ml-auto rounded border border-warning/40 bg-warning/10 px-2 py-0.5 font-mono text-[11px] text-warning">READ-ONLY</span>}
        </div>
        {/* Monaco Editor */}
        <div style={{ height: editorH }} className="border-t border-outline-variant" data-testid="litedba-editor-box">
          <Editor
            height="100%"
            defaultLanguage="sql"
            theme={dark ? 'vs-dark' : 'light'}
            value={activeTab.sql}
            onChange={(val) => onUpdateTab(activeTab.id, { sql: val ?? '', dirty: true })}
            onMount={handleMount}
            options={{ minimap: { enabled: false }, fontSize: 13, fontFamily: '"Source Code Pro", monospace', automaticLayout: true, scrollBeyondLastLine: false, tabSize: 2 }}
          />
        </div>
      </div>
      {/* Drag to resize: the editor card gets taller or shorter, the results card takes the rest. */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize editor"
        aria-valuenow={editorH}
        aria-valuemin={MIN_EDITOR_H}
        tabIndex={0}
        title="Drag to resize (arrow keys work too)"
        data-testid="litedba-resize"
        onPointerDown={onHandleDown}
        onPointerMove={onHandleMove}
        onPointerUp={onHandleUp}
        onPointerCancel={onHandleUp}
        onKeyDown={onHandleKey}
        onDoubleClick={() => {
          setEditorH(256);
          saveH(256);
        }}
        className="group flex h-4 shrink-0 cursor-row-resize touch-none items-center justify-center focus-visible:outline-none"
      >
        <span className="h-1.5 w-14 rounded-full bg-outline-variant transition-colors duration-100 group-hover:bg-accent group-focus-visible:bg-accent group-active:bg-accent" />
      </div>
      {/* Results card */}
      <div className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-[10px] border border-outline-variant bg-surface-lowest">
        <div className="flex flex-wrap items-center gap-x-4 border-b border-outline-variant px-4">
          <div className="flex gap-1" role="tablist" aria-label="Result sections">
            {tabsNow
              .filter((t) => t.show)
              .map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={view === t.id}
                  data-testid={`litedba-result-tab-${t.id}`}
                  onClick={() => setResultTab(t.id)}
                  className={`-mb-px border-b-2 px-2.5 py-2.5 text-[13px] font-medium transition-colors duration-100 ${view === t.id ? 'border-accent text-accent' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}
                >
                  {t.label}
                </button>
              ))}
          </div>
          <span data-testid="litedba-result-stats" className="tnum ml-auto font-mono text-[12px] text-on-surface-variant">
            {runningQueryId ? (
              'Executing query…'
            ) : result ? (
              <>
                {ranScope && <span data-testid="litedba-ran-scope">{scopeLabel(ranScope)} · </span>}
                <span className="text-success">{result.rowCount} rows</span>
                {result.affectedRows !== undefined ? ` · ${result.affectedRows} affected` : ''} · {result.durationMs} ms{result.truncated ? ' (truncated)' : ''}
              </>
            ) : (
              'Ready'
            )}
          </span>
        </div>
        {error && <div className="m-3 rounded-[10px] border border-error/40 bg-error/10 px-3 py-2 font-mono text-xs text-error">{error}</div>}
        {view === 'plan' && result?.explainPlan ? (
          <pre className="flex-1 overflow-auto p-4 font-mono text-xs text-accent">{result.explainPlan}</pre>
        ) : view === 'columns' && result ? (
          <div className="flex-1 overflow-auto">
            <table className="w-full border-collapse text-left font-mono text-xs" data-testid="litedba-columns">
              <thead className="sticky top-0 bg-surface-container text-on-surface-variant">
                <tr>
                  <th className="px-4 py-2 font-medium">#</th>
                  <th className="px-4 py-2 font-medium">Name</th>
                  <th className="px-4 py-2 font-medium">Type</th>
                </tr>
              </thead>
              <tbody>
                {result.columns.map((c, i) => (
                  <tr key={c.name} className="border-b border-outline-variant/60">
                    <td className="tnum px-4 py-1.5 text-on-surface-variant">{i + 1}</td>
                    <td className="px-4 py-1.5">{c.name}</td>
                    <td className="px-4 py-1.5 text-on-surface-variant">{c.dataType ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : result && result.columns.length > 0 ? (
          <div className="flex-1 overflow-auto">
            <table className="w-full border-collapse text-left font-mono text-xs" data-testid="litedba-rows">
              <thead className="sticky top-0 bg-surface-container text-on-surface-variant">
                <tr>
                  <th className="px-4 py-2 font-medium">#</th>
                  {result.columns.map((c) => (
                    <th key={c.name} className="px-4 py-2 font-medium">
                      {c.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, idx) => (
                  <tr key={idx} className="border-b border-outline-variant/60 hover:bg-surface-container/60">
                    <td className="tnum px-4 py-1.5 text-on-surface-variant">{idx + 1}</td>
                    {result.columns.map((c) => {
                      const val = row[c.name];
                      return (
                        <td key={c.name} className="max-w-xs truncate px-4 py-1.5">
                          {val === null || val === undefined ? <span className="italic text-muted">NULL</span> : typeof val === 'object' ? JSON.stringify(val) : String(val)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : result ? (
          <div className="p-4 font-mono text-xs text-success">Query executed successfully ({result.affectedRows ?? 0} rows affected, {result.durationMs} ms).</div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-xs text-on-surface-variant">Run a SQL query (Cmd/Ctrl + Enter) to see results.</div>
        )}
      </div>
      {pendingProdSql && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl border border-error/40 bg-surface-low p-5 text-on-surface shadow-2xl">
            <h3 className="font-display text-sm font-bold text-error">Confirm Write on Production Connection</h3>
            <p className="mt-2 text-xs text-on-surface">
              You are about to execute a write/DDL statement on <strong className="text-on-surface">{activeConn?.name}</strong>:
            </p>
            <pre className="mt-2 max-h-32 overflow-auto rounded-lg border border-outline-variant bg-surface-low p-2 font-mono text-[11px] text-warning">
              {pendingProdSql.sql}
            </pre>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingProdSql(null)}
                className="rounded-lg border border-outline-variant px-3 py-1.5 text-xs text-on-surface-variant hover:text-on-surface"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void runQuery(pendingProdSql.explain, true, pendingProdSql.sql)}
                className="rounded-lg bg-error px-3 py-1.5 text-xs font-semibold text-on-primary hover:opacity-90"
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
