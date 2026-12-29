import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface DropdownItem {
  id: string;
  label: string;
  onSelect: () => void;
  /** Optional leading icon. */
  icon?: ReactNode;
}

/** Fired when a dropdown opens, so every other dropdown closes (only one open at a time). */
const OPEN_EVENT = 'molebila:dropdown-open';

/**
 * Menu button (WAI-ARIA "menu button" pattern): click, Enter, Space or ArrowDown opens;
 * ArrowUp/ArrowDown/Home/End move focus; Escape closes and returns focus to the trigger;
 * Tab, click outside and selecting an item close it.
 */
export function Dropdown({
  label,
  trigger,
  items,
  triggerClassName,
  testId,
  triggerTestId,
  align = 'right',
  placement = 'bottom',
  className = '',
  menuClassName = '',
}: {
  /** Accessible name of the trigger button. */
  label: string;
  trigger: ReactNode;
  items: DropdownItem[];
  triggerClassName: string;
  testId: string;
  /** Defaults to `${testId}-trigger`. */
  triggerTestId?: string;
  align?: 'left' | 'right';
  /** Open below (default) or above the trigger. */
  placement?: 'bottom' | 'top';
  /** Extra classes for the wrapper (e.g. `w-full`). */
  className?: string;
  /** Extra classes for the floating menu (e.g. `min-w-full`). */
  menuClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const focusOnOpen = useRef<'first' | 'last' | null>(null);
  const menuId = useId();

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  const show = (focus: 'first' | 'last' | null) => {
    focusOnOpen.current = focus;
    setOpen(true);
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: menuId }));
  };

  useEffect(() => {
    if (!open) return;
    const target = focusOnOpen.current === 'last' ? items.length - 1 : 0;
    itemRefs.current[target]?.focus();
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close(false);
    };
    const onOther = (e: Event) => {
      if ((e as CustomEvent).detail !== menuId) close(false);
    };
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener(OPEN_EVENT, onOther);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener(OPEN_EVENT, onOther);
    };
  }, [open, close, items.length, menuId]);

  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      show(e.key === 'ArrowUp' ? 'last' : 'first');
    }
  };

  const onMenuKey = (e: KeyboardEvent) => {
    const els = itemRefs.current.filter((x): x is HTMLButtonElement => !!x);
    const i = els.indexOf(document.activeElement as HTMLButtonElement);
    const move = (n: number) => {
      e.preventDefault();
      els[(n + els.length) % els.length]?.focus();
    };
    if (e.key === 'ArrowDown') move(i + 1);
    else if (e.key === 'ArrowUp') move(i - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(els.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // don't also close a modal/panel underneath
      close(true);
    } else if (e.key === 'Tab') close(false);
  };

  return (
    <div ref={rootRef} className={`relative ${className}`} data-testid={testId}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : show('first'))}
        onKeyDown={onTriggerKey}
        className={triggerClassName}
        data-testid={triggerTestId ?? `${testId}-trigger`}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          data-testid={`${testId}-menu`}
          className={`absolute ${placement === 'top' ? 'bottom-full mb-1' : 'top-full mt-1'} z-50 min-w-[12rem] max-w-[calc(100vw-1rem)] rounded-[10px] border border-outline-variant bg-surface-lowest py-1 text-[12px] text-pm-text shadow-2xl ${align === 'right' ? 'right-0' : 'left-0'} ${menuClassName}`}
        >
          {items.map((it, i) => (
            <button
              key={it.id}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              data-testid={it.id}
              onClick={() => {
                close(true);
                it.onSelect();
              }}
              className="flex w-full items-center gap-3 truncate px-3 py-1.5 text-left hover:bg-surface-container focus:bg-surface-container focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pm-orange"
            >
              {it.icon}
              <span className="truncate">{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
