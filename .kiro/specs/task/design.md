# Design: Task menu

Status: APPROVED and IMPLEMENTED. Follows `requirements.md` (R-numbers refer to it). Where the code differs from this document, `tasks.md` (notes) and `docs/ASSUMPTIONS.md` say how: no `renumber` endpoint, `POST /sync` combines Jira and Bitbucket, full-run rule for Bitbucket, no `secret.read` audit entry, `server/task/deps.ts`.

## 1. Overview

```
Landing card (menus.ts) -> /task -> src/pages/Task.tsx
                                        |
              src/lib/taskApi.ts  <--->  /api/task/*  (server/task/router.ts)
                                        |
                                 TaskStore (JSON files)   JiraClient   BitbucketClient
                                        |                       |              |
                                  data/task/*.json        Jira Cloud      Bitbucket Cloud
                                        ^
                              SecretStore (token lookup)
```

- Same pattern as Lite DBA and Code Review: a store class per user work dir, an Express router, a page plus components, and a shared types file.
- Wiring happens in two places: `server/app.ts` (single-user) and `server/userScope.ts` (multi-user, `storage.workDir(userId, 'task')`). Both mount `app.use('/api/task', taskRouter(...))`.

## 2. Files

```
shared/task.ts                  types, validators, status/category helpers, ID patterns
shared/taskQuery.ts             filter, sort, group-by, search (pure; used by UI and tests)
shared/taskCsv.ts               CSV builder (pure)
server/task/store.ts            TaskStore: load/save, mutex, schema version, CRUD
server/task/router.ts           /api/task routes + validation
server/task/reminders.ts        due-soon/overdue generation, de-duplication
server/task/jira/client.ts      JiraClient (fetch, auth header, limits)
server/task/jira/adf.ts         ADF to plain text
server/task/jira/map.ts         issue JSON to JiraSnapshot, status category mapping
server/task/jira/sync.ts        run sync, diff, all-or-nothing apply
server/task/bitbucket/client.ts BitbucketClient
server/task/bitbucket/link.ts   key matching, PR/branch to task links
server/task/net.ts              host allow-list, safeFetch (timeout, size cap, no cross-host redirect)
server/task/crypto.ts           AES-256-GCM helpers and the key (TASK_MASTER_KEY or .master.key)
src/pages/Task.tsx              page shell, state, view switch
src/components/task/*           Sidebar, Toolbar, ListView, KanbanBoard, CalendarView,
                                TaskCard, TaskDrawer, SettingsDialog, BellMenu, CsvDialog
src/lib/taskApi.ts              typed client
src/lib/useTasks.ts             data hook (load, optimistic update, polling, sync timer)
```

## 3. Data layout (R2)

`data/task/` (or `<userWorkDir>/task/`), all files `{ schemaVersion: 1, ... }`:

| File | Content |
|------|---------|
| `tasks.json` | `{ tasks: Task[] }` |
| `structure.json` | `{ projects, folders, lists }` with order |
| `settings.json` | general, statuses, notification toggles, Jira config, Bitbucket config |
| `notifications.json` | `{ items: Notification[] }` (max 200) |
| `jira-state.json` | `{ lastSyncAt, lastError, counts, projectStatuses }` |

Why one `tasks.json`: thousands of tasks stay a few MB, the whole set is read once by the UI (R7.5), and a single atomic write keeps related changes (move to list, status change) consistent. If real data grows past a few MB, splitting per list is a contained change inside `TaskStore`.

Store behavior: in-memory cache; every mutation does clone, validate, atomic write, swap cache (same approach as `LiteDbaJsonStore`). A `KeyedMutex` per file serializes writes. A read of a corrupt file copies it to `*.corrupt.bak` and returns an error (R2.4).

### 3.1 Types (shared/task.ts)

```ts
type Category = 'todo' | 'doing' | 'done';
interface Status { id: string; name: string; category: Category; source: 'local' | 'jira'; color?: string; order: number; jiraId?: string; projectKey?: string }

interface Task {
  id: string;                    // t_<random>
  title: string; description: string;
  statusId: string; priority: Priority;       // Priority = 'lowest'|'low'|'medium'|'high'|'highest'
  dueDate?: string;              // YYYY-MM-DD
  labels: string[];              // local labels
  parentId?: string;             // local subtask parent (1 level)
  checklist: { id: string; text: string; done: boolean }[];
  comments: { id: string; body: string; createdAt: string; source: 'local' | 'jira'; author?: string }[];
  listId: string; rank: number;
  archived: boolean; archivedBy?: 'user' | 'sync';
  createdAt: string; updatedAt: string;
  jira?: JiraSnapshot;           // present = Jira-linked
  bitbucket?: { prs: PrLink[]; branches: BranchLink[]; lastSyncedAt: string };
}
interface JiraSnapshot {
  key: string; url: string; projectKey: string; projectName: string;
  summary: string; description: string; statusId: string; priorityName?: string;
  assignee?: { accountId: string; displayName: string; avatarUrl?: string };
  dueDate?: string; labels: string[];
  subtasks: { key: string; summary: string; statusName: string; category: Category }[];
  lastSyncedAt: string; missingSince?: string; commentsFetchedAt?: string;
}
```

