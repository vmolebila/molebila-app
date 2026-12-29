# Tasks: Task menu

Each task is small and names its check. `[x]` = done and verified. All 35 tasks are done.

## Phase 1: Local tasks (R1 to R10 local part, R14, R15)

- [x] 1. `shared/task.ts`: types, ID patterns, validators, `isDone`, status helpers. Check: `npm run typecheck`, `tests/task-store.test.ts` (validators).
- [x] 2. `server/task/store.ts`: layout, schema version, cache + mutex + atomic write, corrupt-file handling, task CRUD, comments, checklist. Test: `tests/task-store.test.ts`.
- [x] 3. Structure (project, folder, list) with default Inbox, delete moves tasks to Inbox, and status CRUD with replacement map. Test: `task-store`.
- [x] 4. `server/task/reminders.ts` + notifications store (cap 200, dedupe keys). Test: `tests/task-reminders.test.ts`.
- [x] 5. `server/task/router.ts` (bootstrap, tasks, move, comments, structure, statuses, settings, notifications, reminders) + wiring in `server/app.ts` and `server/userScope.ts`. Test: `tests/task-api.test.ts` (including multi-user isolation and settings without token values).
- [x] 6. `shared/taskQuery.ts` (search, filter, sort, group-by, board columns, drop rules, rank). Test: `tests/task-query.test.ts`.
- [x] 7. `shared/taskCsv.ts`. Test: `tests/task-csv.test.ts`.
- [x] 8. `src/lib/taskApi.ts`, `src/lib/useTasks.ts`, menu entry in `src/menus.ts`, page shell `src/pages/Task.tsx` with sidebar. Check: typecheck, page opens from the landing card.
- [x] 9. List view, task card, task drawer (fields, checklist, subtasks, comments), quick add (`N`). Check: manual run + e2e in task 14.
- [x] 10. Kanban board with drag and drop and keyboard support, scope selector, toasts for rejected drops. Check: e2e in task 14.
- [x] 11. Toolbar: search, filters, sort, group-by, saved preferences, empty states. Check: e2e in task 14.
- [x] 12. Bell menu (`useBell`) on the Task page and the landing page, reminders timer. Check: e2e in task 14.
- [x] 13. Settings dialog (Umum, Status, Notifikasi) and CSV dialog + download. Check: e2e in task 14.
- [x] 14. `e2e/task.spec.ts` for phase 1 flows. Update landing assertions only if the new card breaks them, and record that in `docs/ASSUMPTIONS.md`. Check: `npm run test:e2e`.
- [x] 15. Phase 1 gate: `npm run typecheck`, `npm test`, `npm run test:e2e` green. Stop and report before phase 2.

Notes from implementation:
- The `renumberList` endpoint was dropped. When a drop leaves a rank gap below 1, the board renumbers the column itself with one move request per card.
- The board always orders cards by rank, whatever sort the list view uses.
- `StructureKind` lives in `shared/task.ts` so `src/` does not import server code.
- Settings only show the due-soon and overdue toggles. Jira and PR toggles arrive with phases 2 and 3.
- `e2e/landing.spec.ts` has the same 2 failures as before this work (it expects one menu card). `tests/lib.test.ts` (menu registry) now expects 5 menus.

## Phase 2: Calendar and Jira (R6.4, R8, R10.4, R11, R12)

- [x] 16. `server/task/net.ts` (allow-list, safeFetch limits). Test: `tests/task-net.test.ts`.
- [x] 17. Token storage. First `SecretStore.readSecretValue` + `server/task/tokens.ts`; **replaced after phase 3** by `server/task/crypto.ts` and `credentials.json` (see the notes). Test: `tests/task-jira.test.ts` (token storage).
- [x] 18. `jira/adf.ts` and `jira/map.ts` (snapshot, status category). Test: `task-jira`.
- [x] 19. `jira/client.ts` (GET only, pagination, 429, errors). Mock server `tests/helpers/mockJira.ts`. Test: `tests/task-jira-api.test.ts`.
- [x] 20. `jira/sync.ts` (plan, all-or-nothing apply, missing and restore, coalescing, notifications) + routes `/jira/test`, `/jira/sync`, `/jira/tasks/:id/comments`. Test: `task-jira-api` (failure leaves data unchanged, 401, 429, 2,000 cap).
- [x] 21. 409 on Jira field edits, read-only UI for Jira fields, Jira badge, stale marker, "Buka di Jira", lazy comments. Check: `task-api`, e2e.
- [x] 22. Settings: Jira section, token field, "Tes koneksi", sync button, auto sync timer, last sync and error display. Check: e2e.
- [x] 23. Board scopes for Jira projects and the "All" category scope for Jira statuses. Check: `task-query`, e2e.
- [x] 24. Calendar view (month, drag local task to change due date, no-due panel). Check: `task-query` (date bucket), e2e.
- [x] 25. Sync notifications (`jira-assigned`, `jira-status`) in the bell. Check: `task-reminders`, e2e.
- [x] 26. e2e: Jira sync against the mock server (create, update, disappear, restore, error). Check: `npm run test:e2e`.
- [x] 27. Phase 2 gate: typecheck, unit, e2e green. Stop and report before phase 3.

