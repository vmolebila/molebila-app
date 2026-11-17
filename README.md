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

The server binds to `127.0.0.1` only. It is a local HTTP proxy, so don't expose it.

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

## Data folders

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
server/     Express (TypeScript): app.ts, proxy.ts, cors.ts, collections.ts, environments.ts, workspace.ts,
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
