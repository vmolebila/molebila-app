import { menus, type MenuItem } from '../menus';
const KEY = 'molebila.recentApps';
const MAX = 5;
export const DEFAULT_APP_ID = 'test-api';
/** Route of the app shown when nothing else is known. */
export const DEFAULT_ROUTE = menus.find((m) => m.id === DEFAULT_APP_ID)?.route ?? '/test-api';
export function readRecentIds(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && menus.some((m) => m.id === x)).slice(0, MAX) : [];
  } catch {
    return [];
  }
}
/** Recently opened apps, newest first (apps that no longer exist are skipped). */
export function recentApps(): MenuItem[] {
  return readRecentIds().map((id) => menus.find((m) => m.id === id)!);
}
/** The app that opens automatically: the most recent one, else Test API. */
export function launchRoute(): string {
  return recentApps()[0]?.route ?? DEFAULT_ROUTE;
}
/** The app that owns a pathname (longest route prefix wins, so a nested /server-monitoring/discover still maps to its app). */
export function appForPath(pathname: string): MenuItem | undefined {
  return [...menus]
    .sort((a, b) => b.route.length - a.route.length)
    .find((m) => pathname === m.route || pathname.startsWith(m.route + '/'));
}
export function recordApp(id: string): void {
  try {
    const next = [id, ...readRecentIds().filter((x) => x !== id)].slice(0, MAX);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: recents are a convenience only */
  }
}
