# Active Context
## Current Focus
Task menu (`/task`): all four phases are done (spec `.kiro/specs/task/`). Waiting for the user to try it with a real Jira and Bitbucket token.
## Recent Changes
- Task menu: local tasks (list, kanban, calendar), projects/folders/lists, custom statuses with categories, filters/sort/search/group-by, bell reminders, CSV export, Settings.
- Jira Cloud sync (read-only, one way): `server/task/jira/`, combined `POST /api/task/sync`, token typed in Task Settings and stored encrypted (`server/task/crypto.ts`, `credentials.json`, `.master.key` or `TASK_MASTER_KEY`).
- Bitbucket Cloud links (read-only): `server/task/bitbucket/`, pull requests and branches matched to Jira keys, commits for linked PRs.
- Shared Task code in `shared/task*.ts`; UI in `src/pages/Task.tsx` and `src/components/task/`.
- Lite DBA JSON storage and DBeaver import (earlier work) is complete.
- Task: date and period filter (`shared/taskPeriod.ts`, `shared/taskActivityDates.ts`, `PeriodPanel`): a period can start on any day (default 1, for example 14 to 13), and only tasks with activity in it are shown, with the reason.
- Task Activity (commit report, developer 360): spec drafted in `.kiro/specs/task-activity/`, waiting for approval. Jira scoped-token support: proposed, waiting for approval.
## Next Steps
- User: try Jira and Bitbucket with real tokens (see `docs/BLOCKERS.md`).
- Code Lab: waiting for approval of the requirements (`.kiro/specs/code-lab/`).
- `e2e/landing.spec.ts` is stale (expects 1 menu card, there are 5). Ask before changing it.
- Optional: move older test suites from `os.tmpdir()` to `tests/tmpDir.ts` (see `docs/BLOCKERS.md`).
## Active Decisions / Considerations
- Jira and Bitbucket are never written to. Tokens are typed in Task Settings, stored encrypted, and never returned by the API (`hasToken` only). Secret Manager is not used.
- Jira statuses are used as they are; the status category decides "done".
- DBeaver passwords are never imported; `credentials-config.json` is never decompressed.
## Patterns / Preferences Observed
- The user approves specs (requirements first), then design and tasks, then implementation, one phase at a time.
- Workspace rules: JSON persistence only, no files outside the workspace, local-only network (mock servers in tests).
