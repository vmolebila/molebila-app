import type { ConnectionFolder } from '../../shared/litedba';

/** Folder id -> "Parent / Child" label, for selects and tooltips. */
export function folderLabels(folders: ConnectionFolder[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = new Map<string, string>();
  const label = (id: string, depth = 0): string => {
    const cached = out.get(id);
    if (cached) return cached;
    const f = byId.get(id);
    if (!f) return '';
    const l = f.parentId && byId.has(f.parentId) && depth < 64 ? `${label(f.parentId, depth + 1)} / ${f.name}` : f.name;
    out.set(id, l);
    return l;
  };
  folders.forEach((f) => label(f.id));
  return out;
}

/** Children of a folder (null = root), sorted like the server (sortOrder, name). */
export function childFolders(folders: ConnectionFolder[], parentId: string | null): ConnectionFolder[] {
  const ids = new Set(folders.map((f) => f.id));
  return folders
    .filter((f) => (parentId === null ? !f.parentId || !ids.has(f.parentId) : f.parentId === parentId))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}