For a Jira task, the displayed title, status, priority, assignee and due date come from `jira`, and the fields on the root task (`title`, `statusId`, `dueDate`, `priority`) are kept in step by the sync (copied from the snapshot) so that sorting, filtering and CSV use one set of fields and do not branch on source. The root copy is overwritten on every sync, and the API rejects client edits of these fields for Jira tasks (R8.3, HTTP 409).

## 4. API (all under `/api/task`, local-only)

| Route | Purpose | Phase |
|-------|---------|-------|
| `GET /bootstrap` | tasks, structure, statuses, settings (no secrets), jira state, unread count | P1 |
| `POST /tasks`, `PATCH /tasks/:id`, `DELETE /tasks/:id` | task CRUD. PATCH on Jira fields of a Jira task returns 409 | P1 |
| `POST /tasks/:id/move` | list and rank | P1 |
| `POST /tasks/:id/comments`, `PATCH`/`DELETE .../comments/:cid` | local comments | P1 |
| `POST /structure/projects` etc. | CRUD for project, folder, list; delete moves tasks to Inbox | P1 |
| `PUT /statuses` | replace local status list with replacement map for removed ones | P1 |
| `GET/PUT /settings` | settings; tokens go in on PUT (`token`) and never come out (`hasToken`) | P1 |
| `GET /notifications`, `POST /notifications/read`, `DELETE /notifications` | bell | P1 |
| `POST /reminders/check` | generate due-soon/overdue, idempotent | P1 |
| `POST /jira/test`, `POST /jira/sync`, `GET /jira/tasks/:id/comments` | Jira | P2 |
| `POST /bitbucket/test`, `GET /bitbucket/repos`, sync is part of `/jira/sync` | Bitbucket | P3 |

- Errors use the existing `HttpError` and JSON `{ error }` shape.
- Body size: the default 25 MB parser is enough. Task routes do not need a special limit.
- `GET /bootstrap` returns everything in one call. With 5,000 tasks and no comments loaded (comments of Jira tasks are lazy), the payload stays small. Local comments are included in the task.

## 5. Status model (R5)

- `settings.statuses` holds local statuses. Jira statuses are stored in `jira-state.projectStatuses` and merged by the API into the `statuses` list of `/bootstrap`, so the UI sees one list.
- Jira status id: `jira:<projectKey>:<jiraStatusId>`. Category from `statusCategory.key`: `new` to `todo`, `indeterminate` to `doing`, `done` to `done`. Unknown keys fall back to `doing`.
- Helper `isDone(task, statuses)` is the only place that decides finished-ness.
- Deleting a local status: the API requires `replacements: { [oldId]: newId }` for statuses used by tasks, validated (replacement exists, is local, same request) and applied in one write.

## 6. Kanban and drag and drop (R6)

- Native HTML5 drag and drop plus pointer fallback, no new dependency. A `useKanbanDnd` hook handles drag start/over/drop. Each card has `draggable` only if the task is local (or for reorder inside a column, if rank change is allowed, which is true for all).
- Columns are computed by `boardColumns(scope, statuses)`:
  - `local`: local statuses by order.
  - `jira:<PROJECT>`: Jira statuses of that project by category then Jira order.
  - `all`: 3 category columns.
- Drop rules in a pure function `resolveDrop(task, column, scope)` returning `{ statusId?, rank, rejectedReason? }`. This function is unit-tested, and the UI shows a toast with the reason when a drop is rejected (for example "Status task Jira tidak bisa diubah dari sini").
- Rank uses a gap numbering (step 1024, midpoint insert, renumber a column when the gap is below 1). This keeps a reorder to one task write.
- Keyboard support: a focused card responds to Space (pick up), arrow keys (move), Enter (drop), Esc (cancel), with an `aria-live` region announcing the target column.

## 7. Query layer (R7)

