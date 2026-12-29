import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
/** Sidebar building blocks (PulseNode look) for pages that fill the shell sidebar via <ShellNav>. */
export function NavSection({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="px-3 py-2">
      {label && <p className="px-2 pb-1 pt-2 text-[12px] font-medium text-on-surface-variant">{label}</p>}
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}
export function NavLinkItem({ to, end, children, badge }: { to: string; end?: boolean; children: ReactNode; badge?: ReactNode }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${isActive ? 'bg-secondary-container font-medium text-on-secondary-container' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`
      }
    >
      <span className="flex-1">{children}</span>
      {badge}
    </NavLink>
  );
}
export function NavButton({ children, active, onClick, badge, testId }: { children: ReactNode; active?: boolean; onClick?: () => void; badge?: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'true' : undefined}
      data-testid={testId}
      className={`flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${active ? 'bg-secondary-container font-medium text-on-secondary-container' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
    >
      <span className="flex-1">{children}</span>
      {badge !== undefined && <span className="tnum font-mono text-[11px]">{badge}</span>}
    </button>
  );
}
