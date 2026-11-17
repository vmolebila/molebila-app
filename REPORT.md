# REPORT

## Session 1: landing page + TEST API (original brief)

Delivered the landing page, the TEST API page, the proxy, the CORS checker and collections. Real results at the time:
- `npm run build`: exit 0
- `npx vitest run`: 4 files, **66 tests passed**

E2E tests, README and this report were **not** done in session 1. They were completed in session 2, below.

## Session 2: auto-save + environments (11 Nov 2026)

Spec: `.kiro/specs/autosave-environments/` (self-approved). Steering: `.kiro/steering/autonomy.md`.

### Commands executed (final verification cycle) and real results

| Step | Command | Result |
|---|---|---|
| install | `npm install` | `up to date, audited 236 packages`, `found 0 vulnerabilities`, exit 0 |
| build | `npm run build` (vite build + tsc server) | exit 0 |
| start | `node dist-server/server/index.js` (background) | `molebila running at http://127.0.0.1:3000` |
| health | `curl http://127.0.0.1:3000/api/health` | `health=200 {"ok":true,"name":"molebila"}`; `/`, `/test-api`, `/api/environments`, `/api/workspace` all 200 |
| stop | background server stopped | terminated |
| unit/integration | `npm test` | `Test Files 9 passed (9)`, `Tests 133 passed (133)`, exit 0 |
| E2E | `npm run test:e2e` | `25 passed (53.6s)`, exit 0 |

Vitest files:
- **Pre-existing, all still passing:** `proxy`, `cors`, `collections`, `lib`.
- **New:** `resolver` (12), `environments`, `variables-proxy`, `workspace`, `autosave` (17).

E2E specs (Chromium):
- `landing`: 2 tests
- `core`: 4 tests (proxy, errors, CORS, collections)
- `autosave`: 10 tests
- `environments`: 7 tests
- `screenshots`: 2 tests

### How it got green (honest log)

- **Cycle 1:** 25/25 failed.
  - Chromium's GPU process crashed in this sandboxed macOS shell ("GPU process isn't usable").
  - Fix: Playwright launch args `--disable-gpu --in-process-gpu --disable-software-rasterizer`.
  - There was also a test-locator ambiguity ("Headers" matched both the request tab and the response tab).
- **Cycle 2:** 19/25 passed. All 6 failures were test-locator issues:
  - Sub-tab names carry count badges.
  - "Close" matched the tab close buttons.
  - Fix: locators scoped to the request-builder region and the settings dialog.
- **Cycle 3 (partial):** 16/17 passed.
  - One assertion of mine wrongly expected the localStorage mirror to be written when restoring an unchanged workspace from the server.
  - Replaced it with the correct assertion: the mirror is empty, which proves the restore came from `data/workspace.json`.
- **Cycle 4:** 24/25 passed.
  - The "fresh profile" test expected the first tab to be active. But the page before it had just made the second tab active and closed immediately.
  - The app correctly flushed that newest state on close. The test now asserts that state, then checks the edits.
- **Cycle 5:** 25/25 passed.

No test was deleted or skipped, and no app behaviour was weakened to make a test pass.

### Required tests and where they are covered

- **Auto-save unit:**
  - Debounce, flush on unmount/pagehide/visibilitychange, beforeunload warning only when unsaved.
  - Newest snapshot by `savedAt`, 5 MB cap, corrupted localStorage, retry/backoff, conflict callback.
  - In `tests/autosave.test.ts`.
- **Auto-save integration:**
  - `/api/workspace` GET/PUT/DELETE, atomic write (no `.tmp` left), revisions and conflict flag.
  - `.bak` on corrupted, invalid or oversized files; invalid payloads rejected (400); oversized (413).
  - In `tests/workspace.test.ts`.
- **Auto-save E2E:**
  - Edits survive Home, Back, reload, and close/reopen (same profile and a new profile from the server copy).
  - Orange dot and status indicator behave; Ctrl/Cmd+S Save works.
  - "Auto-save into collection": OFF leaves the file byte-identical, ON writes it.
  - Two-tab notice plus the server conflict notice; corrupted file/localStorage; Clear workspace.
  - In `e2e/autosave.spec.ts`.
- **Environments unit:**
  - Precedence, disabled vars, nested refs, cycles, max depth 10, dynamic variables, secret masking.
  - In `tests/resolver.test.ts`.
- **Environments integration:**
  - CRUD, globals, Postman fixture import, export → import round-trip equality.
  - New id on conflict, malicious ids, path traversal rejected, corrupted files skipped.
  - In `tests/environments.test.ts`.
  - Proxy and CORS checker resolving from the same module: `tests/variables-proxy.test.ts`.
- **Environments E2E + mock API:**
  - Resolved URL, query, headers, raw/urlencoded/form-data body, and Bearer/Basic/API-key (header and query) received by the mock.
  - Switching environments changes what the mock receives.
  - Red highlight + tooltip + send warning for unresolved variables; `{{` autocomplete (keyboard and mouse).
  - CORS check uses resolved values; saved collection file keeps the raw `{{...}}`; quick look; import/export/duplicate/delete in the manager.
  - In `e2e/environments.spec.ts`.

### Screenshots (`artifacts/screenshots/`)

Each of these exists in a `-desktop.png` (1440×900) and a `-mobile.png` (390×844) version:
- `landing`
- `test-api-autosave`
- `test-api-variables`
- `environment-manager`

### Assumptions

