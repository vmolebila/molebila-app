# Requirements: data export/import, request log, cURL

(Self-approved.) Extends `.kiro/specs/molebila/` and `.kiro/specs/autosave-environments/`. All existing on-disk formats stay backward compatible.

## R1 Full data export / import (Settings > Data)
1. Settings modal: left nav (General, Data), right pane with rows (bold label, gray description, outlined button), close X.
2. Export: `molebila-backup-YYYYMMDD-HHmmss.json`, pretty-printed. Customize: per-type checkboxes with counts (collections, environments, globals, settings default ON; drafts, logs default OFF + warning). Format: single JSON or Postman ZIP (native files only). "Include secret values" default OFF (secret values exported as "").
3. Bundle `{format:"molebila-backup", version:1, exportedAt, app, includes, secretsIncluded, checksum:"sha256:<canonical JSON of data>", data:{...}}`.
4. Import: auto-detect bundle / Postman collection v2.0-2.1 / environment / globals / dump-style / ZIP (in memory, no traversal, ≤500 entries, ≤50 MB uncompressed). Multiple files or pasted JSON.
5. Flow Select → Preview (writes nothing) → Result. Strategies: merge (default), overwrite matching ids, replace everything included (type `REPLACE`). Option: replace workspace drafts (default off). Logs merge by id; settings merge key by key.
6. Overwrite/Replace → pre-import snapshot `data/backups/pre-import-<ts>.json` (newest 10 kept). Apply all-or-nothing with rollback.
7. After success: sidebar, environments, tabs refresh without reload; tabs linked to replaced/removed items become detached.
8. Backups list: name, date, size; Download, Restore (preview/apply), Delete.
9. Sanitized ids, 50 MB upload cap, never executes content, corrupted entries skipped with warnings.

## R2 Request / response log
1. Backend writes an entry for every `/api/proxy` request (`send`) and every CORS check call (`cors-preflight`, `cors-actual`) to JSON Lines in `data/logs/` (rotating segments, safe appends, corrupted lines skipped).
2. Fields: id, timestamp, source, request name + collection link, environment name, method, rawUrl, resolvedUrl, request headers/body (256 KB cap + flag), auth type, status, statusText, durationMs, sizeBytes, response headers/body (256 KB cap, binary = metadata), error.
3. Redaction before persisting (sensitive headers, sensitive query keys, Basic password, any secret variable value) → `••••••`, unless "Store sensitive values in log" is ON.
4. Settings: enable (on), max entries (500), max size (20 MB), store sensitive (off), clear log.
5. UI: Logs button with new-entry badge; resizable console panel (Esc closes); list with filters, cursor pagination (50), live update; detail tabs Request | Response | Headers | cURL; actions Copy, Open in new tab, Re-send, Delete, Clear all (confirm), Export JSON.

## R3 cURL
1. `</> cURL` button in the request builder opens a live, read-only, copyable command panel.
2. Options (persisted in the workspace): shell bash/CMD/PowerShell (`curl.exe`), resolved/raw variables, mask secrets (on), multi-line (on).
3. One pure builder (`shared/curl.ts`) fed by the same normalized outgoing request (`shared/outgoing.ts`) that `/api/proxy` uses.
4. Logs detail cURL tab; CORS tab "Copy preflight as cURL" and (GET/HEAD) "Copy actual request as cURL".
