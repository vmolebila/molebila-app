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

## Lite DBA: JSON storage, projects, DBeaver import
- Spec `.kiro/specs/litedba-dbeaver-import/` was approved by the user (requirements), then design and tasks followed.
- Storage moved from `data/litedba/litedba.sqlite` to JSON files (`projects/<id>/project.json` + `history.json`). Writes are atomic and serialized per file, and the in-memory cache is replaced only after a successful write.
- Migration runs once, when `litedba.sqlite` exists and `projects/` does not. It opens the file read-only. Ids, timestamps and encrypted secrets are copied unchanged, and the file is then renamed to `*.migrated.bak` (with `-wal`/`-shm`). On failure, nothing is written and the SQLite file is untouched. Lite DBA starts empty with a warning banner, and the next start retries.
- A project file with `schemaVersion` > 1 is loaded read-only and is never overwritten. An unreadable project file is skipped with a warning and is not changed.
- Passwords stay encrypted with the existing vault (AES-256-GCM, `.master.key` or `LITEDBA_MASTER_KEY`).
- "No encryption" (Q3) was read as: **DBeaver credentials are not decrypted or imported**. `credentials-config.json` is never decompressed. Keys that look like secrets (`password`, `credential`, `secret`, `passphrase`, `token`, `pwd`) are removed from the stored DBeaver data (`raw`) and from properties.
- Driver mapping: provider `postgresql` → PostgreSQL. `mysql`/`mariadb` → MySQL. `generic` + driver id containing `sqlite` → SQLite. Everything else → unsupported and disabled.
- Connection types: `dev`/`test`/`prod` map 1:1. A custom type is `prod` when its `confirm-execute` is true, otherwise `dev`. The type colour `"r,g,b"` becomes the connection colour.
- SSL: `sslMode` disable/require/verify-ca/verify-full is kept. Other modes (allow, prefer) become `require`, with a warning. Certificate and key files are not read; a note asks to select them again.
- JDBC URLs are parsed for host/port/database (single host only). A URL that can't be read → the connection is imported disabled with a note. Saving it from the edit dialog enables it again.
- Loose JSON uploads form one project named "DBeaver". Archives use the folder that contains `.dbeaver/` as the project name, and a `.dbp` uses the name from `meta.xml`.
- Re-import: a project is matched by `source.projectName`, a connection by `source.dbeaverId`, a folder by path, and a script by path under `Scripts/`. Nothing is deleted by import. Changed scripts are overwritten, and the preview warns first. "Duplicate" removes the DBeaver link from the copy.
- Commit is stateless: the browser re-sends the files with the preview's `planHash`. A different hash → 409 "Data changed since the preview".
- Edit dialog fixes found during this work: an unsupported connection stays unsupported when saved, a custom colour is kept unless the environment changes, and the username field is empty (not "postgres") for existing connections without one.
- Multi-user mode (`AUTH_MODE` on) already gives each user their own `litedba/` folder. Projects and imports are per user there.
## Task menu (Jira and Bitbucket)
- Spec `.kiro/specs/task/` was approved by the user ("setuju") before Phase 1, and each later phase was started on request ("lanjut ke fase 2/3/4").
- Decisions from the user: one user, to-do plus dev tracker, Jira Cloud with one-way sync, statuses from Jira used as they are (category decides done), assignee from Jira, in-app reminders only (bell), CSV export, tokens typed in Task's own Settings (first planned as Secret Manager references; changed on the user's request after phase 3), calendar in phase 2, Bitbucket in phase 3.
- Jira fields are read-only in Task (title, description, status, priority, due date, assignee, Jira labels, Jira subtasks and comments). Dragging a Jira card to another status column is refused with a message. Local labels, checklist, local subtasks, comments, a local note, list and rank stay editable.
- Statuses are global (not per project). Each local status needs a category. Deleting a status that tasks use needs a replacement status.
- Subtasks are one level deep and follow their parent's list. Deleting a parent deletes its subtasks. Deleting a project, folder or list moves its tasks to Inbox.
- The bell is on the Task page and on the landing page. Reminders are only checked while one of them is open. A task that becomes overdue overnight shows up on the next page load.
- Auto sync runs in the browser while the Task page is visible, not on the server. After a failed run it waits for the interval before trying again (so a wrong token is not retried every tick).
- Calendar: month view only. Dragging works with the mouse; the due date can also be set in the task drawer (keyboard).
- CSV is built in the browser from the tasks already loaded.
- Bitbucket commits are shown only for linked pull requests, because Bitbucket Cloud cannot filter commits by message. Local tasks get no Bitbucket links (no Jira key).
- Bitbucket runs are incremental, with a full run on the first run, after 24 hours, for a new Jira task, and when the workspace or repositories change. Links found for a task for the first time do not create "new PR" notifications.
- Jira search uses `GET /rest/api/3/search/jql` with `nextPageToken` (checked in the Atlassian docs). Bitbucket uses an API token with Basic auth (email + token); app passwords are deprecated (checked in the Bitbucket REST intro).
- Tokens (Jira, Bitbucket) are entered in Task Settings and stored encrypted with AES-256-GCM in `data/task/credentials.json`, one value per integration. The key comes from `TASK_MASTER_KEY` if set, otherwise from `data/task/.master.key` (random, mode 0600, same pattern as Code Review's API key). The key file lives next to the data, so this keeps tokens out of plain sight (copied files, screen shares), but anyone who can read the whole folder can read the tokens. Secret Manager is not used any more, and its code is unchanged.
- The API never returns a token: settings carry `hasToken` only. A settings update with a blank `token` keeps the stored one, a text value replaces it, `null` removes it. Enabling a sync needs a stored token. Removing a token needs that sync switched off (the "Hapus token" button does both).
- A token may not contain whitespace or control characters and is at most 2,048 characters.
- If the key is lost or changed, the token cannot be decrypted: sync says so and asks to type the token again, and the page still loads.
- Settings from before this change (token as a Secret Manager reference) lose the reference on load; the token has to be typed once.
- Outbound calls go only to `https://*.atlassian.net`, `https://api.bitbucket.org`, and loopback (for local mocks in tests). `GET` only. 15 s timeout, 5 MB response cap, same-origin redirects only.
- Not built (out of scope in the spec): writing to Jira or Bitbucket, email or browser notifications, recurring tasks, change history, CSV import, links to Test API / Code Review / Lite DBA, sharing between users.
- Period filter (added after phase 3, on the user's request): the user picks a date, range or period and presses *Terapkan*. The period start day (1 to 28, default 1) is a general setting; start day 14 gives "14th of this month to the 13th of next month". Days 29 to 31 are not allowed because not every month has them.
- A task "has activity" in the period when one of these dates falls in it: created, changed, comment, commit, pull request, and (off by default) due date. Local tasks use `createdAt` and `editedAt` (the user's own last change). Jira tasks use the dates Jira reports (`created`, `updated`, read on sync), the user's own changes, comments that were loaded, and the linked commits and pull requests. The time of the first sync is not an event.
- Not known to the app, so not counted: when a task was finished, checklist changes, status history, commits that are not part of a linked pull request (these come with the Activity view, `.kiro/specs/task-activity/`), Jira comments that were never opened.
- Commit dates of linked pull requests are limited to the 20 commits per PR that sync reads.
- Dates are the browser's local calendar days. The chosen period is saved as a relative choice (for example "Periode ini") or as fixed dates (for a date or range) in `localStorage`; clearing the chip also resets which kinds of activity count.
- `tests/lib.test.ts` (menu registry) now expects 5 menus. `e2e/landing.spec.ts` (2 tests) was already failing before this work (it expects one card) and was not changed.


## Inspector and Discover
- Menus: one "Server Monitoring" app (`/server-monitoring` dashboard, `/server-monitoring/discover`). The old `/inspector` and `/inspector/discover` URLs redirect there and keep their query string. `tests/lib.test.ts` expects 6 menus.
- Clusters (3 expected, up to 10 allowed) are entered in the UI (**Clusters** button) and stored in `data/inspector/clusters.json`. Passwords are encrypted with the same AES-256-GCM scheme as Task tokens (`TASK_MASTER_KEY` or `data/inspector/.master.key`) and are never returned by the API. Auth is Basic only (username + password, or none).
- Read-only: the server only calls `_search` and `_mapping` on the configured URL. 20 s timeout, 20 MB response cap, redirects refused. TLS certificates are verified (self-signed clusters need the CA in Node's trust store).
- "Error" = `levelField` matches any of the configured error values (match_phrase, so case matters on keyword fields; defaults list `ERROR`, `error`, `Error`, `FATAL`, `fatal`). "Combined services" = all services, or only the listed services when the list is not empty.
- Trend: last 7 calendar days including today, in the browser's time zone, one bar per day, total of all services.
- "Grouping by occurrence" is read as: the top 20 error messages ranked by count (terms aggregation on the group-by field, default `message.keyword`). Change the field in cluster settings if messages are not mapped as `text` + `.keyword`. Long messages above the keyword `ignore_above` limit are not grouped.
- A bar click opens Discover with the time range of that bar (or the whole 7 days for a group) and filters that reproduce the number.
- Discover state is in the URL (cluster, range or from/to, query, filters, sort). Columns (per cluster) and saved filters (per user) are in `localStorage`. A saved filter stores the query, filters and sort, not the time range or columns. Default column: the cluster's message field only.
- Discover query box uses OpenSearch `query_string` (Lucene syntax). Paging is limited to the first 10,000 hits (OpenSearch result window). Sorting a `text` field fails in OpenSearch; sort on a keyword field.
- Not built: histogram in Discover, auto refresh, saved views of columns, OpenSearch Dashboards/SigV4/API-key auth.

## HMAC signing (Test API)
- New **HMAC** tab after Settings in the request editor. The settings (on/off, client id, secret, timestamp mode, minify) belong to the request tab and are kept in the auto-saved workspace. They are **not** written into Postman collection files or exports, because the Postman format has no place for them and a secret should not end up in a shared file.
- The signature is made on the server when sending (`signHmac` in `server/proxy.ts`), from the final URL (path + query), the final body bytes and a fresh UTC timestamp. Rules copied from the NONCIS hmac-tool: `METHOD\npath+query\ntimestamp\nbody`, CRLF to LF, HMAC-SHA256 hex with the plain secret.
- A JSON raw body is minified before signing and sending (checkbox, on by default) like the tool does, so the signed text is the sent text. Multipart is signed over the exact bytes the proxy sends (its own boundary).
- cURL preview and CORS check do not include the HMAC headers (the signature depends on the send time).
- Request logs now keep the real values of sensitive fields by default (settings version 2: `logging.storeSensitive` defaults to true, and settings saved before that are switched on once). That includes Authorization, cookies, API keys, secret variables and the HMAC headers and secret. The Logs panel shows them as `••••••` (header values by name, sensitive URL query values) and an eye button reveals them. Turning the setting off brings back redaction before saving; entries saved while it was off stay redacted and their eye button is disabled.
