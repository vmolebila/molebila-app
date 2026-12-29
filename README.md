# molebila

Local, futuristic dashboard for Vadli. Menus: **TEST API** (a Postman-style playground), **Secret Manager**, **Code Review**, **Lite DBA** and **Task** (to-do, kanban, Jira and Bitbucket). Everything runs on your machine.

## Run

```bash
npm install
npm start          # builds, then serves http://127.0.0.1:3000 (next free port if busy)
```

- `npm run serve`: start the last build without rebuilding
- `PORT=4000 npm start`: different starting port
- `DATA_ROOT=./other-data npm start`: different data folder (inside the project)

The server binds to `127.0.0.1` by default. It is a local HTTP proxy, so don't expose it (see Accounts and Docker below before doing so).

## Features

**Landing page (`/`)**
- Animated grid/particle background (respects `prefers-reduced-motion`).
- Typewriter greeting in Indonesian on every load ("Selamat pagi/siang/sore/malam, Vadli.").
- Menu grid driven by `src/menus.ts`.

**TEST API (`/test-api`)**
- **Requests:** request tabs, methods, params kept in sync with the URL, headers, auth (Bearer / Basic / API key), body (raw JSON/Text/XML, urlencoded, form-data). Sent through the backend proxy (timeout, 10 MB cap, clear errors).
- **Response viewer:** Pretty / Raw body, headers table, copy button.
- **CORS checker:** sends a preflight, then the real request for GET/HEAD/OPTIONS only, and gives a PASS/WARN/FAIL verdict per check.
- **Collections:** Postman Collection v2.1 files with CRUD, import (v2.0/v2.1) and export.
- **Auto-save (never lose work):**
  - What's saved: open tabs, every unsaved edit, the active tab, the selected environment, folder expand state and settings.
  - How: written instantly to `localStorage`, and debounced (500 ms) to `data/workspace.json` (atomic write). Pending changes are flushed on route change, tab hide and page close.
  - Restored after Home, browser Back, reload, or reopening the page.
  - The status indicator next to the tabs shows "Saving…", "All changes saved · HH:MM:SS" or "Save failed (retrying)". The orange dot marks edits not yet saved to the collection.
  - Collection files only change on **Save** (Ctrl/Cmd+S), unless you enable **Settings (gear) → "Auto-save changes into collection"** (off by default).
  - **Settings → Clear workspace** resets all drafts.
  - Corrupted data is skipped. A backup is kept (`workspace.json.bak`, or localStorage key `molebila.workspace.v1.bak`) and a one-time notice is shown.
  - Two browser tabs: last write wins, with a notice.
- **Environments and `{{variables}}`:**
  - Selector at the top right, an eye button for a quick look, and **Manage environments** (create, rename, duplicate, delete, import, export, Globals).
  - Variable types are `default` or `secret`. Secret values are masked in the UI, with a show/hide toggle.
  - Precedence: **environment > collection variables > globals**. Disabled variables are ignored.
  - Nested references (`{{base}}/{{path}}`) are resolved, with cycle detection and a max depth of 10.
  - Dynamic variables: `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$guid}}`, `{{$randomInt}}`.
  - In the editor, resolved variables are orange (hover shows the value, masked if secret) and unresolved ones are red. Typing `{{` opens autocomplete.
  - Sending with unresolved variables shows a warning but still sends.
  - Resolution happens on the server with one shared module (`shared/resolver.ts`), used by both the proxy and the CORS checker. Saved drafts and collections keep the raw `{{...}}` text.

> **Note:** `secret` values are only masked on screen. They are stored as **plain text** in `data/environments/*.json`.