`shared/taskQuery.ts` exposes `applyQuery(tasks, query, ctx) -> Task[]` and `groupTasks(tasks, groupBy, ctx)`.
- `query = { search, filters, sort, archived }`.
- Search normalizes with `toLowerCase()` and checks a precomputed `searchText` per task (memoized by `updatedAt`).
- The same module runs in the browser and in vitest. The server does not filter. The CSV dialog uses the same filtered list (R14.1).
- List windowing: a small in-house virtual list (fixed row height) turns on above 300 rows.

## 8. Reminders and notifications (R9)

- `POST /reminders/check` with the client's local date (`today=YYYY-MM-DD`) and time zone offset, so "today" matches the user's day. The server validates the date format.
- For each open, non-archived task with a due date: `overdue` if `dueDate < today`, `due-soon` if `today <= dueDate <= today + window`. Key: `${kind}:${taskId}:${dueDate}`. If the key exists in `notifications.json` (read or unread) nothing is added.
- When a due date changes, the key changes, so a new notification can appear. When a task becomes done, its old notifications stay but no new ones are made.
- Sync notifications use keys `jira-assigned:${key}` and `jira-status:${key}:${statusId}`. Phase 3 adds `pr-new:${prId}` and `pr-merged:${prId}`.
- The client calls `/reminders/check` on page load and every 60 s, and reads the unread count from the response. The landing page does the same through a small `useBell` hook so the bell works there too (R9.1).
- When there are more than 200 items, the oldest read items go first, then the oldest unread.

## 9. Jira integration (R10 to R12)

### 9.1 Client
`JiraClient({ baseUrl, email, token })` using `safeFetch` (section 11):
- `myself()`: `GET /rest/api/3/myself`.
- `searchIssues(jql)`: `GET /rest/api/3/search/jql?jql=...&fields=summary,description,status,priority,assignee,duedate,labels,subtasks,project,issuetype&maxResults=100&nextPageToken=...`. This is the paginated Jira Cloud search (the older `/rest/api/3/search` is being removed by Atlassian). Loop until no `nextPageToken` or the 2,000 issue cap.
- `projectStatuses(projectKey)`: `GET /rest/api/3/project/{key}/statuses`.
- `comments(key)`: `GET /rest/api/3/issue/{key}/comment?maxResults=100`.
- Auth: `Authorization: Basic base64(email:token)`. `Accept: application/json`.
- 429: wait `Retry-After` (cap 30 s), retry once.
- Only these `GET` calls exist in the module. A unit test asserts no non-GET method is used.

At implementation time the exact Jira Cloud response shapes are checked against the current Atlassian documentation. The mock server follows the same shapes.

### 9.2 Sync algorithm (`sync.ts`)
1. Resolve token (section 10). Fail fast with a readable error.
2. `searchIssues` into `issues[]`. On any error, stop. No store change.
3. For each distinct project key in the result, fetch `projectStatuses` (cached for the run).
4. Build a `plan` in memory: for each issue, map to a `JiraSnapshot` (`map.ts`); compare with the existing task by `jira.key`: `create`, `update` (only if snapshot differs) or `unchanged`. For existing Jira tasks absent from `issues`: `markMissing` (set `missingSince`, `archived=true`, `archivedBy='sync'`) unless already missing.
5. Returned issues that were `missing` before: `restore` (clear `missingSince`, un-archive only when `archivedBy==='sync'`).
6. Apply the whole plan in one store write (all-or-nothing). Then write `jira-state.json` and create notifications from the plan (new assigned, status changed).
7. Return `{ created, updated, missing, restored, errors[] }`.
- A mutex ensures a single run at a time. A second call while running returns the result of the running one (coalescing, R11.2).

### 9.3 ADF to text (`adf.ts`)
A small recursive walker: `text` nodes, `paragraph`/`heading` separated by blank lines, `bulletList`/`orderedList` as `- ` / `1. `, `codeBlock` as indented text, `hardBreak` as newline, `mention` as `@name`, `inlineCard`/`link` as the URL or text, unknown nodes recurse into `content` or give their `text`. Output is capped at 20,000 chars. Output is plain text only.

## 10. Token handling (R10.3, R2.5)

Changed after phase 3, on the user's request: tokens are no longer Secret Manager references.

