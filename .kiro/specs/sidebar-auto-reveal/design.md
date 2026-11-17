# Design: sidebar auto-reveal

## `src/lib/location.ts` (pure)
- `indexCollection(doc)` → `{ items: Map<itemId, RequestLocation>, folders: Map<folderId, FolderLocation> }`, cached in a `WeakMap<Doc, …>`.
- `buildLocationIndex(collections)` → `Map<collectionId, CollectionIndex>` (only uncached docs are walked).
- `locate(index, ref)` / `locateFolder(index, collectionId, folderId)` → location | null.
- `expandFor(collapsed, ids)` → the `collapsed` array without the ids (same array when nothing changes, so no re-render/auto-save).
- `nodeKey(collectionId, id?)` → DOM key for the row (`data-node`).

## TestApi
- `locationIndex = useMemo(buildLocationIndex(collections))`, `activeLocation = useMemo(locate(index, active.ref))`.
- `reveal(target)`: `setCollapsed(expandFor(...))` + `setRevealTarget({key, seq})`.
- Auto effect keyed on `revealKey` + `autoReveal` + settings loaded; 60 ms timeout, cleared on change (coalescing).
- `autoReveal = settings.general.autoRevealActiveRequest !== false`.
- `Breadcrumb` component (in TestApi.tsx) calls `revealNode`.

## Sidebar
- Props: `activeLocation`, `revealTarget`, `onLocate`. `activeItemId` is replaced.
- Collections rendered by `CollectionNode = memo(...)` with a comparator over `c`, `items`, `open`, `collapsedSig` (collapsed ids inside that collection), `activeItemId` (only for the owning collection), `searching`. Actions/toggle go through a ref so they are stable.
- Effect on `revealTarget.seq`: `querySelector([data-node=key]).scrollIntoView({block:'nearest', behavior})`.

## Server
- `normalizeSettings` validates `general.autoRevealActiveRequest` as boolean.
