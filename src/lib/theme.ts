import { useCallback, useSyncExternalStore } from 'react';
export type Theme = 'light' | 'dark';
const KEY = 'molebila.theme';
const EVENT = 'molebila:theme';
export function readTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* storage unavailable */
  }
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
export function applyTheme(t: Theme): void {
  document.documentElement.classList.toggle('dark', t === 'dark');
}
const current = (): Theme => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
};
/** Shared by every component: all of them see the same theme and re-render together. */
export function useTheme(): [Theme, (t: Theme) => void] {
  const theme = useSyncExternalStore(subscribe, current, () => 'light' as Theme);
  const set = useCallback((t: Theme) => {
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* ignore */
    }
    applyTheme(t);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [theme, set];
}
