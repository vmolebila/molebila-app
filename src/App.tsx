import { lazy, useEffect, useMemo, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import AppShell from './components/shell/AppShell';
import { appForPath, launchRoute, recordApp } from './lib/recentApps';
import { menus } from './menus';
import AuthPage from './pages/Auth';
import { AuthProvider, useAuth } from './lib/auth';
function Gate({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  if (status === 'loading') return <div className="p-6 text-on-surface-variant">Loading…</div>;
  if (status === 'anon') return <AuthPage />;
  return <>{children}</>;
}
/** Keeps the query string (cluster, filters, time range) when an old URL moves. */
function LegacyRedirect({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={to + search} replace />;
}
/** Remembers which app was opened last, so "/" can reopen it. */
function RecentTracker() {
  const { pathname } = useLocation();
  useEffect(() => {
    const app = appForPath(pathname);
    if (app) recordApp(app.id);
  }, [pathname]);
  return null;
}
const AccountPage = lazy(() => import('./pages/Account'));
export default function App() {
  // Routes are generated from the menu registry: one registry entry = one route.
  const pages = useMemo(() => menus.map((m) => ({ route: m.route, Page: lazy(m.page) })), []);
  return (
    <AuthProvider>
      <Gate>
        <BrowserRouter>
          <RecentTracker />
          <Routes>
            {/* "/" opens the most recent app (Test API when there is none). There is no landing page. */}
            <Route path="/" element={<Navigate to={launchRoute()} replace />} />
            <Route path="/home" element={<Navigate to="/" replace />} />
            {/* Inspector and Discover were merged into Server Monitoring. */}
            <Route path="/inspector" element={<LegacyRedirect to="/server-monitoring" />} />
            <Route path="/inspector/discover" element={<LegacyRedirect to="/server-monitoring/discover" />} />
            <Route element={<AppShell />}>
              <Route path="/account" element={<AccountPage />} />
              {pages.map(({ route, Page }) => (
                <Route key={route} path={`${route}/*`} element={<Page />} />
              ))}
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </Gate>
    </AuthProvider>
  );
}
