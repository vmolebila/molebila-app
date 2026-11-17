# Requirements: TEST API auto-save + environments

(Self-approved.) Extends the existing molebila spec in `.kiro/specs/molebila/`.

## R1 Auto-save workspace session
1. Persisted: open tabs (order, active), every unsaved edit (method, URL, params, headers, auth, body, timeout, CORS origin), link to collection item, selected environment, collapsed folders, "auto-save into collection" setting. Responses: metadata only (status, statusText, time, size or error code).
2. Layer A: synchronous `localStorage` mirror on every change. Layer B: debounced (500 ms) `PUT /api/workspace` -> `./data/workspace.json` (atomic). Snapshots carry `savedAt` + `revision`; load picks the newest valid one.
3. Flush immediately on unmount/route change, `visibilitychange=hidden`, `pagehide` (`fetch` keepalive when small enough).
4. Returning to `/test-api` (Home, Back, refresh, new session) restores the exact workspace.
5. Status indicator: "Saving…", "All changes saved · HH:MM:SS", "Save failed (retrying)". Orange dot = edits not saved to the collection.
6. `beforeunload` warning only when a snapshot is pending or failed.
7. Collection files change only on explicit Save, unless the Settings toggle "Auto-save changes into collection" (default OFF) is ON (then debounced, atomic).
8. Corrupted / oversized / invalid workspace (file or localStorage) never crashes: start fresh, one-time notice, `.bak` copy kept. Two tabs: last write wins + non-blocking notice when another tab wrote a newer revision.
9. "Clear workspace" action with confirmation.
10. Snapshot capped at 5 MB.

## R2 Environments
1. Selector top-right: "No Environment", environments, "Manage environments…". Eye quick-look: active env + globals + collection variables.
2. Manager: create, rename, duplicate, delete, import, export environments; Globals scope; table Variable | Value | Type (default/secret, masked with show/hide) | Enabled. Note: secrets are only masked on screen and stored as plain text.
3. Variable fields (URL, param/header keys+values, form values, raw body, auth fields): `{{name}}` resolved = orange + tooltip with value (masked if secret); unresolved = red + "not defined". Typing `{{` opens autocomplete.
4. Send with unresolved variables: non-blocking warning listing names; request still sent.
5. Resolution: environment > collection > globals; disabled ignored; nested refs, cycle detection, max depth 10 (reported); dynamic `$timestamp`, `$isoTimestamp`, `$guid`, `$randomInt`.
6. One shared resolver (`shared/resolver.ts`) used by `/api/proxy` and `/api/cors-check` (and by the UI for highlighting). Stored drafts/collections keep raw `{{...}}`.
7. Storage: `./data/environments/<id>.json`, `./data/environments/globals.json`, Postman Environment format. Export/import (file or paste), validation, new id on conflict, friendly errors, sanitized ids, atomic writes, corrupted files skipped with warning.
8. Selected environment id is part of the workspace session.
