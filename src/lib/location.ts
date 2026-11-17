import { isFolder } from './tree';
import type { Doc, ItemRef } from './types';

/** Where a request lives: collection, ancestor folders (outermost first) and the request itself. */
export interface RequestLocation {
  collectionId: string;
  collectionName: string;
  folders: { id: string; name: string }[];
  itemId: string;
  name: string;
}
export type FolderLocation = Omit<RequestLocation, 'itemId' | 'name'> & { folderId: string; name: string };

export interface CollectionIndex {
  items: Map<string, RequestLocation>;
  folders: Map<string, FolderLocation>;
}
/** collectionId -> per-collection index. Lookups are two Map gets. */
export type LocationIndex = Map<string, CollectionIndex>;

// Collection docs are immutable (every edit creates a new doc), so a doc's index never goes stale.
const cache = new WeakMap<Doc, CollectionIndex>();

export function indexCollection(doc: Doc): CollectionIndex {
  const hit = cache.get(doc);
  if (hit) return hit;
  const collectionId = String(doc.info?._postman_id ?? '');
  const collectionName = String(doc.info?.name ?? '');
  const idx: CollectionIndex = { items: new Map(), folders: new Map() };
  const walk = (items: unknown, path: { id: string; name: string }[]) => {
    if (!Array.isArray(items)) return;
    for (const it of items as Doc[]) {
      if (!it || typeof it !== 'object' || typeof it.id !== 'string') continue;
      const name = String(it.name ?? '');
      if (isFolder(it)) {
        idx.folders.set(it.id, { collectionId, collectionName, folders: path, folderId: it.id, name });
        walk(it.item, [...path, { id: it.id, name }]);
      } else {
        idx.items.set(it.id, { collectionId, collectionName, folders: path, itemId: it.id, name });
      }
    }
  };
  walk(doc.item, []);
  cache.set(doc, idx);
  return idx;
}

export function buildLocationIndex(collections: Doc[]): LocationIndex {
  const out: LocationIndex = new Map();
  for (const c of collections) out.set(String(c.info?._postman_id ?? ''), indexCollection(c));
  return out;
}

/** Location of a tab's linked request; null for ad-hoc tabs and deleted items. */
export function locate(index: LocationIndex, ref: ItemRef | undefined | null): RequestLocation | null {
  if (!ref) return null;
  return index.get(ref.collectionId)?.items.get(ref.itemId) ?? null;
}

export function locateFolder(index: LocationIndex, collectionId: string, folderId: string): FolderLocation | null {
  return index.get(collectionId)?.folders.get(folderId) ?? null;
}

/** Ids that must be expanded to show a location (collection + ancestor folders). */
export const ancestorIds = (loc: Pick<RequestLocation, 'collectionId' | 'folders'>): string[] => [loc.collectionId, ...loc.folders.map((f) => f.id)];

/** `collapsed` without `ids`; the same array when nothing changes (no re-render, no auto-save). */
export function expandFor(collapsed: string[], ids: string[]): string[] {
  const drop = new Set(ids);
  return collapsed.some((id) => drop.has(id)) ? collapsed.filter((id) => !drop.has(id)) : collapsed;
}

/** `data-node` value of a sidebar row (collection row when `id` is omitted). */
export const nodeKey = (collectionId: string, id?: string): string => (id ? `${collectionId}/${id}` : collectionId);

/** Changes when the active tab or its location changes; null without a location. */
export const revealKeyOf = (tabUid: string, loc: RequestLocation | null): string | null => (loc ? `${tabUid}|${loc.collectionId}|${loc.itemId}` : null);
