# System Patterns

## Observed Architecture (Initial)
- Monorepo-style single project layout.
- `src/` likely frontend application code.
- `server/` likely backend/API code.
- `shared/` likely shared interfaces/types/utilities.
- `tests/` and `e2e/` indicate layered testing strategy.

## Key Technical Patterns (Initial)
- TypeScript across stack.
- Build outputs in `dist/` and `dist-server/`.
- Containerization support via `Dockerfile` and `docker-compose.yml`.

## Component Relationships (Initial)
- Frontend consumes backend endpoints.
- Shared module aligns contracts between layers.
- E2E tests validate integrated flows.

## Notes
This file should be updated with concrete module boundaries and design decisions after targeted code analysis.

## Concrete Architecture (updated)
- Menu registry `src/menus.ts` generates the landing cards and the routes (`/test-api`, `/secret-manager`, `/code-review`, `/lite-dba`, `/task`).
- Server: Express 5 (`server/app.ts` single-user, `server/multiUser.ts` + `server/userScope.ts` per-user scopes). Every `/api` route is local-only.
- Persistence: JSON files, atomic writes (`server/storage/atomic.ts`), per-key mutex (`server/storage/lock.ts`).
- Lite DBA:
  - `server/litedba/storage/jsonStore.ts` (in-memory cache; clone → write → swap; one file per project + history file).
  - `vault.ts` (AES-256-GCM secrets); drivers in `server/litedba/drivers/` (pg, mysql, sqlite target DBs, SSH tunnel).
  - DBeaver import in `server/litedba/import/dbeaver/`: `readInput` (allow-listed, bounded unzip), `parse`, `map`/`jdbcUrl`, `plan` (diff + planHash), `apply` (all-or-nothing per project), `routes`.
- UI Lite DBA: `src/pages/LiteDba.tsx` + `src/components/litedba/*` (NavigatorTree with nested folders, ConnectionModal, SqlEditorPane, ProjectSwitcher, DbeaverImportModal).
- Task menu:
  - Server `server/task/`: `store.ts` (`TaskStore`: one lock, JSON files `tasks/structure/settings/notifications/jira-state/bitbucket-state`, cache + atomic write, schema version, `.corrupt.bak`), `router.ts` (answers errors as JSON itself, needed in single-user mode), `reminders.ts` (pure), `net.ts` (`safeGetJson`: allow-list, GET only, same-origin redirects, time and size caps), `crypto.ts` (AES-256-GCM, `.master.key` / `TASK_MASTER_KEY`; tokens live in `credentials.json` via `TaskStore.getToken`), `jira/` (client, adf, map, sync with a pure `planSync`), `bitbucket/` (client, link matching, sync), `sync.ts` (Jira then Bitbucket), `deps.ts` (same wiring in `app.ts` and `userScope.ts`).
  - Shared `shared/task.ts` (types, validators, `isDone`), `taskQuery.ts` (filter/sort/group/board/drop rules/rank), `taskCsv.ts`, `taskCalendar.ts`, `taskNet.ts` (host rules). All pure, used by the server, the browser and tests.
  - UI `src/pages/Task.tsx` + `src/components/task/*`; hooks `useTasks` (optimistic updates), `useTaskSync` (manual + auto sync), `BellMenu` (also on the landing page). Dialogs close with Escape through a stack in `ui.tsx`.
  - Jira-linked tasks keep a `jira` snapshot and copy title/status/priority/due date to the root fields on every sync, so sort, filter and CSV do not branch on the source.
  - Tests use local mock servers `tests/helpers/mockJira.ts` and `mockBitbucket.ts` (also imported by Playwright specs).