- The token is typed in Settings (password field) and sent once in `PUT /settings` as `jira.token` or `bitbucket.token`. `undefined` or empty keeps the stored token, a string replaces it, `null` removes it (`validateToken`).
- `TaskStore.putSettings` validates everything first, then writes `credentials.json` (one AES-256-GCM payload per integration), then `settings.json`. A refused update writes neither.
- The key is `sha256(TASK_MASTER_KEY)` when that variable is set, otherwise 32 random bytes in `<task folder>/.master.key` (mode 0600, created on first use). A key next to the data protects against casual reading only. This is the same trade-off as the API key of Code Review.
- Settings returned to the browser (`PublicSettings`) have `hasToken` and no token. `getToken(kind)` is used only by the sync classes. A key that no longer fits gives "Token ... tidak dapat dibaca ... Isi token lagi" and the page still loads.
- Enabling a sync needs a stored token. Removing a token needs that sync to be off.
- Old settings with a `token` reference are cleaned on load (the field is dropped).

## 11. Network safety (R12)

`net.ts`:
- `assertAllowedUrl(kind, url)`: for `jira` the host must match `^[a-z0-9-]+\.atlassian\.net$` over `https`, or be loopback (`127.0.0.1`, `localhost`, `[::1]`) with `http` or `https`. For `bitbucket`, host `api.bitbucket.org` over `https`, or loopback.
- `safeFetch(url, opts)`: calls `assertAllowedUrl`, `redirect: 'manual'` (a redirect is followed only if the target has the same origin, max 3), `AbortSignal.timeout(15000)`, response body read with a 5 MB cap (stream and abort), only `GET`.
- Errors thrown by `safeFetch` are rebuilt with a fixed message and status code. The original error message and request headers are not forwarded.
- The loopback exception is what lets the mock servers in tests work without any other switch. It does not open any external host.

## 12. Bitbucket integration (R13)

- `BitbucketClient({ baseUrl, email, token })`, auth `Basic`.
- `user()`: `GET /2.0/user`. `repos(workspace)`: `GET /2.0/repositories/{workspace}?pagelen=100`. `pullRequests(ws, repo, page)`: `GET /2.0/repositories/{ws}/{repo}/pullrequests?state=OPEN&state=MERGED&state=DECLINED&sort=-updated_on&pagelen=50`. `branches(ws, repo, page)`: `GET /2.0/repositories/{ws}/{repo}/refs/branches?sort=-target.date&pagelen=50`. `prCommits(ws, repo, id)`: `GET /2.0/repositories/{ws}/{repo}/pullrequests/{id}/commits?pagelen=20`.
- Incremental: a run stops paging once it sees PRs older than the previous `lastSyncedAt` minus one hour (full run when there is no previous sync).
- Matching (`link.ts`): collect the keys of Jira tasks into a Set. For each PR (title, source branch) and each branch name, run the key regex and keep matches present in the Set. Group by key and write into `task.bitbucket` (PRs dedup by id, replace on update). Keys no longer matched are cleared on a full run.
- Bitbucket runs after Jira in the same sync call. A Bitbucket error is reported as `errors[]` and does not roll back the Jira part (R13.7). Bitbucket data changes are applied in a separate store write.

## 13. UI

### 13.1 Layout
```
+-------------------------------------------------------------+
| TASK            [search]  [view: List|Board|Calendar]  bell  sync  CSV  settings |
+----------+--------------------------------------------------+
| Sidebar  | Toolbar: scope, filters, sort, group-by          |
| Projects |--------------------------------------------------|
|  Folder  |  View area                                       |
|   List   |                                                  |
+----------+--------------------------------------------------+
                                  TaskDrawer (right, on open)
```
- Sidebar collapses on narrow screens. The drawer becomes a full-screen sheet below 768 px.
- Styling uses the existing Tailwind tokens and the `ui.tsx` primitives (buttons, inputs, modal). New primitives are added only if a needed one is missing.
- Task card: Jira-like. Key (or `LOKAL`), title (2 lines), priority icon with a text label for accessibility, label chips, due date (red when overdue and not done), checklist `n/m`, PR badge, assignee avatar (initials if no avatar).
- Colors are never the only signal: priority and overdue also carry an icon or text.

### 13.2 State
- `useTasks()` loads `/bootstrap`, keeps tasks in a `Map`, applies optimistic updates for drag and edits, and rolls back with a toast on server errors.
- Sync timer: `setInterval` created only while the page is mounted and Jira is configured and enabled. It uses the interval from settings and `document.visibilityState` (skips while the tab is hidden, and runs once when it becomes visible again if stale).
- Preferences (view, scope, filters, sort) are saved to `localStorage` under a per-user key.

### 13.3 Accessibility
Visible focus ring, labels on icon buttons, dialog focus trap and Esc to close (reuse `Modals.tsx` behavior), `aria-live` for toasts and drag announcements, `prefers-reduced-motion` honored (no card animation).

