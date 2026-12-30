import type { ConnectionFolder } from '../../shared/litedba';
/** What the Lite DBA sidebar remembers per project: the folders that are open and the connection that was in use. */
export interface NavState {
  openFolders: string[];
  connectionId: string | null;
}
const key = (projectId: string) => `molebila.litedba.nav.v1.${projectId}`;
export function readNav(projectId: string): NavState {
  try {
    const raw = JSON.parse(localStorage.getItem(key(projectId)) || '{}') as Partial<NavState>;
    return {
      openFolders: Array.isArray(raw.openFolders) ? raw.openFolders.filter((x): x is string => typeof x === 'string') : [],
      connectionId: typeof raw.connectionId === 'string' ? raw.connectionId : null,
    };
  } catch {
    return { openFolders: [], connectionId: null };
  }
}
export function writeNav(projectId: string, patch: Partial<NavState>): void {
  try {
    localStorage.setItem(key(projectId), JSON.stringify({ ...readNav(projectId), ...patch }));
  } catch {
    /* storage unavailable: the sidebar just starts collapsed next time */
  }
}
/** A folder and all its ancestors (ids), innermost first. */
export function folderChain(folders: ConnectionFolder[], folderId: string | null): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: string[] = [];
  let cur = folderId ? byId.get(folderId) : undefined;
  while (cur && !out.includes(cur.id) && out.length < 64) {
    out.push(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}
