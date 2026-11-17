import { lazy, Suspense, useMemo } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { menus } from './menus';
import Landing from './pages/Landing';

export default function App() {
  // Routes are generated from the menu registry: one registry entry = one route.
  const pages = useMemo(() => menus.map((m) => ({ route: m.route, Page: lazy(m.page) })), []);
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="p-6 text-slate-400">Loading…</div>}>
        <Routes>
          <Route path="/" element={<Landing />} />
          {pages.map(({ route, Page }) => (
            <Route key={route} path={route} element={<Page />} />
          ))}
          <Route path="*" element={<Landing />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