See `docs/ASSUMPTIONS.md` (section "Auto-save + environments"). Key ones:
- Variables are resolved server-side from the saved environment/collection/globals files.
- Server-assigned revisions; last write wins.
- keepalive flushes up to 60 KB; bigger flushes rely on the synchronous localStorage mirror.
- Importing a Postman globals file creates an environment.
- The masked Basic-auth password field is not highlighted until you click "Show".

### Known limitations

- `secret` variables are only masked on screen; they are stored as plain text in `data/environments/*.json`.
- Response bodies are not persisted by auto-save (by design); only status, time and size are shown after a restore.
- On narrow phones the environment manager table is cramped (columns truncate, but stay usable).
- The `beforeunload` warning depends on the browser. Browsers only show it after user interaction, and the text is generic.
- Two tabs editing at the same time do not merge: last write wins, with a notice.
- E2E runs Chromium only, with GPU disabled (this environment's GPU process could not start).

### Safety

- Only files inside the workspace were read or written.
- No database, no credentials or `.env` files read, no environment variables printed.
- Variable values are not logged in the reports.
- Tests call only local servers (`127.0.0.1:3917/3918` and in-process mocks).
- All processes I started were stopped. Playwright's web servers stop automatically.

## Session 3: data export/import, request log, cURL (13 Nov 2026)

Spec: `.kiro/specs/data-logs-curl/` (self-approved). Steering `.kiro/steering/autonomy.md` was already present with the permission section. `.gitignore` excludes `data/` and `artifacts/downloads/`. New dependency: `fflate@0.8.3` (pinned; in-memory ZIP).

### Final verification cycle: commands and real results

| Step | Command | Result |
|---|---|---|
| install | `npm install` | `found 0 vulnerabilities`, exit 0 |
| build | `npm run build` | exit 0 |
| start | `node dist-server/server/index.js` (background) | `Port 3000 is busy, trying 3001...`, `molebila running at http://127.0.0.1:3001`. Port 3000 is held by a process not started by me; it was left alone. |
| health | `curl` on 3001: `/api/health`, `/`, `/test-api`, `/api/settings`, `/api/data/summary`, `/api/logs?limit=0`, `/api/data/backups` | all `200`; `{"ok":true,"name":"molebila"}` |
| stop | background server stopped | terminated |
| unit/integration | `npm test` | `Test Files 13 passed (13)`, `Tests 220 passed (220)`, exit 0 |
| E2E | `npm run test:e2e` | `35 passed (1.4m)`, exit 0 |

New Vitest files:
- `outgoing`/`curl` golden: `tests/curl.test.ts` plus snapshot `tests/fixtures/curl/matrix.txt`.
- `curl-contract`: 14 tests, **not skipped**. The real `/usr/bin/curl` 8.7.1 was run via `/bin/bash`, and for every case the mock received the same method/path/query/headers/body as via `/api/proxy`.
- `logs`: redaction, truncation, binary, retention, filters, store, API.
- `data`: bundle, checksum, versions, secrets, detection a–e, strategies, ZIP safety, export→wipe→import, preview writes nothing, snapshots, injected rollback, errors, traversal, ZIP round-trip.

All 133 earlier tests still pass.

New E2E (10):
- `curl.spec.ts` (3)
- `data.spec.ts` (4)
- `logs.spec.ts` (3)

The 25 earlier E2E tests are unchanged and pass. Screenshots (desktop + mobile) were added to `artifacts/screenshots/`: `settings-data-*`, `import-preview-*`, `logs-panel-*`, `curl-panel-*`.

### Honest log of fixes during the loop

- **Contract test:** the first run used `spawnSync`, which blocked the event loop of the in-process mock, so curl hung. Switched to async `spawn`.
- **Redaction bug (found by a test):**
  - The Basic credential's base64 leaked through the echoed response body. It is now redacted too.
  - A `?` inside a URL fragment was parsed as a query. Fixed.
- **Re-send bug (found by E2E screenshot):**
  - The re-open draft masked a `{{token}}` header as `••••••`, and the proxy then failed with `INTERNAL`.
  - Fix: pure `{{var}}` references are kept in the draft, and non-Latin-1 header values now give a clear `INVALID_HEADER`.
  - The one golden test that used a unicode header in strict mode now uses the preview (lenient) builder. Its expected output is unchanged.
- **Settings checkboxes** flipped only after the server answered. They now update optimistically.
- **E2E infra:** `resetData` also resets settings, logs and backups; downloads go to `artifacts/downloads/`.

No test was deleted, skipped or weakened.

### Known limitations

- CMD/PowerShell commands are verified by golden tests only, not executed on Windows. PowerShell < 7.3 may mangle embedded double quotes when passing them to `curl.exe`.
- The log cURL is rebuilt from the stored request, which is already redacted (`••••••`). A form-data body is replayed as `--data-raw` with its original multipart content type.
- The Postman data-dump format is not a public spec: v1 collections and other sections are reported as ignored.
- Redaction of very short secret values (e.g. 1 character) also masks unrelated occurrences of that text.
- Desktop screenshot `settings-data-desktop.png` shows the "General" nav item looking highlighted while the Data pane is open. `aria-current` was verified correct by E2E (`settings-nav-data` = page). The likely cause is hover/focus styling at capture time. A re-shoot to confirm was interrupted.

### Safety

- Only workspace files were touched. The real `data/` folder was only read through GET endpoints during the health check.
- No database, no credentials read. Only dummy values (`dummy-secret-123`) were used. No secret values are printed in this report.
- The only process I started (the app on 3001) was stopped. Playwright's web servers stop themselves.