- **Settings > Data (gear icon):**
  - **Export All Data:** writes `molebila-backup-YYYYMMDD-HHmmss.json` with collections, environments, globals and settings. Secret values are exported as `""`.
  - **Customize...:** choose types (with counts), including drafts and logs (warning: may hold sensitive data). Pick the format: single JSON or a Postman-compatible ZIP (native files only). Optional "Include secret values" (plain-text warning).
  - **Import Data File:** a molebila backup, Postman collections (v2.0/v2.1), environments, globals, a Postman data dump (best effort), or a `.zip` of them. Several files or pasted JSON work.
  - Import flow: **Select → Preview** (nothing written yet; shows New/Conflict, warnings, secrets present) **→ Result**.
  - Import strategies: Merge (default), Overwrite matching ids, or Replace everything included (type `REPLACE`). Optionally replace workspace drafts.
  - Overwrite/Replace saves a snapshot first in `data/backups/` (newest 10 kept). The **Backups** list offers Download, Restore and Delete.
  - Imports are all-or-nothing: any failure rolls back.
  - Open tabs linked to replaced items become **detached**; their drafts are kept.
- **Request log (Logs button, badge = new entries):**
  - The backend records every request sent via `/api/proxy` and every CORS-check call (preflight/actual) in `data/logs/*.jsonl`.
  - Each entry holds request/response headers and bodies (256 KB cap each), timing, size and errors.
  - Console panel: resizable, Esc closes, filters (text, method, status class, source, environment), 50 per page, live updates.
  - Detail tabs: Request, Response, Headers, cURL.
  - Actions: copy, open in new tab, re-send, delete, clear all (confirm), export JSON.
  - Retention settings: on/off, max entries (500), max size (20 MB).
- **cURL (`</> cURL` button):**
  - Live, copyable command for the current request, built by `shared/curl.ts`. The input is the same normalized request (`shared/outgoing.ts`) that the proxy sends.
  - Options: shell (bash/zsh, Windows CMD, PowerShell with `curl.exe`), resolved or raw `{{variables}}`, mask secrets (on), multi-line.
  - The CORS tab adds **Copy preflight as cURL** and, for GET/HEAD, **Copy actual request as cURL**.
- **Auto-reveal in Collections:** opening or switching to a saved request expands its collection and folders, highlights it, marks the collection (orange bar + dot) and scrolls it into view (nearest, smooth unless reduced motion). Focus is never moved. A collection you collapse stays collapsed until the active request changes. The search filter is never changed; a hint offers to show a hidden active request. Settings > General > "Auto-reveal active request in Collections" (default on). The ◎ Locate button in the sidebar works even when it is off. A breadcrumb (Collection / Folder / Request) above the URL bar reveals each segment.
- **Import cURL:** paste a `curl …` / `curl.exe …` command into the URL bar (or use sidebar **Import → Raw text / cURL**). It opens as a new, unsaved tab with method, URL, params, headers, body type and auth filled in. bash, Windows cmd (incl. DevTools "Copy as cURL") and PowerShell syntax are understood. The text is only parsed (`shared/curlParse.ts`), never executed. A normal URL pastes as before. If parsing fails, an error toast appears and the text pastes normally.

### Security notes

- **Log redaction:** by default these are replaced with `••••••` **before** anything is written:
  - Authorization, Proxy-Authorization, Cookie, Set-Cookie and X-API-Key headers, plus any header whose name contains `token`, `secret` or `api-key`.
  - Sensitive query params (`api_key`, `apikey`, `token`, `access_token`, `key`, `secret`, `password`).
  - The Basic password (and its base64 credential) and auth credentials.
  - Any secret variable value, anywhere.
  - "Store sensitive values in log" (off by default) disables redaction and keeps plain text.
- **Exports** strip secret values unless you tick "Include secret values".
- **Imports** are parsed as data only (never executed).
  - ZIPs are read in memory (no extraction), with no path traversal, at most 500 entries and 50 MB uncompressed.
  - Uploads are capped at 50 MB.
  - Ids are sanitized.

## Lite DBA: projects and DBeaver import

Lite DBA (`/lite-dba`) groups connections, folders, saved scripts and query history into **projects**. Use the project switcher in the header to pick, add, rename or delete a project. `Default Workspace` always exists. Deleting a project keeps a backup in `data/litedba/backups/`.

**Import DBeaver** (header, or `⇪ DBeaver` in the navigator) imports DBeaver Community projects:

