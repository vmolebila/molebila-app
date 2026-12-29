# Blockers and rule exceptions

## Lite DBA and SQLite
Workspace rule: "Any database: forbidden. Persistence = plain JSON files only."

- Lite DBA's **own persistence** is now JSON files only (`data/litedba/projects/`). `server/litedba/storage/sqliteStore.ts` was removed.
- Two SQLite uses remain:
  1. `server/litedba/storage/migrateSqlite.ts` opens an existing `litedba.sqlite` **read-only, once**, to copy old data to JSON. It then renames the file to `*.migrated.bak`.
  2. The SQLite **driver** (`server/litedba/drivers/sqliteDriver.ts`) is a product feature: Lite DBA connects to a `.sqlite` file that the user chooses as a target database, the same way it connects to PostgreSQL or MySQL. Tests create such target files in temp folders.

## Test temp folders outside the workspace
Workspace rule: "Read/write/delete files ONLY inside the current workspace folder."

- The new Lite DBA tests use `.tmp-tests/` inside the workspace (`tests/tmpDir.ts`, git-ignored) and remove their folders afterwards.
- **Open:** 15 existing test files (for example `tests/collections.test.ts`, `tests/litedba.test.ts`, `tests/accountsHelper.ts`) still use `os.tmpdir()`. They were not changed, because that refactor was not part of the task. Moving them to `workspaceTmp()` is a mechanical follow-up.
## Task menu: real Jira and Bitbucket cannot be tested automatically
Workspace rule: "Calling the public internet in tests: forbidden. Local mock servers only."
- Jira and Bitbucket sync is tested against local mock servers on `127.0.0.1` (`tests/helpers/mockJira.ts`, `tests/helpers/mockBitbucket.ts`), in unit, API and e2e tests. No test calls `atlassian.net` or `bitbucket.org`.
- The mocks follow the documented shapes (Jira `search/jql`, project statuses, issue comments; Bitbucket pull requests, branches, PR commits). Fields that could not be confirmed against a live service: Jira `GET /project/{key}/statuses` and `GET /issue/{key}/comment` (used from knowledge, the docs page did not render), and the Bitbucket pull request fields `participants` (approval flag) and `reviewers`.
- **Open:** try Settings → Jira and Bitbucket with a real token once. Both integrations are read-only, so a wrong guess shows an error and changes no data in Jira or Bitbucket.
- Tokens: typed by the user in Task Settings and stored encrypted in `data/task/credentials.json`. Tests use made-up token strings (never real ones) and check that no plain token ends up in a response or file. The only environment variable the app reads for this is `TASK_MASTER_KEY` (optional encryption key).

- Playwright browsers not installed (install writes outside workspace); e2e/formdata-types.spec.ts written but not run.

## SQLite storage (rule override)

- The workspace rule "Any database. Persistence = plain JSON files only" was overridden by the user for the SQLite migration (decision recorded in the chat of this task).
- Everything the server persists now goes to `DATA_DIR/molebila.db` (`server/storage/sqliteProvider.ts`): accounts, login state, preferences, workspace, collections, environments, globals, and (table `kv`, `server/storage/textStore.ts`) request logs, import backups, Task, Secret Manager, Code Review, Lite DBA, Inspector and their master keys, plus the session secret.
- The old JSON files are imported once at start (`server/storage/importLocal.ts`, `server/singleUser.ts`), read back and compared, then deleted. Files that cannot be copied (corrupt, or not UTF-8 text such as the old `litedba.sqlite*.migrated.bak`) stay on disk with a warning.
- `AUTH_MODE=off` now runs through the same code as one user of the multi-user app (`createSingleUserApp`). `createApp` (file stores in `server/app.ts`) is no longer used by the server; it only remains because many unit tests still build the file-based stores directly.
- Not changed: the Lite DBA SQLite *driver* (a target database the user connects to) and the one-time reader for an old `litedba.sqlite` file (only used with the folder layout).

## Git push

- Request: "push semua perbaikan". The workspace rule forbids `git remote`/push, so nothing was pushed. The changes are in the working tree only (not committed). Run `git add -A && git commit` and `git push` yourself, or tell me to override the rule for push.
