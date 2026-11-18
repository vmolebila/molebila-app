# molebila

Local, futuristic dashboard for Vadli. The first (and currently only) menu is **TEST API**, a Postman-style playground running on your machine.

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

## Accounts, login and per-user storage
By default (`AUTH_MODE=multi`) the app asks you to sign in. Anyone can register with name, email, phone (E.164, e.g. `+628123456789`) and expertise. There is no password: you enter your email, receive a 6-digit code (valid 10 minutes, single use, 5 attempts) and get a session. Each user has a private folder with their own collections, environments, globals, settings, workspace and request log. Set `AUTH_MODE=off` to run the old single-user app (no login, old folder layout, `DATA_ROOT`/`DATA_DIR` as before).

In development the code is printed in the server console (`OTP_SENDER=console`). Under `NODE_ENV=production` the console sender never prints codes: use `OTP_SENDER=smtp`.

### Configuration (environment variables)
| Variable | Default | Meaning |
|---|---|---|
| `AUTH_MODE` | `multi` | `multi` = accounts, `off` = single user, as before |
| `DATA_DIR` | `./data` | Data root (`DATA_ROOT` is accepted as a fallback). Use `/data` in Docker |
| `STORAGE_PROVIDER` | `local` | Only `local` exists; others are listed in an error if you try them |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | Bind address and first port (`AUTH_MODE=off` always binds 127.0.0.1) |
| `AUTH_SECRET` | random per start | 32+ chars. Signs sessions and hashes codes. **Set it in production**, otherwise sessions reset on restart |
| `SESSION_TTL_HOURS` | `12` | Session lifetime |
| `OTP_SENDER` | `console` | `console` or `smtp` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | | For `smtp`. Port defaults to 587 (465 when `SMTP_SECURE=true`). Credentials are only sent over TLS |
| `PHONE_REGEX` | E.164 | Replaces the phone rule, e.g. `^08\d{8,11}$` |
| `MAX_COLLECTION_BYTES` / `MAX_IMPORT_BYTES` | 5 MB / 20 MB | Size limits |
| `ALLOWED_HOSTS` | | Extra host names (comma separated) besides localhost |
| `COOKIE_SECURE` | `true` in production | Set `false` when serving plain `http://` |
| `TRUST_PROXY` | `false` | `true` behind a reverse proxy (rate limits use the client IP) |
| `RATE_LIMIT_ENABLED` | `true` | Register 5/h per IP; sign-in code 10/10 min per IP and 3/10 min per email; verify 30/10 min per IP |

If `DATA_DIR` does not exist it is created. If it is not writable the server stops with a message saying so.

### Folder structure
```
${DATA_DIR}/
  _system/
    users-index.json       email -> userId (rebuildable)
    schema-version.json
  users/<userId>/          usr_<20 hex>; never the email
    profile.json           name, email, phoneNo, expertise, createdAt, updatedAt
    auth.json              hashed one-time code state, session revocation (sensitive, never exported)
    preferences.json       per-user settings
    globals.json           global variables
    workspace.json         auto-saved tabs
    collections/<slug>--<id>.json
    environments/<slug>--<id>.json
    logs/, backups/        local working data (not exported)
```
Every JSON file has `schemaVersion`, is pretty-printed, and is written atomically. The `<id>` is the source of truth; the `<slug>` is only a label. Details: `.kiro/specs/user-accounts/design.md`.

### Backup and restore
- **Everything:** copy the `DATA_DIR` folder (for a perfectly consistent copy, stop the app first). Restore by putting it back. If `users-index.json` is lost or stale it is rebuilt at start, or run `npm run cli -- rebuild-index`.
- **One user, in the app:** **Download my data** (top right) gives a `.zip` with `manifest.json` (app version, schema version, time, SHA-256 of every file), profile, preferences, globals, collections and environments. `auth.json` is never included.
- **One user, import:** `POST /api/account/import?strategy=skip|overwrite|duplicate` with the zip as the request body (signed in), or `npm run cli -- import-user <userId|email> file.zip --strategy skip`. The archive is fully validated first and applied all-or-nothing. `skip` keeps existing ids, `overwrite` replaces same ids and preferences, `duplicate` imports everything under new ids. Identity (userId, email) is never imported.
- **One collection:** the sidebar export/import (standalone Postman JSON) still works per user.

CLI (run `npm run build:server` first; uses the same env vars):
```bash
npm run cli -- rebuild-index
npm run cli -- export-user you@example.com --out you.zip
npm run cli -- import-user you@example.com you.zip --strategy overwrite
npm run cli -- migrate-legacy you@example.com [--from ./data] [--dry-run]
```

### Upgrading from the single-user layout
Old data in `data/collections`, `data/environments`, `data/settings.json`, `data/workspace.json` has no owner. Start the app, register your account, then run `npm run cli -- migrate-legacy you@example.com`. It copies the data into your folder (nothing is deleted or overwritten; running it again is harmless) and writes `_system/legacy-migrated.json`. If you had set `DATA_DIR` to the old collections folder, change it to the data root first.

### Docker
```bash
export AUTH_SECRET=$(openssl rand -hex 32) SMTP_HOST=smtp.example.com SMTP_FROM=no-reply@example.com
docker compose up --build        # http://localhost:3000, data in the "molebila-data" volume
```
The image runs as the non-root `node` user with `DATA_DIR=/data` (a volume). For a bind mount (`./data:/data`) the folder must be writable by uid 1000. Serve it under another host name with `ALLOWED_HOSTS`, and behind HTTPS keep `COOKIE_SECURE=true` and set `TRUST_PROXY=true`. `.dockerignore` keeps your local `data/` out of the image.
**Warning:** the TEST API proxy can call any address the server can reach. Do not expose a multi-user instance on a network where that matters.

## Data folders (single-user mode, `AUTH_MODE=off`)

```
data/
  collections/<id>.json      Postman Collection v2.1
  environments/<id>.json     Postman Environment (_postman_variable_scope: environment)
  environments/globals.json  Postman Globals (_postman_variable_scope: globals)
  workspace.json             auto-saved TEST API session (+ workspace.json.bak if a corrupted file was found)
  settings.json              app settings (auto-save into collection, request-log settings)
  logs/seg-NNNNNN.jsonl      request log, JSON Lines, rotating 200-line segments
  backups/pre-import-*.json  snapshots taken before Overwrite/Replace imports (newest 10)
```

Files are written atomically (temp file + rename). Ids are sanitized (`[A-Za-z0-9_-]`, no path traversal). No database is used.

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
            settings.ts, logs.ts, redact.ts, data.ts (export/import/backups), fsutil.ts
shared/     code used by server AND browser: resolver.ts ({{variables}}), workspace.ts (snapshot schema),
            outgoing.ts (normalized outgoing request), curl.ts (cURL builder), curlParse.ts (cURL import parser)
src/        React + Vite + Tailwind
  menus.ts           menu registry (drives landing grid + router)
  pages/             Landing.tsx, TestApi.tsx
  components/        RequestBuilder, ResponsePanel, Sidebar, CorsPanel, VarInput, Environments, Modals, ...
  lib/               autosave.ts, session.ts, api.ts, postman.ts, kv.ts, tree.ts, ...
tests/      Vitest suites + fixtures (Postman collection/environment)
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