- Accepted inputs: `data-sources.json` (plus the optional `data-sources-*.json` and `project-metadata.json`), a zip of a project folder or of a whole workspace (`workspace6/`), or a `.dbp` export (File → Export → DBeaver → Project). Several files can be selected at once.
- Where DBeaver keeps projects: `~/Library/DBeaverData/workspace6/<Project>/.dbeaver/` (macOS), `%APPDATA%\DBeaverData\workspace6\` (Windows), `~/.local/share/DBeaverData/workspace6/` (Linux).
- Each DBeaver project becomes one Lite DBA project. You see a preview (counts, warnings, ignored files) before anything is written.
- Imported: connections (PostgreSQL, MySQL/MariaDB, SQLite), folders (nested), connection type (dev/test/prod and custom types) with colour and confirm-before-write, read-only flag, SSH tunnel settings, SSL mode, driver properties, and `Scripts/**/*.sql` with their default connection.
- Other drivers (Oracle, SQL Server, …) are imported **disabled** with an `Unsupported: <driver>` badge.
- **Passwords are not imported.** `credentials-config.json` is never read. Recent DBeaver versions also keep the username there, so it may be missing too. Connections show **Password needed**, and a click opens the edit dialog.
- Re-import: matched by DBeaver project name and connection id. Matched connections are updated, and they keep their Lite DBA id and any password you entered. Connections that are no longer in the file are kept. Importing the same file twice changes nothing.
- Limits: 25 MB upload, 100 MB unpacked, 10,000 archive entries, 10 MB per file.

## Task: to-do, kanban, Jira and Bitbucket
Task (`/task`) is a personal to-do and a tracker for dev work. Spec: `.kiro/specs/task/`.
- **Tasks:** title, description, status, priority, due date, labels, subtasks (one level), checklist and comments. Tasks live in **Project → Folder → List** (the sidebar). `Pribadi / Inbox` always exists. Deleting a project, folder or list moves its tasks to Inbox.
- **Status:** To Do, Doing and Done by default, plus your own statuses (Settings → Status). Every status has a category (To Do, Doing, Done) and the category decides what counts as finished (overdue checks, reminders, counts). Jira statuses are used as they are.
- **Views:** list (group-by, windowed above 300 rows), kanban (drag and drop, or Space / arrows / Enter on a focused card) and a month calendar (drag a local task to a day to change its due date). Search (`/`), filters (status, category, priority, assignee, label, source, due date, archive), sort and group-by run in the browser. `N` adds a task. View, filters and sort are remembered per user.
- **Date and period filter:** the *Periode* button picks a date, a range or a period, and only **Terapkan** applies it. Quick choices: Hari ini, 7 / 30 hari terakhir, Periode ini / lalu / depan, Bulan ini / lalu. A period starts on a day of the month you set in Settings → Umum (*Periode dimulai tanggal*, 1 to 28): with 14, "Periode ini" runs from the 14th of this month to the 13th of the next one (start day 1 = the calendar month). Relative choices follow the date, so "Periode ini" is right again tomorrow.
- **What counts as a task's activity in the period:** created, changed (by you, or in Jira), comment, commit and pull request (the ones linked from Bitbucket), and optionally the due date (off by default, because it is a plan, not work done). Each task lists *why* it is shown (for example "Diubah · 16 Des", "Commit ×2 · 6 Okt"). The period filter works with the other filters, the board, the calendar and *Ekspor CSV*.
- **Bell:** a bell on the Task page and on the landing page shows reminders (due soon, overdue) and sync events (new Jira task, status change, new or merged pull request). Reminders are checked while one of those pages is open (on load, every minute, when the tab becomes visible). There is no background process and no email.
- **CSV:** *Ekspor CSV* exports the current filter or all tasks. It is built in the browser (UTF-8 with BOM, RFC 4180, a leading `=`, `+`, `-`, `@` is prefixed with `'`). Comments and tokens are never exported.
### Jira (read-only, one way)
Settings → Jira: site URL (`https://<site>.atlassian.net`), account email, an API token, a JQL (default `assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC`), and auto sync with an interval (5 to 120 min, default 15).
- The app only sends `GET` requests to Jira. Tasks are matched by issue key. Title, description, status, priority, due date, assignee, Jira labels, Jira subtasks and Jira comments are read-only. Local labels, checklist, local subtasks, local comments, a local note, list and rank stay yours. A Jira card cannot change column.
- *Sync* runs Jira, then Bitbucket. Auto sync runs in the browser while the Task page is open and the tab is visible. A failed run changes nothing and shows the error. Issues that leave the JQL result are archived and marked "Tidak lagi di Jira", never deleted, and come back when they return. Deleting a Jira task locally does not stop it from coming back: archive it instead.
- Limits: 2,000 issues per run, 15 s per request, 5 MB per response. A search that hits the cap does not archive anything.
- Jira comments load when you open a task (at most every 5 minutes).
### Bitbucket (read-only)
Settings → Bitbucket: workspace slug, account email, an API token, and the repositories to watch ("Muat repository" lists them). Use a Bitbucket **API token** (Basic auth with your Atlassian email) with the scopes `read:user:bitbucket`, `read:repository:bitbucket` and `read:pullrequest:bitbucket`. App passwords are deprecated by Atlassian.
- Pull requests and branches whose title or branch name contains a Jira key of one of your Jira tasks are linked to that task: state, author, reviewers (✓ = approved), branches, and commits (only of linked pull requests). Local tasks get no links.
- Runs read only what changed since the last run, except that a **full** run happens on the first run, after 24 hours, when a new Jira task appears, and when the workspace or repository choice changes.
### Tokens and safety
- Tokens are typed in Task's own Settings (Jira and Bitbucket each have one). They are **not** read from Secret Manager. A token is stored encrypted (AES-256-GCM) in `data/task/credentials.json`; the key is `TASK_MASTER_KEY` when that environment variable is set, otherwise a random key in `data/task/.master.key` (mode 0600). A key file next to the data protects against casual reading, not against someone who can read the whole folder, and a backup of the folder contains both. Set `TASK_MASTER_KEY` to keep the key elsewhere (if the key is lost or changed, type the token again).
- The token is never shown again, never returned by any API (settings only say `hasToken`), never logged and never exported. The field in Settings stays empty: leave it blank to keep the stored token, type a new one to replace it, or use *Hapus token* (this also switches that sync off). A token cannot contain spaces.
- Older settings that pointed at a Secret Manager entry lose that link: type the token once in Settings.
- The server only calls `https://<site>.atlassian.net` (Jira), `https://api.bitbucket.org` (Bitbucket) and, for local mock servers in tests, `127.0.0.1` / `localhost`. Redirects to another host are blocked. Remote text is converted to plain text, never HTML.
### Files
`data/task/` (per user in multi-user mode): `tasks.json`, `structure.json`, `settings.json` (settings and local statuses), `credentials.json` (encrypted tokens) and `.master.key`, `notifications.json` (newest 200), `jira-state.json` (last sync, Jira statuses), `bitbucket-state.json`. Written atomically (mode 0600). A file that cannot be read is copied to `*.corrupt.bak` and left alone, and a file from a newer version is never overwritten.
### API
All routes are under `/api/task` and local-only: `GET /bootstrap`, `/tasks`, `/tasks/:id`, `/tasks/:id/move`, `/tasks/:id/comments`, `/structure/:kind`, `PUT /statuses`, `/settings`, `/notifications`, `POST /reminders/check`, `POST /sync`, `/jira/test`, `/jira/sync`, `GET /jira/tasks/:id/comments`, `POST /bitbucket/test`, `GET /bitbucket/repos`.
## Accounts, login and per-user storage
By default (`AUTH_MODE=multi`) the app asks you to sign in. Anyone can register with name, email, phone (E.164, e.g. `+628123456789`) and expertise. There is no password: you enter your email, receive a 6-digit code (valid 10 minutes, single use, 5 attempts) and get a session. Each user has a private folder with their own collections, environments, globals, settings, workspace and request log. Set `AUTH_MODE=off` to run the old single-user app (no login, old folder layout, `DATA_ROOT`/`DATA_DIR` as before).