Notes from implementation:
- Jira Cloud search uses `GET /rest/api/3/search/jql` with `nextPageToken` (checked against the Atlassian docs). The older `/search` endpoint is not used.
- Tokens: first Secret Manager references, **changed after phase 3** on the user's request to tokens typed in Task Settings and stored encrypted (`server/task/crypto.ts`, `credentials.json`, `TASK_MASTER_KEY` or `.master.key`). The Secret Manager methods and the `/secret-refs` route were removed. Settings from before the change lose their reference on load.
- The auto sync timer also backs off after a failed run (it remembers the last attempt), so a bad token is not retried every tick.
- The Jira e2e spec is named `tasks-jira.spec.ts` so it runs after `task.spec.ts` (Jira statuses stay in the app data once synced).
- The calendar drag is mouse-only. The due date can also be set in the task drawer, which works with the keyboard.
- Bug found while testing and fixed: in single-user mode the task router answered errors without a JSON body, so the UI showed only "Permintaan gagal (400)". The router now answers `{ error }` itself.
- Dialogs now close on Escape even when focus is on the page body (disabled buttons drop focus).

## Phase 3: Bitbucket (R13)

- [x] 28. `bitbucket/client.ts` + `tests/helpers/mockBitbucket.ts`. Test: `tests/task-bitbucket-api.test.ts`.
- [x] 29. `bitbucket/link.ts` (key matching, PR/branch grouping, incremental run) and sync integration (separate write, errors do not roll back Jira). Test: `task-bitbucket-api`.
- [x] 30. Routes `/bitbucket/test`, `/bitbucket/repos`; Settings section (workspace, repo multi-select, token field). Check: e2e.
- [x] 31. Task drawer: PR list, branches, commits, card PR badge; `pr-new` and `pr-merged` notifications; `pr_links` in CSV. Check: `task-csv`, `task-reminders`, e2e.
- [x] 32. e2e: Bitbucket linking against the mock server.

Notes from implementation:
- Bitbucket Cloud auth is an Atlassian API token with Basic auth (email + token). App passwords are deprecated (checked against the Bitbucket REST intro). Token scopes: `read:user`, `read:repository`, `read:pullrequest` (all `:bitbucket`).
- One combined `POST /api/task/sync` replaces the Jira-only call in the UI: Jira first, then Bitbucket. A failing part is reported in `errors` while the other part stays applied. `POST /api/task/jira/sync` still exists.
- Bitbucket stays read-only. The PR list follows the server's `next` link only when it is on the same origin.
- Runs are incremental (only PRs and branches updated since the last run, minus 1 hour) except when a full run is needed: first run, older than 24 hours, a Jira task the last full run did not cover (new task), or a changed workspace or repository choice. Without this rule, an old PR of a newly assigned issue would never be linked.
- Notifications `pr-new` and `pr-merged` only fire for tasks that an earlier full run already covered. Links found for the first time on a task are not announced as new.
- The pull request fields `participants` (approval flag) and `reviewers` could not be checked against a live Bitbucket response, only against the documentation and the mock. `mapPr` accepts both.
- Local tasks never get Bitbucket links (they have no Jira key).

## Phase 4: Docs and wrap-up (R15.6)

- [x] 33. README Task section; `docs/ASSUMPTIONS.md` (decisions, assumptions list from requirements, API limits, landing e2e note); `docs/BLOCKERS.md` (real Jira and Bitbucket cannot be verified by automated tests).
- [x] 34. `memory-bank/` updates (activeContext, progress, systemPatterns).
- [x] 35. Final check: `npm run typecheck`, `npm test`, `npm run test:e2e` all green. Restore test-generated changes in `artifacts/screenshots/`. Stop every process started for tests.

## Phase 5: Date and period filter (R16, added after phase 3)

- [x] 36. `shared/taskPeriod.ts` (cycle from a start day, month, recent, validation, labels, safe parsing) and `shared/taskActivityDates.ts` (which dates count). Test: `tests/task-period.test.ts`.
- [x] 37. `periodStartDay` setting, `Task.editedAt` (user changes only), Jira `created` and `updated` in the snapshot, `period` and `periodKinds` in the query, `periodHits`. Test: `task-period`, existing suites.
- [x] 38. `PeriodPanel`, *Periode* button and chip in the toolbar, reasons in list and board, setting field, empty-state text. Check: e2e in `e2e/task.spec.ts` and `e2e/tasks-jira.spec.ts`.

## Notes

- New tests use `.tmp-tests/` inside the workspace, not `os.tmpdir()`.
- Mock servers listen on `127.0.0.1` only and stop at the end of each suite.
- No test prints a token value. Only names are logged.
