import { useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { findVarRefs, maskValue, previewVar, variableNames, type VarScope } from '../../shared/resolver';
import { useVars } from '../lib/varContext';

interface Props {
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  /** Padding / font / line-height classes shared by the input and the highlight overlay. */
  box: string;
  /** Extra classes for the input element only (border, background, focus ring). */
  inputClassName?: string;
  /** Set when the input has a 1px border so the overlay is offset identically. */
  bordered?: boolean;
  className?: string;
  placeholder?: string;
  id?: string;
  'aria-label'?: string;
  'data-testid'?: string;
  rows?: number;
  /** Paste hook (e.g. cURL import); call preventDefault() to stop the normal paste. */
  onPaste?: (e: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  autoFocus?: boolean;
}

const SCOPE_LABEL: Record<VarScope, string> = { environment: 'Environment', collection: 'Collection', globals: 'Globals', dynamic: 'Dynamic' };

/** Text before the caret ends with "{{partial" -> autocomplete query. */
function acQuery(text: string, caret: number): string | null {
  const m = /\{\{([^{}\s]*)$/.exec(text.slice(0, caret));
  return m ? m[1] : null;
}

/**
 * Input/textarea that highlights {{variables}} (orange = resolved, red = not defined), shows the
 * value on hover (masked for secrets) and opens an autocomplete list after typing "{{".
 * Technique: transparent text in the real field + a pixel-aligned overlay that renders the colours.
 */
export default function VarInput(p: Props) {
  const vars = useVars();
  const listId = useId();
  const fieldRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [hover, setHover] = useState<{ name: string; left: number; top: number } | null>(null);

  const options = useMemo(() => {
    if (query === null) return [];
    const q = query.toLowerCase();
    const all = variableNames(vars);
    const starts = all.filter((v) => v.name.toLowerCase().startsWith(q));
    const contains = all.filter((v) => !v.name.toLowerCase().startsWith(q) && v.name.toLowerCase().includes(q));
    return [...starts, ...contains].slice(0, 50);
  }, [query, vars]);
  const open = query !== null && options.length > 0;

  const syncScroll = () => {
    const f = fieldRef.current;
    const o = overlayRef.current;
    if (f && o) {
      o.scrollLeft = f.scrollLeft;
      o.scrollTop = f.scrollTop;
    }
  };
  const updateQuery = () => {
    const f = fieldRef.current;
    if (!f) return;
    const caret = f.selectionStart ?? f.value.length;
    const q = f.selectionStart === f.selectionEnd ? acQuery(f.value, caret) : null;
    setQuery(q);
    if (q === null) setActive(0);
  };

  useLayoutEffect(() => {
    const f = fieldRef.current;
    if (f && pendingCaret.current !== null && document.activeElement === f) {
      f.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
    syncScroll();
  });

  const apply = (name: string) => {
    const f = fieldRef.current;
    if (!f) return;
    const caret = f.selectionStart ?? p.value.length;
    const before = p.value.slice(0, caret).replace(/\{\{[^{}\s]*$/, `{{${name}}}`);
    const rest = p.value.slice(caret).replace(/^[^{}\s]*\}\}/, '');
    pendingCaret.current = before.length;
    setQuery(null);
    p.onChange(before + rest);
    f.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + options.length) % options.length);
    } else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      apply(options[Math.min(active, options.length - 1)].name);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setQuery(null);
    }
  };

  // Overlay content: plain text + coloured variable spans.
  const segments: ReactNode[] = [];
  let last = 0;
  findVarRefs(p.value).forEach((r, i) => {
    if (r.start > last) segments.push(p.value.slice(last, r.start));
    const pv = previewVar(r.name, vars);
    const tip = pv.found ? `${r.name} (${SCOPE_LABEL[pv.scope!]}): ${pv.secret ? maskValue(pv.value) : pv.value}` : `${r.name}: not defined`;
    segments.push(
      <span
        key={i}
        data-var={r.name}
        data-state={pv.found ? 'resolved' : 'unresolved'}
        title={tip}
        className={`pointer-events-auto rounded-sm ${pv.found ? 'bg-[#FF6C37]/15 text-[#FF8F5E]' : 'bg-[#F93E3E]/15 text-[#FF6B6B] underline decoration-wavy decoration-[#F93E3E]/70'}`}
        onMouseEnter={(e) => {
          const host = (e.currentTarget.offsetParent ?? e.currentTarget) as HTMLElement;
          const hr = host.getBoundingClientRect();
          const sr = e.currentTarget.getBoundingClientRect();
          setHover({ name: r.name, left: sr.left - hr.left, top: sr.bottom - hr.top + 4 });
        }}
        onMouseLeave={() => setHover(null)}
        onMouseDown={(e) => {
          // Clicking a highlighted tag should still place the caret in the field.
          e.preventDefault();
          pendingCaret.current = r.end;
          fieldRef.current?.focus();
          fieldRef.current?.setSelectionRange(r.end, r.end);
        }}
      >
        {p.value.slice(r.start, r.end)}
      </span>,
    );
    last = r.end;
  });
  if (last < p.value.length) segments.push(p.value.slice(last));
  if (p.multiline) segments.push('\n\u200b');

  const hp = hover ? previewVar(hover.name, vars) : null;
  const shared = `${p.box} ${p.multiline ? 'whitespace-pre-wrap [overflow-wrap:break-word] [scrollbar-gutter:stable]' : 'whitespace-pre'}`;
  const common = {
    id: p.id,
    value: p.value,
    placeholder: p.placeholder,
    'aria-label': p['aria-label'],
    'data-testid': p['data-testid'],
    spellCheck: false,
    autoComplete: 'off',
    role: 'combobox' as const,
    'aria-autocomplete': 'list' as const,
    'aria-expanded': open,
    'aria-controls': open ? listId : undefined,
    'aria-activedescendant': open ? `${listId}-${active}` : undefined,
    onChange: (e: { target: { value: string } }) => {
      p.onChange(e.target.value);
      requestAnimationFrame(updateQuery);
    },
    onKeyDown,
    onPaste: p.onPaste,
    autoFocus: p.autoFocus,
    onKeyUp: (e: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) updateQuery();
      syncScroll();
    },
    onClick: updateQuery,
    onScroll: syncScroll,
    onSelect: syncScroll,
    onBlur: () => window.setTimeout(() => setQuery(null), 120),
    className: `relative block w-full bg-transparent text-transparent caret-[#e6e6e6] outline-none selection:bg-[#FF6C37]/35 placeholder:text-[#6b6b6b] ${shared} ${p.inputClassName ?? ''} ${p.multiline ? 'resize-y pm-scroll overflow-y-auto' : ''}`,
  };

  return (
    <div className={`relative ${p.className ?? ''}`}>
      {p.multiline ? <textarea ref={fieldRef} rows={p.rows} {...common} /> : <input ref={fieldRef} type="text" {...common} />}
      <div
        ref={overlayRef}
        aria-hidden="true"
        data-testid={p['data-testid'] ? `${p['data-testid']}-highlight` : undefined}
        className={`pointer-events-none absolute inset-0 overflow-hidden text-pm-text ${shared} ${p.bordered ? 'border border-transparent' : ''}`}
      >
        {segments}
      </div>
      {hover && hp && (
        <div role="tooltip" data-testid="var-tooltip" className="pointer-events-none absolute z-50 max-w-xs rounded border border-pm-border bg-[#111] px-2 py-1 text-[11.5px] text-pm-text shadow-xl" style={{ left: Math.max(0, hover.left), top: hover.top }}>
          <span className="font-mono">{hover.name}</span>
          {hp.found ? (
            <>
              <span className="ml-1 text-pm-mute">· {SCOPE_LABEL[hp.scope!]}</span>
              <div className="mt-0.5 break-all font-mono text-[#FF8F5E]">{hp.secret ? maskValue(hp.value) : hp.value || '(empty)'}</div>
            </>
          ) : (
            <div className="mt-0.5 text-[#FF6B6B]">Variable not defined in the active environment, collection or globals.</div>
          )}
        </div>
      )}
      {open && (
        <ul id={listId} role="listbox" aria-label="Variables" data-testid="var-autocomplete" className="pm-scroll absolute left-0 top-full z-50 mt-1 max-h-60 w-72 max-w-[90vw] overflow-y-auto rounded border border-pm-border bg-[#1a1a1a] py-1 shadow-2xl">
          {options.map((o, i) => {
            const pv = previewVar(o.name, vars);
            return (
              <li
                key={o.name}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  apply(o.name);
                }}
                onMouseEnter={() => setActive(i)}
                className={`flex cursor-pointer items-center gap-2 px-2.5 py-1 text-[12.5px] ${i === active ? 'bg-white/10' : ''}`}
              >
                <span className="font-mono text-[#FF8F5E]">{o.name}</span>
                <span className="ml-auto truncate pl-2 font-mono text-[11px] text-pm-mute">{o.secret ? maskValue(pv.value) : pv.value}</span>
                <span className="shrink-0 rounded bg-white/5 px-1 text-[10px] uppercase text-pm-mute">{SCOPE_LABEL[o.scope][0]}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
