import { Suspense, useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { appForPath, recentApps } from '../../lib/recentApps';
import { useTheme } from '../../lib/theme';
import { displayName } from '../../lib/user';
import { menus } from '../../menus';
import BellMenu from '../task/BellMenu';
import { Dropdown } from '../Dropdown';
import { ShellCtx } from './ShellContext';
const Icon = ({ d, className = 'h-4 w-4' }: { d: string[]; className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.map((p) => (
      <path key={p} d={p} />
    ))}
  </svg>
);
const initials = (name: string) =>
  name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('') || '?';
/** Avatar (initials), name and email. The account menu and the plain footer share it. */
function Profile({ name, email, menu }: { name: string; email?: string; menu?: boolean }) {
  return (
    <>
      <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-lowest text-[12px] font-medium text-on-surface-variant">
        {initials(name)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold leading-5 text-on-secondary-container" title={name} data-testid="account-name">
          {name}
        </span>
        <span className="block truncate text-[12px] leading-4 text-on-surface-variant">{email ?? '127.0.0.1'}</span>
      </span>
      {menu && <Icon d={['M8 9l4-4 4 4', 'M8 15l4 4 4-4']} className="h-4 w-4 shrink-0 text-on-surface-variant" />}
    </>
  );
}
export function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  const btn = (t: 'light' | 'dark', label: string, icon: string[]) => (
    <button
      type="button"
      aria-pressed={theme === t}
      data-testid={`theme-${t}`}
      onClick={() => setTheme(t)}
      className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${theme === t ? 'bg-surface-lowest text-on-surface shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
    >
      <Icon d={icon} className="h-3.5 w-3.5" />
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Theme" className="flex items-center rounded-full border border-outline-variant bg-surface-container p-0.5">
      {btn('light', 'Light', ['M12 3v2', 'M12 19v2', 'M5.6 5.6l1.4 1.4', 'M17 17l1.4 1.4', 'M3 12h2', 'M19 12h2', 'M5.6 18.4L7 17', 'M17 7l1.4-1.4', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'])}
      {btn('dark', 'Dark', ['M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'])}
    </div>
  );
}
function AppSwitcher({ currentId }: { currentId?: string }) {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const items = useMemo(() => {
    const recent = recentApps().filter((m) => m.id !== currentId);
    const rest = menus.filter((m) => m.id !== currentId && !recent.some((r) => r.id === m.id));
    return [...menus.filter((m) => m.id === currentId), ...recent.map((m) => ({ ...m, recent: true })), ...rest].map((m) => ({
      id: `switch-${m.id}`,
      label: `${m.title}${m.id === currentId ? ' (current)' : 'recent' in m ? ' · recent' : ''}`,
      onSelect: () => nav(m.route),
    }));
    // pathname keeps the recent order fresh after each navigation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, nav, pathname]);
  const current = menus.find((m) => m.id === currentId);
  return (
    <Dropdown
      testId="app-switcher"
      label="Switch app"
      align="left"
      items={items}
      triggerClassName="flex h-8 items-center gap-2 rounded-full border border-outline-variant bg-secondary-container/40 px-3 text-[13px] font-medium text-on-surface hover:bg-secondary-container/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      trigger={
        <>
          <Icon d={['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h6v6h-6z']} className="h-3.5 w-3.5" />
          <span data-testid="app-switcher-current">{current?.title ?? 'Apps'}</span>
          <Icon d={['M6 9l6 6 6-6']} className="h-3 w-3" />
        </>
      }
    />
  );
}
/** Persistent PulseNode-style frame: sidebar (page slot or app list), top bar, theme toggle. */
export default function AppShell() {
  const { pathname } = useLocation();
  const nav = useNavigate();
  const { status, user, logout } = useAuth();
  const app = appForPath(pathname);
  const [navEl, setNavEl] = useState<HTMLElement | null>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
  const [hasNav, setHasNav] = useState(false);
  const [title, setTitle] = useState('');
  const [open, setOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 768);
  // phones: close the drawer after navigating
  useEffect(() => {
    if (window.innerWidth < 768) setOpen(false);
  }, [pathname]);
  const api = useMemo(() => ({ navEl, actionsEl, setHasNav, setTitle }), [navEl, actionsEl]);
  const name = displayName(user) ?? (status === 'off' ? 'Local user' : '');
  return (
    <ShellCtx.Provider value={api}>
      <div className="flex h-screen bg-surface font-sans text-on-surface" data-testid="app-shell">
        {open && <div className="fixed inset-0 z-30 bg-surface-lowest md:hidden" onClick={() => setOpen(false)} aria-hidden="true" />}
        <aside
          aria-label="Sidebar"
          className={`${open ? 'flex' : 'hidden'} fixed inset-y-0 left-0 z-40 w-64 shrink-0 flex-col border-r border-outline-variant bg-surface-low md:static md:z-auto`}
        >
          <Link to="/" className="flex items-center gap-3 px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label="molebila home">
            <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-primary-container text-white">
              <Icon d={['M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z']} className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block font-display text-[16px] font-semibold leading-5">molebila</span>
              <span className="block truncate text-[12px] text-on-surface-variant" data-testid="shell-app-name">
                {app?.title ?? 'Apps'}
              </span>
            </span>
          </Link>
          <div className="min-h-0 flex-1 overflow-y-auto pm-scroll">
            <div ref={setNavEl} className="flex h-full min-h-0 flex-col" data-testid="shell-nav" />
            {!hasNav && (
              <nav aria-label="Apps" className="space-y-0.5 px-3 py-2">
                <p className="px-2 pb-1 pt-2 text-[12px] font-medium text-on-surface-variant">Apps</p>
                {menus.map((m) => (
                  <Link
                    key={m.id}
                    to={m.route}
                    aria-current={app?.id === m.id ? 'page' : undefined}
                    className={`flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${app?.id === m.id ? 'bg-secondary-container font-medium text-on-secondary-container' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'}`}
                  >
                    <Icon d={m.icon} />
                    {m.title}
                  </Link>
                ))}
              </nav>
            )}
          </div>
          {name && (
            <div className="relative border-t border-outline-variant p-2" data-testid="shell-user">
              {status === 'authed' ? (
                <Dropdown
                  testId="account-dropdown"
                  triggerTestId="account-btn"
                  label={`Account: ${name}`}
                  align="left"
                  placement="top"
                  className="w-full"
                  menuClassName="min-w-full rounded-[14px] py-1.5 text-[14px]"
                  triggerClassName="flex w-full items-center gap-3 rounded-[10px] bg-secondary-container/50 px-3 py-2.5 text-left hover:bg-secondary-container/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-secondary-container/80"
                  trigger={<Profile name={name} email={user?.email} menu />}
                  items={[
                    { id: 'account-settings', label: 'Account Settings', icon: <Icon d={['M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z']} className="h-[18px] w-[18px]" />, onSelect: () => nav('/account') },
                    { id: 'logout-btn', label: 'Sign Out', icon: <Icon d={['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9']} className="h-[18px] w-[18px]" />, onSelect: () => void logout() },
                  ]}
                />
              ) : (
                <div className="flex items-center gap-3 px-2 py-2">
                  <Profile name={name} email={user?.email} />
                </div>
              )}
            </div>
          )}
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b border-outline-variant bg-surface px-4">
            <button
              type="button"
              aria-label="Toggle sidebar"
              aria-expanded={open}
              data-testid="sidebar-toggle"
              onClick={() => setOpen((o) => !o)}
              className="flex h-8 w-8 items-center justify-center rounded-[10px] text-on-surface-variant hover:bg-surface-container hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Icon d={['M4 4h16v16H4z', 'M9 4v16']} className="h-[18px] w-[18px]" />
            </button>
            <AppSwitcher currentId={app?.id} />
            {title && (
              <>
                <span className="text-muted" aria-hidden="true">
                  /
                </span>
                <h1 className="truncate text-[14px] font-medium" data-testid="shell-title">
                  {title}
                </h1>
              </>
            )}
            <div ref={setActionsEl} className="ml-auto flex min-w-0 items-center gap-2" data-testid="shell-actions" />
            {app?.id !== 'task' && <BellMenu />}
            <ThemeToggle />
          </header>
          <main className="min-h-0 flex-1 overflow-auto">
            <Suspense fallback={<div className="p-6 text-on-surface-variant">Loading…</div>}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      </div>
    </ShellCtx.Provider>
  );
}
