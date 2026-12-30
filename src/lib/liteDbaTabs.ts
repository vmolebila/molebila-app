import type { SqlTab } from '../components/litedba/SqlEditorPane';
/** Autosave of the SQL editor tabs, per project, in this browser: what is typed survives an accidental close. */
const key = (projectId: string) => `molebila.litedba.tabs.v1.${projectId}`;
const MAX_TABS = 30;
const MAX_SQL = 500_000;
interface Stored {
  v: 1;
  savedAt: number;
  activeTabId: string;
  tabs: SqlTab[];
}
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);
/** Returns the save time (ms), or null when nothing could be written (storage full or unavailable). */
export function saveTabs(projectId: string, tabs: SqlTab[], activeTabId: string, now = Date.now()): number | null {
  const clean = tabs.slice(0, MAX_TABS).map((t) => ({
    id: t.id,
    title: t.title,
    connectionId: t.connectionId,
    ...(t.database ? { database: t.database } : {}),
    sql: t.sql.slice(0, MAX_SQL),
    ...(t.scriptId ? { scriptId: t.scriptId } : {}),
    ...(t.dirty ? { dirty: true } : {}),
  }));
  try {
    localStorage.setItem(key(projectId), JSON.stringify({ v: 1, savedAt: now, activeTabId, tabs: clean } satisfies Stored));
    return now;
  } catch {
    return null;
  }
}
/** The tabs saved for a project, or null when there are none or the data is damaged. */
export function restoreTabs(projectId: string): { tabs: SqlTab[]; activeTabId: string; savedAt: number } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key(projectId)) || 'null') as Partial<Stored> | null;
    if (!raw || raw.v !== 1 || !Array.isArray(raw.tabs)) return null;
    const seen = new Set<string>();
    const tabs: SqlTab[] = [];
    for (const t of raw.tabs.slice(0, MAX_TABS)) {
      const id = str(t?.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      tabs.push({
        id,
        title: str(t.title) || `Query ${tabs.length + 1}`,
        connectionId: str(t.connectionId) ?? null,
        ...(str(t.database) ? { database: str(t.database) } : {}),
        sql: str(t.sql) ?? '',
        ...(str(t.scriptId) ? { scriptId: str(t.scriptId) } : {}),
        ...(t.dirty ? { dirty: true } : {}),
      });
    }
    if (tabs.length === 0) return null;
    const active = tabs.some((t) => t.id === raw.activeTabId) ? (raw.activeTabId as string) : tabs[0].id;
    return { tabs, activeTabId: active, savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : 0 };
  } catch {
    return null;
  }
}
