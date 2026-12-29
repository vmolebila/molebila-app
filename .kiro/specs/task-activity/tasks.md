# Tasks: Task Activity

Each task is small and names its check. `[ ]` = not started, `[x]` = done and verified. Start only after `requirements.md` and `design.md` are approved.

## Phase 1: Identity and settings (R3)

- [ ] 1. `shared/taskActivity.ts`: types, `identityKeys`, `isMe`, `developers` (union by uuid and email), `forDeveloper`, `extractKeys`. Test: `tests/task-activity.test.ts` (identity, merge, aliases, names only by alias, keys).
- [ ] 2. `BitbucketConfig.aliases` (shared validation, settings migration) and `me` in `bitbucket-state.json`; `BitbucketClient.user()` returns `uuid`; "Tes koneksi" stores `me`; bootstrap info shows `me.displayName`. Test: `tests/task-bitbucket.test.ts`, `tests/task-bitbucket-api.test.ts`.
- [ ] 3. Settings → Bitbucket: field "Email atau nama di commit saya" (chips, max 10). Check: e2e in task 14.

## Phase 2: Scan and endpoint (R4, R5, R8, R9, R11, R12)

- [ ] 4. Mocks: `mockBitbucket` commit listing (pages, `next`, authors with and without account, parents, dates out of order), PR `created_on`, `/user` uuid; `mockJira` `GET /issue/{key}` (404 for unknown). Check: used by tasks 5 to 8.
- [ ] 5. `BitbucketClient.commits()` and PR mapping with `created_on`; `scan.ts` (`mapCommit`, stop after 50 older in a row, 3,000 cap, dedupe, merge flag, PR period rule). Test: `tests/task-activity.test.ts` (scan rules) and `tests/task-activity-api.test.ts`.
- [ ] 6. `JiraClient.issue(key)` and ticket lookup (concurrency 4, 200 cap, cache per key, `not-found`, `unavailable`, `no-jira`). Test: `task-activity-api`.
- [ ] 7. `ActivityService` (validation, instants, cache 10 min, `refresh`, per-repository errors, 90 s deadline) and `GET /api/task/activity`. Test: `task-activity-api` (partial failure, cache hit, GET only, no token in any response, period over 92 days refused, repository not in Settings refused).
- [ ] 8. Wire the service in `deps.ts` (single-user and multi-user). Test: multi-user isolation in `task-activity-api`.

## Phase 3: View (R1, R2, R6, R7, R9)

- [ ] 9. `taskApi.activity()`, `useActivity` (filters in `localStorage`, reload, loading text), header switch `Task | Aktivitas`. Check: typecheck.
- [ ] 10. `FilterBar` (period presets, developer, repositories, merge switch, search, "Muat ulang") and the summary line with warnings. Check: e2e in task 14.
- [ ] 11. Tables: `CommitTable`, `PrTable`, `RepoTable`, `TicketTable` with tabs and sorting. Check: e2e in task 14.

## Phase 4: Excel export (R10)

- [ ] 12. `shared/xlsx.ts` (parts, styles, inline strings, serial dates from local wall-clock, frozen header, autofilter, widths). Test: `tests/xlsx.test.ts` (unzip and read XML, serial values, escaping, control characters, `=` text stays a string, no `<f>`, empty rows).
- [ ] 13. `ExportButton` (rows currently shown, oldest first, file name rule, disabled state). Check: e2e in task 14.
- [ ] 14. `e2e/tasks-activity.spec.ts`: open the view, change developer and period, four tabs, search narrows, merge switch, export and read the downloaded `.xlsx` (header, rows, datetime). Check: `npm run test:e2e`.

## Phase 5: Docs and wrap-up (R13)

- [ ] 15. README section "Aktivitas"; `docs/ASSUMPTIONS.md` (assumptions of this spec, time zone, author or committer date); `docs/BLOCKERS.md` (live APIs and Excel not verified here).
- [ ] 16. `memory-bank/` updates.
- [ ] 17. Final check: `npm run typecheck`, `npm test`, `npm run test:e2e` green. Restore test-generated changes in `artifacts/screenshots/`. Stop every process started for tests.

## Notes

- New tests use `.tmp-tests/` inside the workspace.
- Mock servers listen on `127.0.0.1` only and stop at the end of each suite.
- No test prints a token value.