In development the code is printed in the server console (`OTP_SENDER=console`). Under `NODE_ENV=production` the console sender never prints codes: use `OTP_SENDER=smtp`.

### Configuration (environment variables)
| Variable | Default | Meaning |
|---|---|---|
| `AUTH_MODE` | `multi` | `multi` = accounts, `off` = single user, as before |
| `DATA_DIR` | `./data` | Data root (`DATA_ROOT` is accepted as a fallback). Use `/data` in Docker |
| `STORAGE_PROVIDER` | `sqlite` | `sqlite` keeps users, collections, environments, globals, settings and workspaces in `DATA_DIR/molebila.db` (built-in `node:sqlite`, Node 22.13+). `local` is the old JSON-file layout. On the first start with `sqlite`, existing JSON files are copied in, verified and deleted. Logs, secrets, Task, Code Review, Lite DBA and Inspector data still live in files under `DATA_DIR/users/<id>/` |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | Bind address and first port (`AUTH_MODE=off` always binds 127.0.0.1) |
| `AUTH_SECRET` | random per start | 32+ chars. Signs sessions and hashes codes. **Set it in production**, otherwise sessions reset on restart |
| `SESSION_TTL_HOURS` | `168` (1 week) | Session lifetime. The session cookie survives browser restarts. |
| `OTP_SENDER` | `console` | `console` or `smtp` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | | For `smtp`. Port defaults to 587 (465 when `SMTP_SECURE=true`). Credentials are only sent over TLS |
| `PHONE_REGEX` | E.164 | Replaces the phone rule, e.g. `^08\d{8,11}$` |
| `MAX_COLLECTION_BYTES` / `MAX_IMPORT_BYTES` | 5 MB / 20 MB | Size limits |
| `ALLOWED_HOSTS` | | Extra host names (comma separated) besides localhost |
| `COOKIE_SECURE` | `true` in production | Set `false` when serving plain `http://` |
| `TRUST_PROXY` | `false` | `true` behind a reverse proxy (rate limits use the client IP) |
| `RATE_LIMIT_ENABLED` | `true` | Register 5/h per IP; sign-in code 10/10 min per IP and 3/10 min per email; verify 30/10 min per IP |