## 14. CSV (R14)

`shared/taskCsv.ts: buildCsv(tasks, ctx): string`.
- Header from the fixed column list. Each cell passes `guardFormula` then `quote`. Lines end with `\r\n`. The string starts with `\uFEFF`.
- The browser creates a `Blob`, uses the existing `src/lib/download.ts` helper, and names the file with the local date and time.

## 15. Security review

| Risk | Control |
|------|---------|
| Token leak | Encrypted at rest in its own file, decrypted per call, never returned or logged, error messages rebuilt (sec. 10, 11). Tests assert no plain token in any response or file. |
| SSRF through configured URL | Strict host allow-list, scheme check, no cross-origin redirects, GET only (sec. 11). |
| Injection through Jira text | Plain-text conversion, React escaping, no `dangerouslySetInnerHTML`, link scheme check. |
| Path traversal | Ids match `ID_RE`; file names are fixed, never built from input. |
| CSV formula injection | Prefix guard (R14.4). |
| Large or hostile responses | Timeout, 5 MB cap, page and issue caps, string length caps on mapping. |
| Data loss | Atomic writes, schema version, `*.corrupt.bak`, all-or-nothing sync apply, sync never deletes tasks (it archives). |
| Multi-user leakage | Store built per `userId` work dir (same as the other features), no cross-user path. |

## 16. Testing

| Layer | File | Covers |
|-------|------|--------|
| Unit | `tests/task-store.test.ts` | CRUD, validation, schema version, corrupt file, mutex, structure delete to Inbox, status delete with replacement |
| Unit | `tests/task-query.test.ts` | filter, sort, group-by, search, tie-breaks, drop rules, rank numbering |
| Unit | `tests/task-csv.test.ts` | quoting, BOM, CRLF, formula guard, columns, filter scope |
| Unit | `tests/task-reminders.test.ts` | due-soon, overdue, dedupe, due-date change, done and archived tasks |
| Unit | `tests/task-jira.test.ts` | ADF, mapping, status category, diff, missing and restore, token never in output |
| Unit | `tests/task-net.test.ts` | allow-list, redirects, size cap, timeout, GET only |
| API | `tests/task-api.test.ts` | routes, 409 on Jira fields, settings without token values, multi-user isolation |
| API | `tests/task-jira-api.test.ts` | sync against mock Jira (pagination, 401, 429, partial failure leaves data unchanged) |
| API | `tests/task-bitbucket-api.test.ts` | PR and branch linking, errors do not break Jira part |
| E2E | `e2e/task.spec.ts` | create, drag on board, filter and search, bell, CSV content, Jira sync with mock |
| Helper | `tests/helpers/mockJira.ts`, `mockBitbucket.ts` | local servers on `127.0.0.1`, random port, stopped after each suite |

## 17. Alternatives considered

| Topic | Chosen | Alternative | Reason |
|-------|--------|-------------|--------|
| Storage | One `tasks.json` | One file per task | Fewer files, atomic multi-field change, enough for thousands of tasks. Revisit if files pass several MB. |
| Filtering | Client side | Server side | All tasks are already loaded; instant feedback; same code in tests. |
| Auto sync | Browser timer | Server cron | The app has no background job layer, and a server timer in multi-user mode needs per-user scheduling and token access while nobody is logged in. |
| Drag and drop | Native + keyboard hook | Library (dnd-kit) | No new dependency (the repo pins versions). Revisit if touch support is poor. |
| Token storage | Encrypted file in the Task folder (user's choice after phase 3) | Secret Manager reference | No dependency on another menu, one place to type the token. Cost: a second place that holds secrets, and the key file sits next to the data. |
| Jira description | Plain text | Render ADF as HTML/React | Smaller attack surface and less code. Rich rendering can be added later. |
| Status | Jira status used as is | Mapping table | Chosen by the user, fewer settings. |

## 18. Risks

- Jira Cloud API details (search endpoint, field shapes) change over time. Mitigation: the client is isolated in `jira/client.ts` and `map.ts`, shapes are checked against current Atlassian docs during implementation, and the mock server mirrors them.
- Bitbucket Cloud authentication options are changing (app passwords are being replaced by API tokens). Mitigation: auth is `Basic email:token`, isolated in the client, to be verified at implementation.
- Real Jira and Bitbucket can only be checked by the user with their own token. Automated tests use mocks only (workspace rule: no public internet in tests).
- The landing e2e spec already fails (R15.1). A new card makes it fail in more places if it counts cards.
