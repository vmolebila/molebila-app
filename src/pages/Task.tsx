import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { firstStatusOf, isDone, localDate, type StructureKind, type Task, type TaskView } from '../../shared/task';
import { parsePeriodSpec, rangeError, resolvePeriod, specLabel } from '../../shared/taskPeriod';
import { applyQuery, emptyQuery, filterOptions, groupTasks, periodHits, type BoardScope, type GroupBy, type Place, type QueryContext, type TaskQuery } from '../../shared/taskQuery';
import BellMenu from '../components/task/BellMenu';
import CalendarView from '../components/task/CalendarView';
import CsvDialog from '../components/task/CsvDialog';
import KanbanBoard, { type BoardCommit } from '../components/task/KanbanBoard';
import ListView from '../components/task/ListView';
import QuickAdd from '../components/task/QuickAdd';
import SettingsDialog from '../components/task/SettingsDialog';
import Sidebar from '../components/task/Sidebar';
import TaskDrawer from '../components/task/TaskDrawer';
import Toolbar, { type ScopeOption } from '../components/task/Toolbar';
import { ConfirmDialog, PromptDialog, btn } from '../components/task/ui';
import { useAuth } from '../lib/auth';
import { useTaskSync } from '../lib/useTaskSync';
import { useTasks } from '../lib/useTasks';
import { ShellActions, ShellNav, ShellTitle } from '../components/shell/ShellContext';

interface Prefs {
  view: TaskView;
  groupBy: GroupBy;
  scope: string;
  query: Omit<TaskQuery, 'search'>;
}

const prefsKey = (user: string) => `molebila.task.prefs.v1:${user}`;
function loadPrefs(user: string): Partial<Prefs> | null {
  try {
    const raw = localStorage.getItem(prefsKey(user));
    return raw ? (JSON.parse(raw) as Partial<Prefs>) : null;
  } catch {
    return null;
  }
}

const isTyping = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable);
};

type Toast = { kind: 'ok' | 'error'; text: string; id: number };
type Modal =
  | { kind: 'add' }
  | { kind: 'csv' }
  | { kind: 'settings' }
  | { kind: 'prompt'; title: string; label: string; initial?: string; confirm: string; onSubmit: (v: string) => void }
  | { kind: 'confirm'; title: string; message: string; confirm: string; onConfirm: () => void }
  | null;

