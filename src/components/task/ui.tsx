import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PRIORITY_LABEL, type Priority, type Status } from '../../../shared/task';

export const field =
  'rounded-[10px] border border-outline-variant bg-surface-lowest px-2.5 py-1.5 text-[13px] text-on-surface placeholder:text-muted focus:border-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60';
export const btn =
  'rounded-[10px] border border-outline-variant bg-surface-lowest px-3 py-1.5 text-xs font-medium text-on-surface transition-colors duration-100 hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50';
export const btnPrimary =
  'rounded-[10px] border border-transparent bg-primary-container px-3 py-1.5 text-xs font-medium text-white transition-opacity duration-100 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50';
export const btnDanger =
  'rounded-[10px] border border-error/50 bg-error/10 px-3 py-1.5 text-xs font-medium text-error transition-colors duration-100 hover:bg-error/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error disabled:opacity-50';
/** Open dialogs, innermost last. Escape closes only the innermost one, wherever the focus is. */
const dialogStack: symbol[] = [];

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Modal dialog: Esc closes, Tab stays inside, focus returns to the opener. */
export function Dialog({ title, onClose, children, wide, testId }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const id = Symbol('dialog');
    dialogStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dialogStack[dialogStack.length - 1] === id) closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      dialogStack.splice(dialogStack.indexOf(id), 1);
    };
  }, []);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => prev?.focus?.();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const els = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!els.length) return;
    const first = els[0];
    const last = els[els.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
        onKeyDown={onKeyDown}
        className={`max-h-[90vh] w-full overflow-auto rounded-xl border border-outline-variant bg-surface-low p-5 text-on-surface shadow-2xl ${wide ? 'max-w-2xl' : 'max-w-md'}`}
      >
        <h2 className="mb-4 font-display text-sm font-bold tracking-wider text-on-surface">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function PromptDialog(props: { title: string; label: string; initial?: string; confirm: string; onSubmit: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(props.initial ?? '');
  return (
    <Dialog title={props.title} onClose={props.onClose} testId="prompt-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (v.trim()) props.onSubmit(v.trim());
        }}
      >
        <label className="mb-1 block text-xs text-on-surface-variant" htmlFor="task-prompt">
          {props.label}
        </label>
        <input id="task-prompt" data-autofocus className={`${field} w-full`} value={v} maxLength={80} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()} />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={btn} onClick={props.onClose}>
            Batal
          </button>
          <button type="submit" className={btnPrimary} disabled={!v.trim()}>
            {props.confirm}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function ConfirmDialog(props: { title: string; message: string; confirm: string; onConfirm: () => void; onClose: () => void; danger?: boolean }) {
  return (
    <Dialog title={props.title} onClose={props.onClose} testId="confirm-dialog">
      <p className="text-sm text-on-surface-variant">{props.message}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button className={btn} onClick={props.onClose}>
          Batal
        </button>
        <button data-autofocus className={props.danger ? btnDanger : btnPrimary} onClick={props.onConfirm}>
          {props.confirm}
        </button>
      </div>
    </Dialog>
  );
}

/* ---------- small display pieces ---------- */

const PRIORITY_STYLE: Record<Priority, { color: string; path: string }> = {
  highest: { color: 'rgb(var(--c-error))', path: 'M6 15l6-6 6 6M6 9l6-6 6 6' },
  high: { color: 'rgb(var(--c-warning))', path: 'M6 14l6-6 6 6' },
  medium: { color: 'rgb(var(--c-on-surface-variant))', path: 'M5 9h14M5 15h14' },
  low: { color: 'rgb(var(--c-accent))', path: 'M6 10l6 6 6-6' },
  lowest: { color: 'rgb(var(--c-muted))', path: 'M6 9l6 6 6-6M6 15l6 6 6-6' },
};

/** Icon plus a text label, so priority never depends on color alone. */
export function PriorityIcon({ priority, label, withText }: { priority: Priority; label?: string; withText?: boolean }) {
  const s = PRIORITY_STYLE[priority];
  const text = label ?? PRIORITY_LABEL[priority];
  return (
    <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: s.color }} title={`Prioritas: ${text}`} data-testid="priority">
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={s.path} />
      </svg>
      {withText ? <span>{text}</span> : <span className="sr-only">{`Prioritas ${text}`}</span>}
    </span>
  );
}

export function StatusBadge({ status }: { status?: Status }) {
  const c = status?.color ?? '#94a3b8';
  return (
    <span className="inline-flex max-w-[9rem] items-center gap-1 truncate rounded px-1.5 py-0.5 text-[11px] font-medium" style={{ background: `${c}26`, color: `color-mix(in srgb, ${c} 55%, rgb(var(--c-on-surface)))` }} data-testid="status-badge">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c }} aria-hidden="true" />
      <span className="truncate">{status?.name ?? 'Tanpa status'}</span>
    </span>
  );
}

export function Chip({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'jira' }) {
  return <span className={`inline-block max-w-[8rem] truncate rounded px-1.5 py-0.5 text-[11px] ${tone === 'jira' ? 'bg-accent/15 text-accent' : 'bg-surface-high text-on-surface'}`}>{children}</span>;
}

export function Avatar({ name, url }: { name: string; url?: string }) {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join('') || '?';
  const [broken, setBroken] = useState(false);
  const safe = url && !broken && /^https?:\/\//i.test(url) ? url : undefined;
  return safe ? (
    <img src={safe} alt="" title={name} className="h-5 w-5 rounded-full object-cover" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
  ) : (
    <span title={name} className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/30 text-[11px] font-bold text-on-surface">
      {initials}
    </span>
  );
}

export const fmtDate = (d?: string) => {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: y === new Date().getFullYear() ? undefined : 'numeric' });
};
