# Requirements: auto-reveal the active request in the Collections sidebar

(Self-approved.) Extends `.kiro/specs/molebila/` (sidebar, tabs) and `.kiro/specs/autosave-environments/` (persisted `collapsed` ids).

## R1 Active location (single source of truth)
1. `activeLocation = locate(index, activeTab.ref)` → `{collectionId, collectionName, folders[{id,name}], itemId, name}` or `null`. Computed once in `TestApi`, passed down (Sidebar, breadcrumb).
2. Index lookup is O(1): `Map<collectionId, Map<itemId, location>>`. Per collection it is cached by document identity, so after an edit only the changed collection is re-indexed. Collection docs are immutable (every create/rename/move/duplicate/delete produces a new doc), so the index is always in sync.
3. Matching is always by `(collectionId, itemId)`, never by name.

## R2 Triggers
Reveal runs when the reveal key `activeTabUid | collectionId | itemId` changes, i.e. on: sidebar click, tab switch (mouse or keyboard), open from log, Save as, Add request, session restore (after collections load), a linked request appearing in another location. The work is coalesced (60 ms) during rapid switching.

## R3 Reveal behaviour
1. Expand the collection and every ancestor folder (remove their ids from `collapsed`; untouched if already open). Unrelated collections are not collapsed.
2. Active request row: existing `aria-selected` + highlight, only in the owning collection. Owning collection row: accent bar + `data-active`. Previous indicators are cleared.
3. `scrollIntoView({block:'nearest'})`: no movement when already visible. Smooth unless `prefers-reduced-motion`.
4. Focus is never moved.

## R4 Don't fight the user
1. Manual collapse/expand, scrolling and resizing are not triggers. A user-collapsed collection stays collapsed until the reveal key changes.
2. The search filter is never changed automatically. If the active request is hidden by the filter, a small "Active request hidden by search · Show" hint appears. Clicking it clears the search and locates the request.

## R5 Ad-hoc requests
No ref (or ref to a deleted item) → `activeLocation = null`: no expansion, no highlight, no indicator, no errors. Saving it into a collection triggers R2.

## R6 Breadcrumb
`Collection / Folder / … / Request` above the request builder (only with a location). Each segment reveals that node in the sidebar (and opens the sidebar on small screens).

## R7 User control
1. Setting "Auto-reveal active request in Collections" (`settings.json` `general.autoRevealActiveRequest`, default ON) in Settings > General.
2. "Locate active request" button in the sidebar header. It works even when auto-reveal is OFF.
3. Expand state is already persisted (`workspace.collapsed`).

## R8 Performance / a11y
1. 1000+ requests: no noticeable lag. Collection subtrees are memoized; only the collections whose props change re-render.
2. Existing tree roles and `aria-selected`. No live-region announcements. Tab order unchanged (the new button is a normal header button).

## Out of scope
Moving requests (the app has no move feature; a location change of a linked item is handled by R2). Duplicate does not open the copy (unchanged behaviour). One workspace only.
