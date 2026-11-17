# Design: data, logs, cURL

## Shared modules (browser + Node, no imports of Node APIs)
- `shared/outgoing.ts`: `buildOutgoing(input, {lenientUrl})` → `OutgoingRequest {method, url, headers[{key,value,source}], body, auth}`. Holds the validation, auth and body rules previously inside `prepare()`. `OutgoingError(code, message)` (= `ProxyError`). `nonSafelistedHeaders()` moved here for the CORS preflight cURL.
- `shared/curl.ts`: `buildCurl(outgoing, {shell, multiline, mask, flags})`, `quote(shell, s)`.
- `server/proxy.ts` `prepare()` = `buildOutgoing()` + Node specifics (multipart boundary, default headers, Buffer body). Behaviour unchanged (existing tests).

## Server
- `server/settings.ts`: `data/settings.json` `{version, general:{autoSaveToCollection}, logging:{enabled,maxEntries,maxBytes,storeSensitive}}`; GET/PUT `/api/settings` (deep merge, validation, corrupted → defaults + warning).
- `server/redact.ts`: pure `redactEntry(entry, secrets)`.
- `server/logs.ts`: `LogStore` (segments `seg-000001.jsonl`, 200 lines each; in-memory index; mutex queue; prune oldest by count/bytes; rewrite segments atomically on delete/prune); `filterLogs()`; `buildLogEntry()`; routes `/api/logs`.
- `ScopeLoader` also returns `environmentName`; proxy and CORS routers get an optional `RequestLogger`.
- `server/data.ts`: `canonicalJson`, `checksum`, `buildBundle`, `validateBundle`, `stripSecrets`, `detectImport` (bundle/collection/environment/globals/dump/zip via fflate `unzipSync` with filter caps), `planImport` (preview), `applyImport` (snapshot, all-or-nothing, rollback, fault-injection hook), backups; routes `/api/data/*`.

## Client
- `components/SettingsModal.tsx` (General, Data panes), `components/DataImport.tsx` (3-step modal), `components/CurlPanel.tsx`, `components/LogsPanel.tsx`.
- Workspace snapshot gains optional `curl` options and `logsSeenAt` (shallow-validated, backward compatible).
- `autoSaveToCollection` source of truth moves to `settings.json`; on first load, the workspace value is migrated.

## Tests
- Vitest: outgoing, curl golden (`tests/fixtures/curl/*.txt`), curl contract (real `curl` vs proxy against the mock), redact, logs store + routes, settings, data unit + integration.
- Playwright: `e2e/data.spec.ts`, `e2e/logs.spec.ts`, `e2e/curl.spec.ts`, extended screenshots. Downloads go to `artifacts/downloads/`.
