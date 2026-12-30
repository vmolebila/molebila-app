import { useEffect, useState } from 'react';
import { LIMITS, PRIORITIES, PRIORITY_LABEL, firstStatusOf, isDone, statusById, type Priority, type Status, type Structure, type Task, type TaskPatch } from '../../../shared/task';
import { isStale } from '../../lib/useTaskSync';
import type { TasksApi } from '../../lib/useTasks';
import { Avatar, Chip, ConfirmDialog, PriorityIcon, StatusBadge, btn, btnDanger, btnPrimary, field, fmtDate } from './ui';

type Notify = (kind: 'ok' | 'error', text: string) => void;

export function listOptions(structure: Structure): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  for (const p of [...structure.projects].sort((a, b) => a.order - b.order)) {
    for (const l of structure.lists.filter((x) => x.projectId === p.id).sort((a, b) => a.order - b.order)) {
      const f = l.folderId ? structure.folders.find((x) => x.id === l.folderId) : undefined;
      out.push({ id: l.id, label: [p.name, f?.name, l.name].filter(Boolean).join(' / ') });
    }
  }
  return out;
}

export const PR_STATE_LABEL: Record<string, string> = { OPEN: 'Open', MERGED: 'Merged', DECLINED: 'Declined', SUPERSEDED: 'Superseded' };
export const PR_STATE_STYLE: Record<string, string> = {
  OPEN: 'bg-accent/20 text-accent',
  MERGED: 'bg-accent/20 text-accent',
  DECLINED: 'bg-error/20 text-error',
  SUPERSEDED: 'bg-surface-high text-on-surface-variant',
};

