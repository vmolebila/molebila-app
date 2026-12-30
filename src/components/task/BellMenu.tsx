import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { localDate, type NotificationItem } from '../../../shared/task';
import { useAuth } from '../../lib/auth';
import { taskApi } from '../../lib/taskApi';

const POLL_MS = 60_000;

const KIND_LABEL: Record<NotificationItem['kind'], string> = {
  'due-soon': 'Jatuh tempo',
  overdue: 'Terlambat',
  'jira-assigned': 'Jira',
  'jira-status': 'Jira',
  'pr-new': 'PR',
  'pr-merged': 'PR',
};

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/**
 * Bell with unread count. Checks reminders when mounted, every 60 s, when the tab becomes visible,
 * and whenever `pulse` changes (the Task page bumps it after edits). Works on the landing page too.
 */
export default function BellMenu({ pulse = 0, onOpenTask, className = '' }: { pulse?: number; onOpenTask?: (taskId: string) => void; className?: string }) {
  const { status } = useAuth();
  const enabled = status === 'off' || status === 'authed';
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [failed, setFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(false);
  openRef.current = open;

  const loadItems = useCallback(async () => {
    try {
      const r = await taskApi.notifications();
      setItems(r.items);
      setUnread(r.unread);
    } catch {
      /* keep what we have */
    }
  }, []);

  const check = useCallback(async () => {
    try {
      const r = await taskApi.checkReminders(localDate());
      setUnread(r.unread);
      setFailed(false);
      if (openRef.current && r.added) void loadItems();
    } catch {
      setFailed(true);
    }
  }, [loadItems]);

  useEffect(() => {
    if (!enabled) return;
    void check();
    const id = window.setInterval(() => void check(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, check, pulse]);

  useEffect(() => {
    if (!open) return;
    void loadItems();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, loadItems]);

  if (!enabled) return null;

  const openItem = async (n: NotificationItem) => {
    if (!n.read) {
      setItems((l) => l.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
      void taskApi.markRead([n.id]).catch(() => {});
    }
    if (n.taskId) {
      setOpen(false);
      if (onOpenTask) onOpenTask(n.taskId);
      else navigate(`/task?open=${encodeURIComponent(n.taskId)}`);
    }
  };

  return (
    <div ref={rootRef} className={`relative ${className}`} data-testid="bell">
      <button
        ref={btnRef}
        type="button"
        data-testid="bell-btn"
        aria-label={unread ? `Notifikasi, ${unread} belum dibaca` : 'Notifikasi'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="relative flex h-7 w-8 items-center justify-center rounded border border-pm-border text-pm-mute hover:bg-surface-high hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-surface-high aria-expanded:text-on-surface"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
        {unread > 0 && (
          <span data-testid="bell-count" className="absolute -right-1.5 -top-1.5 min-w-[1.1rem] rounded-full bg-primary-container px-1 text-center text-[11px] font-bold leading-4 text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
        {failed && <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-red-500" title="Gagal memeriksa pengingat" />}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifikasi" data-testid="bell-panel" className="absolute right-0 z-40 mt-2 w-80 max-w-[90vw] rounded-lg border border-outline-variant bg-surface-low p-2 text-left shadow-2xl">
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="font-display text-xs font-bold tracking-wider text-on-surface">Notifikasi</span>
            <span className="flex gap-2 text-[11px]">
              <button
                type="button"
                className="text-accent hover:underline disabled:opacity-40"
                disabled={!unread}
                onClick={() => {
                  setItems((l) => l.map((x) => ({ ...x, read: true })));
                  setUnread(0);
                  void taskApi.markRead('all').catch(() => {});
                }}
              >
                Tandai dibaca
              </button>
              <button
                type="button"
                className="text-on-surface-variant hover:text-on-surface disabled:opacity-40"
                disabled={!items.length}
                onClick={() => {
                  setItems([]);
                  setUnread(0);
                  void taskApi.clearNotifications().catch(() => {});
                }}
              >
                Hapus semua
              </button>
            </span>
          </div>
          <ul className="max-h-80 overflow-auto pm-scroll" data-testid="bell-list">
            {items.length === 0 && <li className="px-2 py-6 text-center text-xs text-on-surface-variant">Belum ada notifikasi.</li>}
            {items.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => void openItem(n)}
                  className={`flex w-full flex-col gap-0.5 rounded px-2 py-1.5 text-left text-xs hover:bg-surface-container focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${n.read ? 'text-on-surface-variant' : 'text-on-surface'}`}
                >
                  <span className="flex items-center gap-2">
                    {!n.read && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pm-orange" aria-label="belum dibaca" />}
                    <span className="font-semibold">{n.title}</span>
                    <span className="rounded bg-surface-high px-1 text-[11px] text-on-surface-variant">{KIND_LABEL[n.kind]}</span>
                    <span className="ml-auto text-[11px] text-on-surface-variant">{when(n.createdAt)}</span>
                  </span>
                  <span className="truncate">{n.message}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
