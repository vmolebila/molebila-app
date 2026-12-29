# Progress
## Current Status
Task menu (phases 1 to 4) and Lite DBA DBeaver import are complete and tested. Code Lab is specified but waiting for approval.
## Completed
- Memory Bank scaffold.
- TEST API: the active tab scrolls into view; long tab names have a tooltip (`e2e/tabs.spec.ts`).
- TEST API: export a folder as a Postman collection (`tests/export-folder.test.ts`, `e2e/export-folder.spec.ts`).
- Lite DBA: JSON store + migration (`tests/litedba-store.test.ts`, `tests/litedba-migration.test.ts`).
- Lite DBA: projects + DBeaver import (`tests/litedba-dbeaver-parse.test.ts`, `tests/litedba-dbeaver-api.test.ts`, `e2e/litedba-import.spec.ts`).
- Task menu: store, API, list/kanban/calendar, bell, CSV (`tests/task-*.test.ts`, `e2e/task.spec.ts`).
- Task menu: Jira sync (`tests/task-jira*.test.ts`, `tests/task-net.test.ts`, `e2e/tasks-jira.spec.ts`).
- Task menu: Bitbucket links (`tests/task-bitbucket*.test.ts`, `e2e/tasks-bitbucket.spec.ts`).
## Remaining
- Code Lab (spec `.kiro/specs/code-lab/`).
## Known Issues
- `e2e/landing.spec.ts` (2 tests) fails: it expects exactly one menu card. It was stale before this work.
- Real Jira and Bitbucket were never called (only local mocks). See `docs/BLOCKERS.md`.
- Calendar drag and drop is mouse-only (the drawer date field works with the keyboard).
- Older unit suites write temp files to `os.tmpdir()` (outside the workspace). See `docs/BLOCKERS.md`.
