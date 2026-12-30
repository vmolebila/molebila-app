import { useEffect, useRef, useState, type ReactNode } from 'react';
import { METHOD_COLORS, type Method } from '../lib/types';

export function MethodBadge({ method, className = '' }: { method: string; className?: string }) {
  const color = METHOD_COLORS[method as Method] ?? 'rgb(var(--c-on-surface-variant))';
  return (
    <span className={`font-mono text-[11px] font-bold ${className}`} style={{ color }} data-testid="method-badge">
      {method === 'DELETE' ? 'DEL' : method}
    </span>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`max-h-[90vh] w-full overflow-auto rounded-[10px] border border-outline-variant bg-surface-lowest p-5 text-pm-text shadow-2xl ${wide ? 'max-w-2xl' : 'max-w-md'}`}>
        <h2 className="mb-4 text-base font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export const btn =
  'rounded-[10px] px-3 py-1.5 text-[13px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pm-orange disabled:opacity-50';
export const btnPrimary = `${btn} bg-primary-container text-white hover:opacity-90`;
export const btnGhost = `${btn} border border-pm-border bg-surface-lowest text-pm-text hover:bg-surface-container`;

export function PromptModal(props: { title: string; label: string; initial?: string; confirm: string; onSubmit: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(props.initial ?? '');
  const submit = () => v.trim() && props.onSubmit(v.trim());
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="mb-1 block text-xs text-pm-mute" htmlFor="prompt-input">
          {props.label}
        </label>
        <input id="prompt-input" autoFocus className="pm-input w-full" value={v} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()} />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className={btnPrimary} disabled={!v.trim()}>
            {props.confirm}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmModal(props: { title: string; message: string; confirm: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <p className="text-sm text-pm-mute">{props.message}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button className={btnGhost} onClick={props.onClose}>
          Cancel
        </button>
        <button autoFocus className={`${btn} bg-error text-on-primary hover:opacity-90`} onClick={props.onConfirm}>
          {props.confirm}
        </button>
      </div>
    </Modal>
  );
}

export interface MenuEntry {
  label: string;
  onClick: () => void;
  danger?: boolean;
}

export function ActionMenu({ label, items }: { label: string; items: MenuEntry[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className="flex h-6 w-6 items-center justify-center rounded text-pm-mute hover:bg-surface-high hover:text-on-surface focus-visible:ring-2 focus-visible:ring-pm-orange"
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <div role="menu" aria-label={label} className="absolute right-0 top-full z-40 mt-1 min-w-[10rem] rounded border border-pm-border bg-surface-low py-1 shadow-xl">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                it.onClick();
              }}
              className={`block w-full px-3 py-1.5 text-left text-[13px] hover:bg-surface-high ${it.danger ? 'text-error' : 'text-pm-text'}`}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Copy text to the clipboard (Clipboard API, execCommand fallback). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to execCommand */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Button with "Copied" feedback for 2 s (announced to screen readers). */
export function CopyButton({ text, label = 'Copy', className, testId, primary }: { text: string | (() => string); label?: string; className?: string; testId?: string; primary?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | null>(null);
  useEffect(() => () => void (timer.current && window.clearTimeout(timer.current)), []);
  return (
    <button
      type="button"
      data-testid={testId}
      className={className ?? `${primary ? btnPrimary : btnGhost} !py-1 text-xs`}
      onClick={async () => {
        const ok = await copyText(typeof text === 'function' ? text() : text);
        setState(ok ? 'copied' : 'failed');
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState('idle'), 2000);
      }}
    >
      <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}</span>
    </button>
  );
}
