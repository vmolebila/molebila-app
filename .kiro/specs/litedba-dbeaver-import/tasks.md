# Tasks: Lite DBA — JSON storage, projects, DBeaver import

Each task is small and names its check. `[x]` = done and verified.

## Phase 1: Storage refactor (R1, R2)
- [x] 1. `shared/litedba.ts`: optional `source`, `notes` and `SavedScript.source` fields. Check: `npm run typecheck`.
- [x] 2. `server/litedba/storage/jsonStore.ts`: `LiteDbaJsonStore` (layout §2.1, shapes §2.2, cache + mutex + atomic write §2.4, history file, cascade semantics, vault mapping). Test: `tests/litedba-store.test.ts`.
- [x] 3. Project CRUD in the store (default undeletable, snapshot before delete). Test: `litedba-store`.
- [x] 4. `server/litedba/storage/migrateSqlite.ts` + `init()` wiring + `warning`. Test: `tests/litedba-migration.test.ts`.
- [x] 5. `router.ts` async + project scoping + project routes; `app.ts` uses the JSON store. Delete `sqliteStore.ts`. Check: `tests/litedba.test.ts` unchanged and green, and the full `npm test` passes.

## Phase 2: DBeaver import backend (R3 to R8, R10)
- [x] 6. Fixtures `tests/fixtures/dbeaver/` (data-sources with folders, nested folders, pg/mysql/sqlite, oracle, URL-configured, SSH, SSL, custom types; split files; project-metadata; scripts; meta.xml) + a helper that zips them into a workspace zip, a `.dbp`, a zip with `credentials-config.json`, a traversal zip and an over-limit zip.
- [x] 7. `readInput.ts` (detection, bounded allow-list unzip, project roots, meta.xml names). Test: `tests/litedba-dbeaver-parse.test.ts` (input section).
- [x] 8. `parse.ts` (merge split files, folder paths, script links, JSON errors). Test: `litedba-dbeaver-parse` (parse section).
- [x] 9. `jdbcUrl.ts` + `map.ts` (driver table, env/colour/flags, SSH, SSL, properties, sanitised raw, notes). Test: `litedba-dbeaver-parse` (map section, plus "no fake password anywhere in output").
- [x] 10. `plan.ts` (project match + suffix, connection/folder/script diff, kept-not-in-file, planHash). Test: `litedba-dbeaver-parse` (plan section).
- [x] 11. `apply.ts` + preview/commit routes + `/api/litedba/import` body limit in `app.ts`. Test: `tests/litedba-dbeaver-api.test.ts`.

## Phase 3: UI (R9)
- [x] 12. `liteDbaApi.ts`: project CRUD, `projectId`, preview/commit with base64 files. Check: typecheck.
- [x] 13. `ProjectSwitcher.tsx` + `LiteDba.tsx` project state, localStorage, migration banner, out-of-project tabs.
- [x] 14. `NavigatorTree.tsx`: nested folders, unsupported badge, "Password needed" hint; `ConnectionModal.tsx` `focusPassword` + notes.
- [x] 15. `DbeaverImportModal.tsx` (select → preview → result) + "Import DBeaver" entry points.
- [x] 16. `e2e/litedba-import.spec.ts`. Check: `npm run test:e2e`, including existing suites.

## Phase 4: Docs and wrap-up (R12)
- [x] 17. README Lite DBA section; `docs/ASSUMPTIONS.md` (decisions, Q3, mapping, limits); `docs/BLOCKERS.md` (SQLite migration reader and SQLite target driver remain).
- [x] 18. `memory-bank/` updates (activeContext, progress, systemPatterns).
- [x] 19. Final check: `npm run typecheck`, `npm test`, `npm run test:e2e` all green; restore any test-generated changes in `artifacts/screenshots/`.

## Notes from implementation
- Multi-user mode already had a per-user `litedba/` folder (`server/userScope.ts`), which was switched to the JSON store as well.
- Edit dialog fixes: unsupported stays unsupported, custom colour is kept, no "postgres" default username for existing connections, and saving enables a connection that was disabled because its JDBC URL could not be read.
- New tests use `.tmp-tests/` (inside the workspace) instead of `os.tmpdir()`.
- `e2e/landing.spec.ts` (2 tests) was already failing before this work (it expects 1 menu card; there are 4).

