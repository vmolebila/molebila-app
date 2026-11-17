# Design: auto-save + environments

## Modules
- `shared/resolver.ts`: `buildVarMap(scopes)`, `resolveString`, `resolveRequest`, `findVarRefs`, `maskValue`, dynamic variables. No imports, used by server and client.
- `shared/workspace.ts`: snapshot types, `MAX_WORKSPACE_BYTES`, `validateSnapshot`, `pickNewest`.
- `server/fsutil.ts`: `atomicWriteJson`, `safeChild` (id -> file within dir).
- `server/environments.ts`: `EnvironmentStore` + routers `/api/environments`, `/api/globals`.
- `server/workspace.ts`: `WorkspaceStore` + router `/api/workspace` (GET, PUT, DELETE).
- `server/proxy.ts` and `server/cors.ts`: take a `ScopeLoader`; payload carries raw text + `environmentId` + `collectionId`; the server resolves before `prepare()`. The response includes `resolution: { unresolved, cycles }`.
- `src/lib/autosave.ts`: `AutoSaver` (debounce, flush, retry with backoff, status events, keepalive), localStorage mirror helpers, `serializeSnapshot` (size cap), `loadLocal` (corruption -> backup key).
- `src/lib/session.ts`: Draft <-> persisted tab conversion.
- `src/components/VarInput.tsx`: input/textarea with highlight overlay, tooltips, `{{` autocomplete; reads `VarContext`.
- `src/components/Environments.tsx`: selector, quick-look, manager modal.

## Data
- Data root `DATA_ROOT` (default `./data`): `collections/` (still overridable by `DATA_DIR`), `environments/`, `workspace.json`.
- Workspace PUT body = snapshot plus `baseRevision`. The server stores `revision = disk.revision + 1` and returns `{revision, savedAt, conflict}`, where `conflict = disk.revision !== baseRevision`.
- Same-browser second tab: the `storage` event on the mirror key triggers the "updated in another tab" notice.
- Corrupted `workspace.json`: copied to `workspace.json.bak`, original removed, GET returns `{snapshot:null, notice}`.

## E2E
- `playwright.config.ts`: two webServers (app on 3917 with `DATA_ROOT=.tmp-e2e/data`, mock on 3918), 1 worker. `pretest:e2e` builds.
