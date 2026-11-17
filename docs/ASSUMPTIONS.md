# Assumptions

- Express 4/5 + TypeScript, ESM modules. `npm start` builds (vite + tsc) then runs the compiled server.
- Port: 3000 by default (`PORT` env overrides); if busy, tries next ports upward.
- Data dir: `./data/collections` (`DATA_DIR` env overrides, used by tests).
- Collection id = Postman `info._postman_id` when it matches `[A-Za-z0-9_-]{1,64}`; otherwise a generated id. Conflicts get a new id on import.
- Spec approval phases were self-approved.
- Fonts: `@fontsource` Orbitron (display), Inter (UI), JetBrains Mono (code).
- Proxy does not follow redirects (shows 3xx like Postman with redirects disabled).
- form-data supports text fields only (per brief).
- Greeting time boundaries: 04-10 pagi, 11-14 siang, 15-17 sore, otherwise malam.

## Auto-save + environments (enhancement 2)

- Spec `.kiro/specs/autosave-environments/` was self-approved.
- Data root is `DATA_ROOT` (default `./data`): `collections/`, `environments/`, `workspace.json`. `DATA_DIR` still overrides the collections folder for backward compatibility.
- Variables are resolved on the server (shared `shared/resolver.ts`). The client sends raw text plus `environmentId`/`collectionId`, and the server loads the current saved values from disk. Environment edits are applied when you press Save in the manager.
- Workspace revisions are assigned by the server (`disk.revision + 1`). A PUT whose `baseRevision` differs from the disk revision still wins (last write wins) and returns `conflict: true`, which shows a notice.
- Snapshots over 5 MB are not saved; the status shows "Save failed: workspace too large".
- `fetch(..., {keepalive:true})` is used for flushes under 60 KB (the browser keepalive quota is 64 KB). Bigger flushes use a normal fetch, and the synchronous localStorage mirror covers the unload case.
- Importing a Postman *globals* file creates a regular environment (its scope is rewritten to `environment`). Globals are edited in the manager's "Globals" entry.
- Postman's legacy variable type `text` is treated as `default`; `any` and others are preserved but shown as `default`.
- `{{$randomInt}}` is an integer in 0..1000 (same as Postman). Dynamic variables are evaluated per occurrence.
- Folder expand/collapse state is persisted as the list of collapsed ids (everything is expanded by default).
- A corrupted localStorage mirror is moved to the key `molebila.workspace.v1.bak`.
- The "Auto-save changes into collection" toggle and "Clear workspace" live in a Settings dialog (gear in the TEST API header). The toggle is stored in the workspace session.

## Data export/import, request log, cURL (enhancement 3)

- Spec `.kiro/specs/data-logs-curl/` was self-approved.
- `data/settings.json` is the source of truth for "Auto-save changes into collection". On first load, the value from the workspace session is migrated into it. The workspace keeps a copy for backward compatibility.
- Merge strategy: an imported item with the same id **and identical content** is skipped (no duplicate). Same id with different content → added with a new id. Same name, different id → added.
- Overwrite: same id → replaced; everything else is added.
- Replace only affects the data types present in the file. Globals are replaced on Overwrite/Replace and merged key by key (existing keys kept) on Merge.
- Settings in an import are merged key by key; imported values win.
- Pre-import snapshots include everything (with secrets) and are stored in `data/backups/`. Restore defaults to "Replace" and requires typing `REPLACE`.
- Postman data dumps: v2.x collections, environments and globals are imported. Postman v1 collections and other sections (e.g. headerPresets) are reported as ignored.
- With "Include secret values" OFF, secret values are exported as "". Known secret strings are also scrubbed from exported logs and drafts.
- Log redaction also covers the Basic credential's base64 form and auth credential values, because echo servers reflect them. In the "Open in new tab" draft, a header value that is only a `{{variable}}` is kept (it is not a secret). Literal credentials are never stored there.
- Header values outside Latin-1 are rejected by the proxy with `INVALID_HEADER`, since Node cannot send them. The cURL preview still shows them.
- cURL masking: credentials that are only `{{variable}}` references (raw mode) are not masked. In resolved mode they are always masked.
- CMD quoting follows Chrome's "Copy as cURL (cmd)" caret technique. PowerShell uses single quotes and `curl.exe`. Neither was executed on Windows (golden tests only).
- Log segments hold 200 lines each (`data/logs/seg-NNNNNN.jsonl`). Pruning and deletion rewrite segments atomically.
- `GET /api/data/export` `include`, `secrets=1`, `format=zip` are query params. Import/preview take `{files:[{name, base64}], text?, backupId?}`.

## Import cURL (enhancement 4)

- Spec `.kiro/specs/curl-import/` was self-approved.
- No Undo after an import: the app has no undo pattern. The current tab is never changed, and closing the new tab reverts the import.
- File parts cannot be read in a browser. `-F name=@file` becomes a **disabled** form-data row with value `@path`, plus a note in the toast. `-d @file`, `--data-urlencode name@file`, `-T file`, `-H @file` and cookie files (`-b file`) are skipped with a note.
- A body without Content-Type that looks like JSON becomes raw/JSON (Postman behaviour), even though curl itself would send `application/x-www-form-urlencoded`.
- `-L`, `-k`, `--compressed`, `-s`, `-S`, `-v`, `-i`, output/TLS/proxy/retry options are ignored. The proxy does not follow redirects, already accepts self-signed certificates and has no per-request switch for the rest. `-m/--max-time` maps to the request timeout.
- `--digest`, `--ntlm`, `--negotiate`, `--anyauth`: the credentials are imported as Basic Auth, with a note. Methods molebila does not support (e.g. `PROPFIND`) fall back to GET/POST, with a note.
- Shell detection: cmd when a line ends with ` ^` or a word starts with `^"`; PowerShell when a line ends with `` ` `` or the command starts with `curl.exe`; otherwise bash. Shell variables (`$X`, `%X%`) are never expanded.

## Sidebar auto-reveal (enhancement 5)

- Spec `.kiro/specs/sidebar-auto-reveal/` was self-approved.
- The active location is matched by `(collectionId, itemId)`, never by name. The index (`src/lib/location.ts`) is cached per collection document in a `WeakMap`. Collection docs are immutable, so after an edit only the changed collection is re-indexed.
- The reveal key is `active tab uid | collectionId | itemId`. Renaming a request does not re-reveal. Switching between two tabs of the same request does, because the active tab decides.
- Reveal runs 60 ms after the key changes, to coalesce rapid tab switching. A collapse made within those 60 ms after a switch is overridden. A human cannot realistically collapse that fast.
- Not implemented: moving requests (the app has no move feature, but the index follows any location change), opening the copy after Duplicate (unchanged behaviour), and a tab context menu (Locate lives in the sidebar header and in the breadcrumb). The app has a single workspace.
- The list is not virtualized. Only collections whose props change re-render (memoized `CollectionNode`). 1,200 requests were tested in e2e.
- Clicking the breadcrumb on small screens also opens the sidebar drawer. Auto-reveal never opens it.
- `general.autoRevealActiveRequest` is missing by default, which means ON. The expand state stays in `workspace.collapsed`, which was already persisted.
