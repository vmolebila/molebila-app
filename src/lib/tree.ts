import { uid } from './kv';
import type { Doc } from './types';

export const isFolder = (it: Doc): boolean => Array.isArray(it.item);

export interface Found {
  item: Doc;
  parent: Doc[];
  index: number;
}

export function findItem(items: Doc[], id: string): Found | null {
  for (let i = 0; i < items.length; i++) {
    if (items[i].id === id) return { item: items[i], parent: items, index: i };
    if (isFolder(items[i])) {
      const f = findItem(items[i].item, id);
      if (f) return f;
    }
  }
  return null;
}

export interface FolderOption {
  id: string | null;
  label: string;
}

export function folderOptions(doc: Doc): FolderOption[] {
  const out: FolderOption[] = [{ id: null, label: String(doc.info.name) }];
  const walk = (items: Doc[], prefix: string) => {
    for (const it of items) {
      if (isFolder(it)) {
        const label = `${prefix} / ${it.name}`;
        out.push({ id: it.id, label });
        walk(it.item, label);
      }
    }
  };
  walk(doc.item, String(doc.info.name));
  return out;
}

const clone = <T,>(v: T): T => structuredClone(v);

function container(doc: Doc, folderId: string | null): Doc[] | null {
  if (folderId === null) return doc.item;
  const f = findItem(doc.item, folderId);
  return f && isFolder(f.item) ? f.item.item : null;
}

export function addFolder(doc: Doc, parentId: string | null, name: string): { doc: Doc; id: string } {
  const d = clone(doc);
  const c = container(d, parentId);
  const id = uid();
  (c ?? d.item).push({ id, name, item: [] });
  return { doc: d, id };
}

export function addItem(doc: Doc, parentId: string | null, item: Doc): Doc {
  const d = clone(doc);
  (container(d, parentId) ?? d.item).push(item);
  return d;
}

export function replaceItem(doc: Doc, id: string, item: Doc): Doc {
  const d = clone(doc);
  const f = findItem(d.item, id);
  if (f) f.parent[f.index] = item;
  return d;
}

export function renameItem(doc: Doc, id: string, name: string): Doc {
  const d = clone(doc);
  const f = findItem(d.item, id);
  if (f) f.item.name = name;
  return d;
}

export function removeItem(doc: Doc, id: string): Doc {
  const d = clone(doc);
  const f = findItem(d.item, id);
  if (f) f.parent.splice(f.index, 1);
  return d;
}

export function duplicateItem(doc: Doc, id: string): { doc: Doc; id: string | null } {
  const d = clone(doc);
  const f = findItem(d.item, id);
  if (!f) return { doc: d, id: null };
  const copy = clone(f.item);
  const reId = (it: Doc) => {
    it.id = uid();
    if (isFolder(it)) it.item.forEach(reId);
  };
  reId(copy);
  copy.name = `${copy.name} copy`;
  f.parent.splice(f.index + 1, 0, copy);
  return { doc: d, id: copy.id };
}

export function collectItemIds(doc: Doc): Set<string> {
  const s = new Set<string>();
  const walk = (items: Doc[]) =>
    items.forEach((i) => {
      s.add(i.id);
      if (isFolder(i)) walk(i.item);
    });
  walk(doc.item);
  return s;
}

export function filterTree(items: Doc[], q: string): Doc[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return items;
  const out: Doc[] = [];
  for (const it of items) {
    if (isFolder(it)) {
      const kids = filterTree(it.item, needle);
      if (kids.length || String(it.name).toLowerCase().includes(needle)) out.push({ ...it, item: kids.length ? kids : it.item });
    } else if (String(it.name).toLowerCase().includes(needle) || String(it.request?.url?.raw ?? it.request?.url ?? '').toLowerCase().includes(needle)) {
      out.push(it);
    }
  }
  return out;
}
/**
 * Postman v2.1 collection that contains only one folder (as its single top-level item).
 * Collection-level variables, auth, scripts and schema are kept, so the folder's requests
 * inherit exactly what they inherit today. A fresh `_postman_id` avoids clashing with the source.
 */
export function exportFolder(doc: Doc, folderId: string): Doc | null {
  const f = findItem(doc.item ?? [], folderId);
  if (!f || !isFolder(f.item)) return null;
  const { item: _items, ...rest } = doc;
  const info = { ...clone(doc.info), _postman_id: uid(), name: `${doc.info?.name ?? 'Collection'} - ${f.item.name}` };
  delete info._exporter_id;
  return { ...clone(rest), info, item: [clone(f.item)] };
}
/** Safe download filename, same rule as the server's collection export. */
export const exportFileName = (name: string): string =>
  `${String(name).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'collection'}.postman_collection.json`;