If `DATA_DIR` does not exist it is created. If it is not writable the server stops with a message saying so.

### Where the data is
Everything is in one SQLite file, `${DATA_DIR}/molebila.db` (built-in `node:sqlite`, so Node 22.13+; no extra install). Tables: `users`, `user_docs` (login state, preferences, workspace, globals), `docs` (collections and environments, one JSON document each) and `kv` (named documents of the apps: request logs, import backups, Task, Secret Manager, Code Review, Lite DBA, Inspector, and their encryption keys). Documents keep their old JSON shape and `schemaVersion`.
**First start after upgrading:** old JSON files (`users/<id>/profile.json`, `collections/`, `environments/`, `logs/`, `task/`, `secrets/`, ...) are copied into the database, read back and compared, and only then deleted. Anything that could not be copied (a corrupt file, a binary file such as an old `litedba.sqlite*.migrated.bak`) stays on disk and is listed in a warning. In `AUTH_MODE=off` the old single-user folders (`data/collections`, `data/environments`, `data/settings.json`, `data/workspace.json`, `data/logs`, `data/task`, ...) are moved into the local account the same way.
`STORAGE_PROVIDER=local` still selects the old file layout (used by the test-suite and as a fallback); it is not migrated back.
### Backup and restore
- **Everything:** stop the app and copy `DATA_DIR/molebila.db` (with `molebila.db-wal` and `molebila.db-shm` if they exist), or the whole folder. Restore by putting it back.
- **One user, in the app:** **Download my data** (top right) gives a `.zip` with `manifest.json` (app version, schema version, time, SHA-256 of every file), profile, preferences, globals, collections and environments. `auth.json` is never included.
- **One user, import:** `POST /api/account/import?strategy=skip|overwrite|duplicate` with the zip as the request body (signed in), or `npm run cli -- import-user <userId|email> file.zip --strategy skip`. The archive is fully validated first and applied all-or-nothing. `skip` keeps existing ids, `overwrite` replaces same ids and preferences, `duplicate` imports everything under new ids. Identity (userId, email) is never imported.
- **One collection:** the sidebar export/import (standalone Postman JSON) still works per user.

CLI (run `npm run build:server` first; uses the same env vars):
```bash
npm run cli -- export-user you@example.com --out you.zip
npm run cli -- import-user you@example.com you.zip --strategy overwrite
npm run cli -- migrate-legacy you@example.com [--from ./data] [--dry-run]
```