export default function TaskPage() {
  const { user } = useAuth();
  const userKey = user?.email ?? 'local';
  const api = useTasks();
  const { tasks, structure, statuses, settings } = api;

  const saved = useMemo(() => loadPrefs(userKey), [userKey]);
  const [view, setView] = useState<TaskView>(saved?.view ?? 'list');
  const [groupBy, setGroupBy] = useState<GroupBy>(saved?.groupBy ?? 'none');
  const [scopeValue, setScopeValue] = useState(saved?.scope ?? 'all');
  const [query, setQuery] = useState<TaskQuery>(() => {
    const q = { ...emptyQuery(), ...(saved?.query ?? {}), search: '' };
    // The period comes from storage: keep it only when it is a valid choice.
    const parsed = parsePeriodSpec(q.period);
    const period = parsed && !rangeError(resolvePeriod(parsed, localDate(), 1)) ? parsed : null;
    return { ...q, period, periodKinds: Array.isArray(q.periodKinds) ? q.periodKinds : emptyQuery().periodKinds };
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [today, setToday] = useState(() => localDate());
  const searchRef = useRef<HTMLInputElement>(null);
  const [params, setParams] = useSearchParams();

  // Default view comes from Settings unless the user already picked one.
  const appliedDefault = useRef(false);
  useEffect(() => {
    if (appliedDefault.current || !settings) return;
    appliedDefault.current = true;
    if (!saved?.view) setView(settings.general.defaultView);
  }, [settings, saved]);

  useEffect(() => {
    try {
      const { search: _s, ...rest } = query;
      localStorage.setItem(prefsKey(userKey), JSON.stringify({ view, groupBy, scope: scopeValue, query: rest } satisfies Prefs));
    } catch {
      /* storage full or blocked */
    }
  }, [view, groupBy, scopeValue, query, userKey]);

  useEffect(() => {
    const id = window.setInterval(() => setToday(localDate()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const notify = useCallback((kind: 'ok' | 'error', text: string) => {
    const id = Date.now() + Math.random();
    setToast({ kind, text, id });
    window.setTimeout(() => setToast((t) => (t?.id === id ? null : t)), kind === 'error' ? 6000 : 3000);
  }, []);

  const syncError = api.jira.lastError || api.bitbucket.lastError;
  const lastSync = [api.jira.lastSyncAt, api.bitbucket.lastSyncAt].filter(Boolean).sort().at(-1);
  const sync = useTaskSync({ jira: api.jira, bitbucket: api.bitbucket, settings, reload: api.reload, notify });

  // A notification link (`/task?open=<id>`) opens that task.
  useEffect(() => {
    const id = params.get('open');
    if (!id || api.loading) return;
    if (tasks.some((t) => t.id === id)) setOpenId(id);
    else notify('error', 'Task dari notifikasi tidak ditemukan.');
    const next = new URLSearchParams(params);
    next.delete('open');
    setParams(next, { replace: true });
  }, [params, setParams, tasks, api.loading, notify]);

  const periodStartDay = settings?.general.periodStartDay ?? 1;
  const ctx: QueryContext = useMemo(() => ({ statuses, structure, today, periodStartDay }), [statuses, structure, today, periodStartDay]);

  // A saved place may point at a list that no longer exists.
  const place: Place = useMemo(() => {
    const p = query.place;
    if (!p) return null;
    const exists = p.kind === 'project' ? structure.projects.some((x) => x.id === p.id) : p.kind === 'folder' ? structure.folders.some((x) => x.id === p.id) : structure.lists.some((x) => x.id === p.id);
    return exists || api.loading ? p : null;
  }, [query.place, structure, api.loading]);
  const effQuery = useMemo(() => ({ ...query, place }), [query, place]);

  const filtered = useMemo(() => applyQuery(tasks, effQuery, ctx), [tasks, effQuery, ctx]);
  const groups = useMemo(() => groupTasks(filtered, groupBy, ctx), [filtered, groupBy, ctx]);
  // Why each listed task is there (only while a period filter is on).
  const hits = useMemo(() => (effQuery.period ? periodHits(filtered, effQuery, ctx) : undefined), [filtered, effQuery, ctx]);
  const periodText = effQuery.period ? specLabel(effQuery.period, today, periodStartDay) : '';
  const options = useMemo(() => filterOptions(tasks), [tasks]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const t of tasks) if (!t.archived && !isDone(t, statuses)) c[t.listId] = (c[t.listId] ?? 0) + 1;
    return c;
  }, [tasks, statuses]);
  const totalOpen = useMemo(() => Object.values(counts).reduce((a, b) => a + b, 0), [counts]);

  const scopes: ScopeOption[] = useMemo(() => {
    const list: ScopeOption[] = [
      { value: 'all', label: 'Semua (per kategori)', scope: { kind: 'all' } },
      { value: 'local', label: 'Task lokal', scope: { kind: 'local' } },
    ];
    const keys = [...new Set(statuses.filter((s) => s.source === 'jira' && s.projectKey).map((s) => s.projectKey as string))].sort();
    for (const k of keys) list.push({ value: `jira:${k}`, label: `Jira ${k}`, scope: { kind: 'jira', projectKey: k } });
    return list;
  }, [statuses]);
  const scope: BoardScope = (scopes.find((s) => s.value === scopeValue) ?? scopes[0]).scope;

  const openTask = openId ? tasks.find((t) => t.id === openId) : undefined;
  useEffect(() => {
    if (openId && !api.loading && !openTask) setOpenId(null);
  }, [openId, openTask, api.loading]);

  /* ---------- keyboard ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || modal) return;
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        setModal({ kind: 'add' });
      } else if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal]);

  /* ---------- actions ---------- */
  const guard = useCallback(
    async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        notify('error', (e as Error).message);
      }
    },
    [notify],
  );

  const toggleDone = (t: Task) => {
    const target = isDone(t, statuses) ? firstStatusOf(statuses, 'todo') : firstStatusOf(statuses, 'done');
    if (target) void guard(() => api.updateTask(t.id, { statusId: target.id }));
  };

  const onBoardCommit = (c: BoardCommit) =>
    void guard(async () => {
      if (c.statusId) await api.updateTask(c.task.id, { statusId: c.statusId });
      for (const r of c.ranks) await api.moveTask(r.id, { rank: r.rank });
    });

  const defaultListId = useMemo(() => {
    if (place?.kind === 'list') return place.id;
    if (place?.kind === 'folder') return structure.lists.find((l) => l.folderId === place.id)?.id ?? settings?.general.defaultListId ?? 'l_inbox';
    if (place?.kind === 'project') return structure.lists.find((l) => l.projectId === place.id)?.id ?? settings?.general.defaultListId ?? 'l_inbox';
    return settings?.general.defaultListId ?? 'l_inbox';
  }, [place, structure, settings]);

  const nameOf = (kind: StructureKind, id: string) => (kind === 'projects' ? structure.projects : kind === 'folders' ? structure.folders : structure.lists).find((x) => x.id === id)?.name ?? '';

  const sidebarActions = {
    onAdd: (kind: StructureKind, parent: { projectId?: string; folderId?: string }) =>
      setModal({
        kind: 'prompt',
        title: kind === 'projects' ? 'Project baru' : kind === 'folders' ? 'Folder baru' : 'List baru',
        label: 'Nama',
        confirm: 'Buat',
        onSubmit: (name) => {
          setModal(null);
          void guard(() => api.createStructure(kind, { name, ...parent }));
        },
      }),
    onRename: (kind: StructureKind, id: string, current: string) =>
      setModal({
        kind: 'prompt',
        title: 'Ubah nama',
        label: 'Nama',
        initial: current,
        confirm: 'Simpan',
        onSubmit: (name) => {
          setModal(null);
          void guard(() => api.renameStructure(kind, id, name));
        },
      }),
    onDelete: (kind: StructureKind, id: string, name: string) =>
      setModal({
        kind: 'confirm',
        title: `Hapus ${kind === 'projects' ? 'project' : kind === 'folders' ? 'folder' : 'list'}`,
        message: `Hapus "${name}"? Task di dalamnya dipindahkan ke Inbox, tidak dihapus.`,
        confirm: 'Hapus',
        onConfirm: () => {
          setModal(null);
          void guard(async () => {
            const moved = await api.deleteStructure(kind, id);
            if (moved) notify('ok', `${moved} task dipindahkan ke Inbox.`);
          });
        },
      }),
    onMoveTask: (taskId: string, listId: string) => {
      const t = tasks.find((x) => x.id === taskId);
      if (!t || t.listId === listId) return;
      if (t.parentId) {
        notify('error', 'Subtask ikut berpindah bersama task induknya.');
        return;
      }
      void guard(async () => {
        await api.moveTask(taskId, { listId });
        notify('ok', `Task dipindahkan ke ${nameOf('lists', listId)}.`);
      });
    },
  };

  if (api.loading) {
    return (
      <div className="flex h-full items-center justify-center bg-surface text-sm text-on-surface-variant" data-testid="task-loading">
        Memuat task…
      </div>
    );
  }
  if (api.error || !settings) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-surface p-6 text-center text-on-surface" role="alert" data-testid="task-error">
        <p className="max-w-md text-sm">{api.error || 'Data Task tidak dapat dimuat.'}</p>
        <button className={btn} onClick={() => void api.reload()}>
          Coba lagi
        </button>
        
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-surface text-on-surface" data-testid="task-page">
      <ShellTitle title="Tasks" />
      <ShellActions>
          {(api.jira.configured || api.bitbucket.configured) && (
            <span className="flex items-center gap-2" data-testid="sync-box">
              <span className={`hidden text-[11px] sm:inline ${syncError ? 'text-error' : 'text-on-surface-variant'}`} data-testid="sync-status" title={syncError ?? undefined}>
                {syncError ? 'Sync gagal' : lastSync ? `Sync ${new Date(lastSync).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}` : 'Belum sync'}
              </span>
              <button type="button" data-testid="sync-btn" className={btn} disabled={sync.running} aria-busy={sync.running} onClick={() => void sync.syncNow()}>
                {sync.running ? 'Menyinkronkan…' : 'Sync'}
              </button>
            </span>
          )}
          <BellMenu pulse={api.version} onOpenTask={(id) => setOpenId(id)} />
          <button type="button" data-testid="settings-btn" className={btn} onClick={() => setModal({ kind: 'settings' })}>
            Pengaturan
          </button>
              </ShellActions>

      <ShellNav>
          <Sidebar structure={structure} counts={counts} total={totalOpen} place={place} onPlace={(p) => setQuery((q) => ({ ...q, place: p }))} actions={sidebarActions} />
      </ShellNav>
      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col gap-4 p-6">
          <Toolbar
            query={effQuery}
            onQuery={setQuery}
            groupBy={groupBy}
            onGroupBy={setGroupBy}
            view={view}
            onView={setView}
            scopes={scopes}
            scopeValue={scopes.some((s) => s.value === scopeValue) ? scopeValue : 'all'}
            onScope={setScopeValue}
            assignees={options.assignees}
            labels={options.labels}
            statuses={statuses}
            searchRef={searchRef}
            shown={filtered.length}
            total={tasks.filter((t) => query.archived !== 'hide' || !t.archived).length}
            onNew={() => setModal({ kind: 'add' })}
            onCsv={() => setModal({ kind: 'csv' })}
            today={today}
            periodStartDay={periodStartDay}
          />
          <div className="min-h-0 flex-1">
            {view === 'calendar' ? (
              <CalendarView
                tasks={filtered}
                statuses={statuses}
                today={today}
                weekStart={settings.general.weekStart}
                onOpen={setOpenId}
                onReject={(m) => notify('error', m)}
                onDue={(t, date) => void guard(() => api.updateTask(t.id, { dueDate: date }))}
              />
            ) : view === 'list' ? (
              <ListView groups={groups} all={tasks} statuses={statuses} today={today} onOpen={setOpenId} onToggleDone={toggleDone} showGroupHeaders={groupBy !== 'none'} hits={hits} emptyText={effQuery.period ? `Tidak ada task dengan aktivitas pada ${periodText}.` : undefined} />
            ) : (
              <KanbanBoard tasks={filtered} all={tasks} statuses={statuses} scope={scope} today={today} onOpen={setOpenId} onCommit={onBoardCommit} onReject={(m) => notify('error', m)} hits={hits} />
            )}
          </div>
        </main>
      </div>

      {openTask && <TaskDrawer task={openTask} all={tasks} statuses={statuses} structure={structure} api={api} onClose={() => setOpenId(null)} onOpen={setOpenId} notify={notify} />}

      {modal?.kind === 'add' && (
        <QuickAdd
          structure={structure}
          defaultListId={defaultListId}
          onClose={() => setModal(null)}
          onCreate={async (input) => {
            try {
              await api.createTask(input);
              setModal(null);
              notify('ok', 'Task dibuat.');
            } catch (e) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}
      {modal?.kind === 'csv' && <CsvDialog filtered={filtered} all={tasks} statuses={statuses} structure={structure} onClose={() => setModal(null)} />}
      {modal?.kind === 'settings' && <SettingsDialog api={api} notify={notify} onClose={() => setModal(null)} />}
      {modal?.kind === 'prompt' && <PromptDialog title={modal.title} label={modal.label} initial={modal.initial} confirm={modal.confirm} onSubmit={modal.onSubmit} onClose={() => setModal(null)} />}
      {modal?.kind === 'confirm' && <ConfirmDialog title={modal.title} message={modal.message} confirm={modal.confirm} danger onConfirm={modal.onConfirm} onClose={() => setModal(null)} />}

      {toast && (
        <div
          role={toast.kind === 'error' ? 'alert' : 'status'}
          data-testid="toast"
          className={`fixed bottom-4 left-1/2 z-[60] max-w-[90vw] -translate-x-1/2 rounded-lg border px-4 py-2 text-sm shadow-xl ${toast.kind === 'error' ? 'border-error/50 bg-red-950/90 text-error' : 'border-accent/40 bg-surface-low text-on-surface'}`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
