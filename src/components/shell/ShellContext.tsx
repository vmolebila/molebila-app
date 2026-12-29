import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
export interface ShellApi {
  navEl: HTMLElement | null;
  actionsEl: HTMLElement | null;
  setHasNav: (v: boolean) => void;
  setTitle: (t: string) => void;
}
export const ShellCtx = createContext<ShellApi | null>(null);
/** Content the page wants in the shell sidebar (replaces the default app list while mounted). */
export function ShellNav({ children }: { children: ReactNode }) {
  const s = useContext(ShellCtx);
  const setHasNav = s?.setHasNav;
  useEffect(() => {
    setHasNav?.(true);
    return () => setHasNav?.(false);
  }, [setHasNav]);
  return s?.navEl ? createPortal(children, s.navEl) : null;
}
/** Buttons/selects the page wants on the right side of the top bar. */
export function ShellActions({ children }: { children: ReactNode }) {
  const s = useContext(ShellCtx);
  return s?.actionsEl ? createPortal(children, s.actionsEl) : null;
}
/** Section name shown after the app switcher in the breadcrumb. */
export function useShellTitle(title: string) {
  const setTitle = useContext(ShellCtx)?.setTitle;
  useEffect(() => {
    setTitle?.(title);
    return () => setTitle?.('');
  }, [setTitle, title]);
}
/** Declarative form of useShellTitle. */
export function ShellTitle({ title }: { title: string }) {
  useShellTitle(title);
  return null;
}