const Label = ({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) => (
  <label htmlFor={htmlFor} className="mb-1 block text-[11px] uppercase tracking-widest text-on-surface-variant">
    {children}
  </label>
);

export default function TaskDrawer({
  task,
  all,
  statuses,
  structure,
  api,
  onClose,
  onOpen,
  notify,
}: {
  task: Task;
  all: Task[];
  statuses: Status[];
  structure: Structure;
  api: TasksApi;
  onClose: () => void;
  onOpen: (id: string) => void;
  notify: Notify;
}) {
  const locked = Boolean(task.jira);
  const [title, setTitle] = useState(task.title);
  const [desc, setDesc] = useState(task.description);
  const [labelDraft, setLabelDraft] = useState('');
  const [checkDraft, setCheckDraft] = useState('');
  const [subDraft, setSubDraft] = useState('');
  const [commentDraft, setCommentDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [editingComment, setEditingComment] = useState<{ id: string; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState(task.note ?? '');
  const [cmState, setCmState] = useState<{ loading: boolean; error: string }>({ loading: false, error: '' });

  // Drafts follow the task only when another task is opened (never overwrite typing on refresh).
  useEffect(() => {
    setTitle(task.title);
    setDesc(task.description);
    setLabelDraft('');
    setCheckDraft('');
    setSubDraft('');
    setCommentDraft('');
    setEditing(null);
    setEditingComment(null);
    setNote(task.note ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);

  // Jira comments are loaded when a Jira task is opened (at most every 5 minutes, R11.6).
  const fetchedAt = task.jira?.commentsFetchedAt;
  const isJira = Boolean(task.jira);
  useEffect(() => {
    if (!isJira) return;
    if (fetchedAt && Date.now() - Date.parse(fetchedAt) < 5 * 60_000) return;
    let alive = true;
    setCmState({ loading: true, error: '' });
    api
      .loadJiraComments(task.id)
      .then(() => alive && setCmState({ loading: false, error: '' }))
      .catch((e: Error) => alive && setCmState({ loading: false, error: e.message }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, isJira]);

  const run = async <T,>(p: Promise<T>): Promise<T | undefined> => {
    try {
      return await p;
    } catch (e) {
      notify('error', (e as Error).message);
      return undefined;
    }
  };
  const patch = (p: TaskPatch) => run(api.updateTask(task.id, p));

  const children = all.filter((t) => t.parentId === task.id);
  const parent = task.parentId ? all.find((t) => t.id === task.parentId) : undefined;
  const done = isDone(task, statuses);
  const localStatuses = statuses.filter((s) => s.source === 'local').sort((a, b) => a.order - b.order);
  const toggleDone = (t: Task) => {
    const target = isDone(t, statuses) ? firstStatusOf(statuses, 'todo') : firstStatusOf(statuses, 'done');
    if (target) void run(api.updateTask(t.id, { statusId: target.id }));
  };

  const addLabel = () => {
    const v = labelDraft.trim();
    setLabelDraft('');
    if (!v || task.labels.some((l) => l.toLowerCase() === v.toLowerCase())) return;
    void patch({ labels: [...task.labels, v] });
  };
  const setChecklist = (checklist: Task['checklist']) => void patch({ checklist });

  return (
    <aside
      aria-label="Detail task"
      data-testid="task-drawer"
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-outline-variant bg-surface-low shadow-2xl md:w-[30rem]"
      onKeyDown={(e) => e.key === 'Escape' && !(e.target as HTMLElement).closest('[role=dialog][aria-modal]') && onClose()}
    >
      <header className="flex items-center gap-2 border-b border-outline-variant px-4 py-2.5">
        <span className="font-mono text-xs text-on-surface-variant" data-testid="drawer-key">
          {task.jira?.key ?? 'LOKAL'}
        </span>
        {locked && <Chip tone="jira">Jira</Chip>}
        {task.jira?.missingSince && <Chip>Tidak lagi di Jira</Chip>}
        {task.jira && isStale(task.jira.lastSyncedAt, api.settings?.jira.intervalMin ?? 15) && (
          <span title={`Terakhir sync: ${new Date(task.jira.lastSyncedAt).toLocaleString('id-ID')}`} data-testid="stale-chip">
            <Chip>Data lama</Chip>
          </span>
        )}
        {task.archived && <Chip>Arsip</Chip>}
        {task.jira && (
          <a href={/^https?:\/\//i.test(task.jira.url) ? task.jira.url : undefined} target="_blank" rel="noreferrer noopener" className="text-xs text-accent hover:underline">
            Buka di Jira ↗
          </a>
        )}
        <button type="button" onClick={onClose} aria-label="Tutup detail" data-testid="drawer-close" className="ml-auto rounded px-2 py-1 text-on-surface-variant hover:bg-surface-high hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          ✕
        </button>
      </header>

      <div className="flex-1 space-y-4 overflow-auto px-4 py-3 pm-scroll">
        {parent && (
          <p className="text-xs text-on-surface-variant">
            Subtask dari{' '}
            <button type="button" className="text-accent hover:underline" onClick={() => onOpen(parent.id)}>
              {parent.title}
            </button>
          </p>
        )}
        <div>
          <Label htmlFor="d-title">Judul</Label>
          <input
            id="d-title"
            data-testid="drawer-title"
            className={`${field} w-full text-sm font-semibold`}
            value={title}
            maxLength={LIMITS.title}
            disabled={locked}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => {
              const v = title.trim();
              if (!v) setTitle(task.title);
              else if (v !== task.title) void patch({ title: v });
            }}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="d-status">Status</Label>
            {locked ? (
              <div className="py-1.5">
                <StatusBadge status={statusById(statuses, task.statusId)} />
              </div>
            ) : (
              <select id="d-status" data-testid="drawer-status" className={`${field} w-full`} value={task.statusId} onChange={(e) => void patch({ statusId: e.target.value })}>
                {localStatuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div>
            <Label htmlFor="d-priority">Prioritas</Label>
            {locked ? (
              <div className="py-1.5">
                <PriorityIcon priority={task.priority} label={task.jira?.priorityName} withText />
              </div>
            ) : (
              <select id="d-priority" data-testid="drawer-priority" className={`${field} w-full`} value={task.priority} onChange={(e) => void patch({ priority: e.target.value as Priority })}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABEL[p]}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div>
            <Label htmlFor="d-due">Jatuh tempo</Label>
            {locked ? (
              <div className="py-1.5 text-sm text-on-surface">{task.dueDate ? fmtDate(task.dueDate) : '—'}</div>
            ) : (
              <input id="d-due" data-testid="drawer-due" type="date" className={`${field} w-full`} value={task.dueDate ?? ''} onChange={(e) => void patch({ dueDate: e.target.value || null })} />
            )}
          </div>
          <div>
            <Label htmlFor="d-list">List</Label>
            <select id="d-list" data-testid="drawer-list" className={`${field} w-full`} value={task.listId} disabled={Boolean(task.parentId)} onChange={(e) => void run(api.moveTask(task.id, { listId: e.target.value }))}>
              {listOptions(structure).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {task.jira?.assignee && (
          <div>
            <Label>Assignee (Jira)</Label>
            <div className="flex items-center gap-2 text-sm text-on-surface">
              <Avatar name={task.jira.assignee.displayName} url={task.jira.assignee.avatarUrl} />
              {task.jira.assignee.displayName}
            </div>
          </div>
        )}

        <div>
          <Label htmlFor="d-label">Label</Label>
          <div className="mb-1.5 flex flex-wrap gap-1">
            {task.jira?.labels.map((l) => (
              <Chip key={`j${l}`} tone="jira">
                {l}
              </Chip>
            ))}
            {task.labels.map((l) => (
              <span key={l} className="inline-flex items-center gap-1 rounded bg-surface-high px-1.5 py-0.5 text-[11px] text-on-surface">
                {l}
                <button type="button" aria-label={`Hapus label ${l}`} className="text-on-surface-variant hover:text-on-surface" onClick={() => void patch({ labels: task.labels.filter((x) => x !== l) })}>
                  ×
                </button>
              </span>
            ))}
          </div>
          <input
            id="d-label"
            data-testid="drawer-label"
            className={`${field} w-full`}
            placeholder="Tambah label, tekan Enter"
            value={labelDraft}
            maxLength={LIMITS.label}
            onChange={(e) => setLabelDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addLabel();
              }
            }}
            onBlur={addLabel}
          />
        </div>

        <div>
          <Label htmlFor="d-desc">Deskripsi</Label>
          {locked ? (
            <p className="whitespace-pre-wrap break-words rounded border border-outline-variant/60 bg-surface-lowest p-2 text-sm text-on-surface">{task.jira?.description || task.description || '—'}</p>
          ) : (
            <textarea
              id="d-desc"
              data-testid="drawer-desc"
              rows={4}
              maxLength={LIMITS.description}
              className={`${field} w-full resize-y`}
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              onBlur={() => desc !== task.description && void patch({ description: desc })}
            />
          )}
        </div>

        {locked && (
          <div>
            <Label htmlFor="d-note">Catatan lokal</Label>
            <textarea
              id="d-note"
              data-testid="drawer-note"
              rows={3}
              maxLength={LIMITS.description}
              className={`${field} w-full resize-y`}
              placeholder="Catatan pribadi, tidak dikirim ke Jira"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => note !== (task.note ?? '') && void patch({ note })}
            />
          </div>
        )}

        <section aria-label="Checklist">
          <Label>
            Checklist {task.checklist.length > 0 && `(${task.checklist.filter((c) => c.done).length}/${task.checklist.length})`}
          </Label>
          <ul className="space-y-1">
            {task.checklist.map((c) => (
              <li key={c.id} className="flex items-center gap-2" data-testid="check-item">
                <input type="checkbox" className="accent-cyan-400" aria-label={`Selesai: ${c.text}`} checked={c.done} onChange={() => setChecklist(task.checklist.map((x) => (x.id === c.id ? { ...x, done: !x.done } : x)))} />
                {editing?.id === c.id ? (
                  <input
                    autoFocus
                    className={`${field} min-w-0 flex-1`}
                    value={editing.text}
                    maxLength={LIMITS.checklistText}
                    onChange={(e) => setEditing({ id: c.id, text: e.target.value })}
                    onBlur={() => {
                      const v = editing.text.trim();
                      setEditing(null);
                      if (v && v !== c.text) setChecklist(task.checklist.map((x) => (x.id === c.id ? { ...x, text: v } : x)));
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  />
                ) : (
                  <button type="button" className={`min-w-0 flex-1 truncate text-left text-sm ${c.done ? 'text-on-surface-variant line-through' : 'text-on-surface'}`} onClick={() => setEditing({ id: c.id, text: c.text })} title="Klik untuk mengubah">
                    {c.text}
                  </button>
                )}
                <button type="button" aria-label={`Hapus item ${c.text}`} className="text-on-surface-variant hover:text-error" onClick={() => setChecklist(task.checklist.filter((x) => x.id !== c.id))}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
          <input
            data-testid="check-add"
            aria-label="Tambah item checklist"
            className={`${field} mt-1.5 w-full`}
            placeholder="Tambah item, tekan Enter"
            value={checkDraft}
            maxLength={LIMITS.checklistText}
            disabled={task.checklist.length >= LIMITS.checklistItems}
            onChange={(e) => setCheckDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !checkDraft.trim()) return;
              e.preventDefault();
              setChecklist([...task.checklist, { id: '', text: checkDraft.trim(), done: false }]);
              setCheckDraft('');
            }}
          />
        </section>

        {!task.parentId && (
          <section aria-label="Subtask">
            <Label>
              Subtask {children.length + (task.jira?.subtasks.length ?? 0) > 0 && `(${children.filter((c) => isDone(c, statuses)).length + (task.jira?.subtasks.filter((s) => s.category === 'done').length ?? 0)}/${children.length + (task.jira?.subtasks.length ?? 0)})`}
            </Label>
            <ul className="space-y-1">
              {task.jira?.subtasks.map((s) => (
                <li key={s.key} className="flex items-center gap-2 text-sm text-on-surface">
                  <span className="font-mono text-[11px] text-on-surface-variant">{s.key}</span>
                  <span className="min-w-0 flex-1 truncate">{s.summary}</span>
                  <Chip tone="jira">{s.statusName}</Chip>
                </li>
              ))}
              {children.map((c) => (
                <li key={c.id} className="flex items-center gap-2" data-testid="subtask-item">
                  <input type="checkbox" className="accent-cyan-400" aria-label={`Selesai: ${c.title}`} checked={isDone(c, statuses)} onChange={() => toggleDone(c)} />
                  <button type="button" className={`min-w-0 flex-1 truncate text-left text-sm hover:underline ${isDone(c, statuses) ? 'text-on-surface-variant line-through' : 'text-on-surface'}`} onClick={() => onOpen(c.id)}>
                    {c.title}
                  </button>
                  <button type="button" aria-label={`Hapus subtask ${c.title}`} className="text-on-surface-variant hover:text-error" onClick={() => void run(api.deleteTask(c.id))}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
            <input
              data-testid="sub-add"
              aria-label="Tambah subtask"
              className={`${field} mt-1.5 w-full`}
              placeholder="Tambah subtask, tekan Enter"
              value={subDraft}
              maxLength={LIMITS.title}
              onChange={(e) => setSubDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !subDraft.trim()) return;
                e.preventDefault();
                const t = subDraft.trim();
                setSubDraft('');
                void run(api.createTask({ title: t, parentId: task.id }));
              }}
            />
          </section>
        )}

        {task.bitbucket && (task.bitbucket.prs.length > 0 || task.bitbucket.branches.length > 0) && (
          <section aria-label="Bitbucket" data-testid="bb-section">
            <Label>Bitbucket {task.bitbucket.prs.length > 0 && `· Pull request (${task.bitbucket.prs.length})`}</Label>
            <ul className="space-y-2">
              {task.bitbucket.prs.map((p) => (
                <li key={`${p.repo}#${p.id}`} className="rounded border border-outline-variant/60 bg-surface-lowest p-2 text-sm" data-testid="pr-item">
                  <div className="flex items-start gap-2">
                    <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${PR_STATE_STYLE[p.state]}`} data-testid="pr-state">
                      {PR_STATE_LABEL[p.state]}
                    </span>
                    {p.url ? (
                      <a href={p.url} target="_blank" rel="noreferrer noopener" className="min-w-0 flex-1 break-words text-accent hover:underline">
                        {p.title}
                      </a>
                    ) : (
                      <span className="min-w-0 flex-1 break-words">{p.title}</span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-on-surface-variant">
                    {p.repo} #{p.id}
                    {p.author && ` · ${p.author}`} · {p.sourceBranch} → {p.destinationBranch}
                  </div>
                  {p.reviewers.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
                      {p.reviewers.map((r) => (
                        <span key={r.name} className={`rounded px-1.5 py-0.5 ${r.approved ? 'bg-success/15 text-success' : 'bg-surface-high text-on-surface-variant'}`} title={r.approved ? 'Sudah approve' : 'Belum approve'}>
                          {r.approved ? '✓ ' : ''}
                          {r.name}
                        </span>
                      ))}
                    </div>
                  )}
                  {p.commits.length > 0 && (
                    <details className="mt-1 text-[11px] text-on-surface-variant">
                      <summary className="cursor-pointer">Commit ({p.commits.length})</summary>
                      <ul className="mt-1 space-y-0.5">
                        {p.commits.map((c) => (
                          <li key={c.hash}>
                            <span className="font-mono text-on-surface-variant">{c.hash.slice(0, 7)}</span> {c.message}
                            {c.author && <span className="text-on-surface-variant"> · {c.author}</span>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              ))}
            </ul>
            {task.bitbucket.branches.length > 0 && (
              <div className="mt-2">
                <div className="mb-1 text-[11px] uppercase tracking-widest text-on-surface-variant">Branch</div>
                <ul className="space-y-0.5 text-xs" data-testid="branch-list">
                  {task.bitbucket.branches.map((b) => (
                    <li key={`${b.repo}:${b.name}`} className="truncate">
                      <span className="text-on-surface-variant">{b.repo} / </span>
                      {b.url ? (
                        <a href={b.url} target="_blank" rel="noreferrer noopener" className="font-mono text-accent hover:underline">
                          {b.name}
                        </a>
                      ) : (
                        <span className="font-mono">{b.name}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="mt-1 text-[11px] text-muted">Dibaca dari Bitbucket pada {new Date(task.bitbucket.lastSyncedAt).toLocaleString('id-ID')}.</p>
          </section>
        )}

        <section aria-label="Komentar">
          <Label>Komentar ({task.comments.length})</Label>
          {cmState.loading && <p className="mb-1 text-xs text-on-surface-variant" data-testid="comments-loading">Memuat komentar Jira…</p>}
          {cmState.error && <p className="mb-1 text-xs text-error" role="alert">Komentar Jira tidak dapat dimuat: {cmState.error}</p>}
          <ul className="space-y-2">
            {task.comments.map((c) => (
              <li key={c.id} className="rounded border border-outline-variant/60 bg-surface-lowest p-2 text-sm" data-testid="comment">
                <div className="mb-1 flex items-center gap-2 text-[11px] text-on-surface-variant">
                  <span>{new Date(c.createdAt).toLocaleString('id-ID')}</span>
                  {c.source === 'jira' && <Chip tone="jira">Jira{c.author ? ` · ${c.author}` : ''}</Chip>}
                  {c.source === 'local' && (
                    <span className="ml-auto flex gap-2">
                      <button type="button" className="hover:text-on-surface" onClick={() => setEditingComment({ id: c.id, text: c.body })}>
                        ubah
                      </button>
                      <button type="button" className="hover:text-error" onClick={() => void run(api.deleteComment(task.id, c.id))}>
                        hapus
                      </button>
                    </span>
                  )}
                </div>
                {editingComment?.id === c.id ? (
                  <div>
                    <textarea autoFocus aria-label="Ubah komentar" rows={3} maxLength={LIMITS.comment} className={`${field} w-full`} value={editingComment.text} onChange={(e) => setEditingComment({ id: c.id, text: e.target.value })} />
                    <div className="mt-1 flex gap-2">
                      <button
                        type="button"
                        className={btnPrimary}
                        disabled={!editingComment.text.trim()}
                        onClick={() => {
                          const v = editingComment.text.trim();
                          setEditingComment(null);
                          if (v !== c.body) void run(api.updateComment(task.id, c.id, v));
                        }}
                      >
                        Simpan
                      </button>
                      <button type="button" className={btn} onClick={() => setEditingComment(null)}>
                        Batal
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap break-words text-on-surface">{c.body}</p>
                )}
              </li>
            ))}
          </ul>
          <textarea data-testid="comment-add" aria-label="Tulis komentar" rows={2} maxLength={LIMITS.comment} className={`${field} mt-1.5 w-full resize-y`} placeholder="Tulis komentar…" value={commentDraft} onChange={(e) => setCommentDraft(e.target.value)} />
          <button
            type="button"
            data-testid="comment-send"
            className={`${btnPrimary} mt-1`}
            disabled={!commentDraft.trim()}
            onClick={() => {
              const b = commentDraft.trim();
              setCommentDraft('');
              void run(api.addComment(task.id, b));
            }}
          >
            Kirim
          </button>
        </section>
      </div>

      <footer className="flex items-center gap-2 border-t border-outline-variant px-4 py-2.5">
        <button type="button" className={btn} data-testid="drawer-done" disabled={locked} onClick={() => toggleDone(task)}>
          {done ? 'Buka kembali' : 'Tandai selesai'}
        </button>
        <button type="button" className={btn} data-testid="drawer-archive" onClick={() => void patch({ archived: !task.archived })}>
          {task.archived ? 'Keluarkan dari arsip' : 'Arsipkan'}
        </button>
        <button type="button" className={`${btnDanger} ml-auto`} data-testid="drawer-delete" onClick={() => setConfirmDelete(true)}>
          Hapus
        </button>
      </footer>
      {confirmDelete && (
        <ConfirmDialog
          title="Hapus task"
          message={`Hapus "${task.title}"${children.length ? ` dan ${children.length} subtask-nya` : ''}? Tindakan ini tidak bisa dibatalkan.${locked ? ' Task ini akan muncul lagi saat sync berikutnya selama masih ada di Jira. Untuk menyembunyikannya, gunakan Arsipkan.' : ''}`}
          confirm="Hapus"
          danger
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            setConfirmDelete(false);
            try {
              await api.deleteTask(task.id);
              onClose();
            } catch (e) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}
    </aside>
  );
}