### Upgrading from the single-user layout
Old data in `data/collections`, `data/environments`, `data/settings.json`, `data/workspace.json` has no owner. Start the app, register your account, then run `npm run cli -- migrate-legacy you@example.com`. It copies the data into your account (nothing is deleted or overwritten; running it again is harmless) and records that in the database. If you had set `DATA_DIR` to the old collections folder, change it to the data root first.

### Docker
```bash
export AUTH_SECRET=$(openssl rand -hex 32) SMTP_HOST=smtp.example.com SMTP_FROM=no-reply@example.com
docker compose up --build        # http://localhost:3000, data in the "molebila-data" volume
```
The image runs as the non-root `node` user with `DATA_DIR=/data` (a volume). For a bind mount (`./data:/data`) the folder must be writable by uid 1000. Serve it under another host name with `ALLOWED_HOSTS`, and behind HTTPS keep `COOKIE_SECURE=true` and set `TRUST_PROXY=true`. `.dockerignore` keeps your local `data/` out of the image.
**Warning:** the TEST API proxy can call any address the server can reach. Do not expose a multi-user instance on a network where that matters.

## Single-user mode (`AUTH_MODE=off`)
No login. One implicit local account stores everything in `${DATA_ROOT:-./data}/molebila.db`, exactly like one user of the multi-user app. Old single-user files in that folder (`collections/`, `environments/`, `settings.json`, `workspace.json`, `logs/`, `backups/`, `secrets/`, `code-review/`, `litedba/`, `task/`, `inspector/`) are moved into the database on the first start (see "Where the data is").


## Test

```bash
npm test                    # Vitest unit + integration (supertest, local mock servers)
npm run playwright:install  # once: downloads Chromium into node_modules
npm run test:e2e            # builds, then Playwright E2E against the app on :3917 + mock API on :3918
```

E2E uses a throwaway data folder at `.tmp-e2e/data`, so your real `data/` is never touched. Screenshots are written to `artifacts/screenshots/`.

## Project structure

```
server/     Express (TypeScript): multiUser.ts, config.ts, cli.ts, auth/, storage/, userScope.ts, transfer.ts, legacyMigration.ts, app.ts, proxy.ts, cors.ts, collections.ts, environments.ts, workspace.ts,
            settings.ts, logs.ts, redact.ts, data.ts (export/import/backups), fsutil.ts,
            task/ (store, router, reminders, sync, net, crypto, jira/, bitbucket/)
shared/     code used by server AND browser: resolver.ts ({{variables}}), workspace.ts (snapshot schema),
            outgoing.ts (normalized outgoing request), curl.ts (cURL builder), curlParse.ts (cURL import parser),
            task.ts, taskQuery.ts, taskCsv.ts, taskCalendar.ts, taskNet.ts (Task menu: types, filter/sort, CSV, host rules)
src/        React + Vite + Tailwind
  menus.ts           menu registry (drives landing grid + router)
  pages/             Landing.tsx, TestApi.tsx, Task.tsx (and the other menus)
  components/        RequestBuilder, ResponsePanel, Sidebar, CorsPanel, VarInput, Environments, Modals, ..., task/ (Task menu)
  lib/               autosave.ts, session.ts, api.ts, postman.ts, kv.ts, tree.ts, ...
tests/      Vitest suites + fixtures (Postman collection/environment); helpers/ has local mock Jira and Bitbucket servers
e2e/        Playwright specs, mock-server.mjs, start-app.mjs
docs/       ASSUMPTIONS.md
.kiro/      specs (molebila, autosave-environments) and steering
```

## Add a new menu

1. Create the page component, e.g. `src/pages/MyTool.tsx` (default export).
2. Add one entry to `src/menus.ts`:

```ts
{
  id: 'my-tool',
  title: 'MY TOOL',
  description: 'What it does.',
  icon: ['M4 12h16'],                 // SVG path(s), 24x24 stroke icon
  route: '/my-tool',
  page: () => import('./pages/MyTool'),
}
```

The landing card and the route are generated from that entry automatically.
